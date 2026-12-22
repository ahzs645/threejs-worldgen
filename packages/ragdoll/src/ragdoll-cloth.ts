import { Quaternion, Vector3, type Renderer } from 'three/webgpu'
import { MAX_CLOTH_BODIES, NedoCloth, clothGrid } from './cloth.ts'
import { CAPSULE_FLOATS, type ClothMaterial, type ClothPhysics } from './nedo/model.ts'
import type { Ragdoll } from './ragdoll.ts'
import type { RagdollBody } from './sim.ts'

/** A garment {@link RagdollCloth} can dress a ragdoll in. */
export type Garment = 'cape' | 'skirt' | 'coat'

/** Settings of a {@link RagdollCloth}. */
export interface RagdollClothOptions {
  /** What to wear: a cape pinned across the shoulders, or a skirt or open coat pinned around the waist. */
  garment: Garment
  /** Grid spacing in metres at a 1.75 m ragdoll (smaller: more vertices, finer folds, more GPU time). */
  spacing: number
  /** Extra thickness on every capsule, metres, so the cloth clears the drawn body as well as the physics one. */
  margin: number
  /** Most NeDO time steps per frame; a longer frame stretches the steps instead (the network was trained at 1/300 s). */
  maxSubsteps: number
  /** Colour (hex). */
  color: number
  material?: Partial<ClothMaterial>
  physics?: Partial<ClothPhysics>
}

/** {@link RagdollCloth}'s defaults. */
export const DEFAULT_RAGDOLL_CLOTH: RagdollClothOptions = {
  garment: 'cape',
  spacing: 0.035,
  margin: 0.03,
  maxSubsteps: 6,
  color: 0x7a1f2b
}

/** A garment at the ragdoll's neutral pose: positions, triangles, and the rows of vertices pinned to `anchor`. */
interface Pattern {
  positions: Float32Array
  faces: Int32Array
  pinned: Uint8Array
  columns: number
  anchor: number
}

function cape(bodies: RagdollBody[], spacing: number, scale: number): Pattern {
  const chest = bodies[2]
  const top = chest.restPosition.y + 0.09 * scale
  const back = chest.restPosition.z - chest.radius - 0.045 * scale
  const width = 0.4 * scale
  const length = top - 0.32 * scale
  const cols = Math.max(4, Math.round(width / spacing) + 1)
  const rows = Math.max(4, Math.round(length / spacing) + 1)
  const grid = clothGrid(cols, rows, width, length)
  const positions = grid.positions
  for (let i = 0; i < cols * rows; i++) {
    const down = positions[3 * i + 2] // 0 at the shoulders
    const flare = 1 + 0.7 * (down / length)
    positions[3 * i] *= flare
    positions[3 * i + 1] = top - down
    // Hangs just behind the back and bows out a little toward the hem.
    positions[3 * i + 2] = back - 0.05 * scale * (down / length) ** 2
  }
  const pinned = new Uint8Array(cols * rows).fill(1, 0, cols)
  return { positions, faces: grid.faces, pinned, columns: cols, anchor: 2 }
}

function waistPattern(bodies: RagdollBody[], spacing: number, scale: number, coat: boolean): Pattern {
  const hips = bodies[0]
  const waist = hips.restPosition.y + 0.04 * scale
  const hem = (coat ? 0.68 : 0.52) * scale
  const rx = hips.halfHeight + hips.radius + 0.03 * scale
  const rz = hips.radius + 0.04 * scale
  const flare = (coat ? 0.065 : 0.14) * scale
  const around = Math.max(12, Math.round((Math.PI * (rx + rz + flare)) / spacing))
  const rows = Math.max(4, Math.round((waist - hem) / spacing) + 1)
  const positions = new Float32Array(around * rows * 3)
  for (let r = 0; r < rows; r++) {
    const t = r / (rows - 1)
    for (let c = 0; c < around; c++) {
      const a = coat ? 0.58 + (c / (around - 1)) * (2 * Math.PI - 1.16) : (c / around) * Math.PI * 2
      positions.set(
        [
          Math.sin(a) * (rx + flare * t),
          waist - t * (waist - hem),
          hips.restPosition.z + Math.cos(a) * (rz + flare * t)
        ],
        3 * (r * around + c)
      )
    }
  }
  const faces: number[] = []
  for (let r = 0; r < rows - 1; r++)
    for (let c = 0; c < (coat ? around - 1 : around); c++) {
      const a = r * around + c
      const b = r * around + ((c + 1) % around)
      const d = a + around
      const e = b + around
      if ((r + c) % 2) faces.push(a, d, b, b, d, e)
      else faces.push(a, d, e, a, e, b)
    }
  const pinned = new Uint8Array(around * rows).fill(1, 0, around)
  return { positions, faces: Int32Array.from(faces), pinned, columns: around, anchor: 0 }
}

const _q = new Quaternion()
const _p = new Vector3()
const _n = new Vector3()

/**
 * Dresses a {@link Ragdoll} in cloth simulated by NeDO's learned optimizer on the GPU ({@link NedoCloth}): a cape or a
 * skirt pinned to one body, draped over and dragged by all fifteen capsules and the ground under the pelvis. Call
 * {@link RagdollCloth.update} after the ragdoll's own update each frame; it interpolates the capsules across its
 * 1/300 s substeps, and starts over on the bodies when the ragdoll teleports (a `place()` or a respawn).
 *
 * @example
 * ```ts
 * const ragdoll = new Ragdoll({}, { terrain: heightFn })
 * const cape = new RagdollCloth(renderer, ragdoll, { garment: 'cape' })
 * scene.add(ragdoll.object, cape.object)
 * renderer.setAnimationLoop(() => { ragdoll.update(dt); cape.update(dt); renderer.render(scene, camera) })
 * ```
 */
export class RagdollCloth {
  readonly options: RagdollClothOptions
  readonly cloth: NedoCloth
  private readonly ragdoll: Ragdoll
  private readonly pattern: Pattern
  /** Pinned vertices' rest offsets in the anchor's frame, and every vertex's (for re-dressing after a teleport). */
  private readonly local: Float32Array
  private readonly capsules = new Float32Array(MAX_CLOTH_BODIES * CAPSULE_FLOATS)
  private readonly before: { position: Vector3; quaternion: Quaternion }[] = []
  private readonly ground = new Float32Array(6)
  private dressed = false

  constructor(renderer: Renderer, ragdoll: Ragdoll, input: Partial<RagdollClothOptions> = {}) {
    this.options = { ...DEFAULT_RAGDOLL_CLOTH, ...input }
    this.ragdoll = ragdoll
    const { bodies } = ragdoll.sim
    const scale = ragdoll.options.height / 1.75
    const spacing = this.options.spacing * scale
    this.pattern =
      this.options.garment === 'cape'
        ? cape(bodies, spacing, scale)
        : waistPattern(bodies, spacing, scale, this.options.garment === 'coat')
    const { positions, faces, pinned, anchor, columns } = this.pattern
    const n = positions.length / 3
    const body = bodies[anchor]
    const inverse = body.restQuaternion.clone().invert()
    this.local = new Float32Array(3 * n)
    const pins = new Float32Array(4 * n)
    const tethers = new Float32Array(2 * n)
    for (let i = 0; i < n; i++) {
      _p.fromArray(positions, 3 * i)
        .sub(body.restPosition)
        .applyQuaternion(inverse)
      _p.toArray(this.local, 3 * i)
      // Each column runs from its pinned seam down to the hem. Accumulate its actual
      // cut length, allowing 5% stretch even during a sudden change of direction.
      tethers[2 * i] = i % columns
      if (i >= columns) {
        const prev = i - columns
        const edge = _n.fromArray(this.local, 3 * prev).distanceTo(_p)
        tethers[2 * i + 1] = tethers[2 * prev + 1] + 1.05 * edge
      }
      pins.set([_p.x, _p.y, _p.z, pinned[i] ? anchor : -1], 4 * i)
    }
    this.cloth = new NedoCloth(renderer, {
      rest: positions,
      faces,
      pins,
      tethers,
      start: this.placed(),
      material: this.options.material,
      physics: this.options.physics,
      color: this.options.color
    })
    for (const b of bodies) this.before.push({ position: b.position.clone(), quaternion: b.quaternion.clone() })
  }

  /** Add this to the scene. */
  get object() {
    return this.cloth.mesh
  }

  /** The garment's rest shape carried rigidly by its anchor body's current pose. */
  private placed(): Float32Array {
    const body = this.ragdoll.sim.bodies[this.pattern.anchor]
    const out = new Float32Array(this.local.length)
    for (let i = 0; i < out.length / 3; i++)
      _p.fromArray(this.local, 3 * i)
        .applyQuaternion(body.quaternion)
        .add(body.position)
        .toArray(out, 3 * i)
    return out
  }

  /** Puts the garment back on the bodies, at rest (as after a teleport). */
  redress(): void {
    this.syncBefore()
    this.pack(1, 1)
    this.cloth.setBodies(this.capsules, this.ragdoll.sim.bodies.length, this.groundPlane())
    this.cloth.restart(this.placed())
    this.dressed = true
  }

  private syncBefore() {
    this.ragdoll.sim.bodies.forEach((b, i) => {
      this.before[i].position.copy(b.position)
      this.before[i].quaternion.copy(b.quaternion)
    })
  }

  /** Capsules for the substep from `t0` to `t1` (fractions of the frame), interpolated from last frame's poses. */
  private pack(t0: number, t1: number) {
    const { bodies } = this.ragdoll.sim
    const margin = this.options.margin * (this.ragdoll.options.height / 1.75)
    bodies.forEach((b, k) => {
      if (k >= MAX_CLOTH_BODIES) return
      const o = k * CAPSULE_FLOATS
      const was = this.before[k]
      _p.lerpVectors(was.position, b.position, t1)
      _q.slerpQuaternions(was.quaternion, b.quaternion, t1)
      this.capsules.set([_p.x, _p.y, _p.z, b.radius + margin, _q.x, _q.y, _q.z, _q.w], o)
      _p.lerpVectors(was.position, b.position, t0)
      _q.slerpQuaternions(was.quaternion, b.quaternion, t0)
      this.capsules.set([_p.x, _p.y, _p.z, b.halfHeight, _q.x, _q.y, _q.z, _q.w], o + 8)
    })
  }

  /** The ground under the pelvis as a plane, or null where there is none. */
  private groundPlane(): Float32Array | null {
    const height = this.ragdoll.sim.height
    if (!height) return null
    const { x, z } = this.ragdoll.sim.bodies[0].position
    const k = 0.25
    const y = height(x, z)
    if (!Number.isFinite(y)) return null
    _n.set(height(x - k, z) - height(x + k, z), 2 * k, height(x, z - k) - height(x, z + k)).normalize()
    if (!Number.isFinite(_n.x)) _n.set(0, 1, 0)
    this.ground.set([x, y, z, _n.x, _n.y, _n.z])
    return this.ground
  }

  /** Steps the cloth over the `dt` seconds the ragdoll just moved through. Call after `ragdoll.update(dt)`. */
  update(dt: number): void {
    if (!(dt > 0)) return
    const { bodies } = this.ragdoll.sim
    // A body that jumped further than it could move in a frame means a teleport: dress again instead of dragging.
    let jump = !this.dressed || bodies.length !== this.before.length
    if (!jump)
      for (let i = 0; i < bodies.length && !jump; i++) jump = bodies[i].position.distanceTo(this.before[i].position) > 1
    if (jump) {
      while (this.before.length < bodies.length)
        this.before.push({ position: new Vector3(), quaternion: new Quaternion() })
      this.redress()
      return
    }
    const ideal = this.cloth.physics.dt
    const steps = Math.min(this.options.maxSubsteps, Math.max(1, Math.round(dt / ideal)))
    const ground = this.groundPlane()
    for (let s = 0; s < steps; s++) {
      this.pack(s / steps, (s + 1) / steps)
      this.cloth.setBodies(this.capsules, bodies.length, ground)
      this.cloth.advance(dt / steps, s === steps - 1)
    }
    this.syncBefore()
  }

  dispose(): void {
    this.cloth.dispose()
  }
}
