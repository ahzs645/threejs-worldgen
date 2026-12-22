import {
  BufferAttribute,
  BufferGeometry,
  CapsuleGeometry,
  DataTexture,
  DynamicDrawUsage,
  FloatType,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  InstancedInterleavedBuffer,
  InterleavedBuffer,
  InterleavedBufferAttribute,
  Mesh,
  MeshStandardNodeMaterial,
  Quaternion,
  RGBAFormat,
  Vector3
} from 'three/webgpu'
import {
  Fn,
  If,
  attribute,
  clamp,
  cos,
  cross,
  dot,
  float,
  floor,
  fract,
  ivec2,
  min,
  mix,
  mod,
  normalGeometry,
  normalLocal,
  normalize,
  positionGeometry,
  select,
  sin,
  sRGBTransferEOTF,
  textureLoad,
  uniform,
  varying,
  vec3,
  vec4
} from 'three/tsl'
import { blendPoses, sampleClip, type Clip, type GraphOptions, type JointAngles, type Sample } from 'threejs-character'
import { RagdollSim, createHumanoid, createPose, poseFromAngles } from 'threejs-ragdoll'

/**
 * Clips sampled into rows of frames of body transforms, for GPU animation: per row, frame and body, the body's
 * rotation (x, y, z, w) and its centre relative to the root on the ground under the hips (x, y, z, 0), for the
 * reference humanoid (1.75 m) facing +Z, hips height and pitch included. A row is one clip, or one step of a blend
 * tree between two neighbouring motions (blended the way a character blends them), so the shader only ever mixes
 * near-identical rows.
 */
export interface BakedClips {
  /** Row names: a clip's name, or `walk>run 3/8`. */
  names: string[]
  /** Frames per row: a loop's cover [0, 1) of its phase and wrap, a one-shot's [0, 1]. */
  frames: number
  /** Bodies per frame. */
  bodies: number
  /** Whether each row loops. */
  loop: boolean[]
  /** Row of each clip. */
  clip: Record<string, number>
  /** First of the `steps + 1` rows from `a` alone to `b` alone, for each pair `a>b` of neighbouring blend-tree motions. */
  pair: Record<string, number>
  /** Steps a blend-tree pair is baked in. */
  steps: number
  /** `names.length × frames × bodies × 8` floats. */
  data: Float32Array
}

const DEG = Math.PI / 180
const RIGHT = new Vector3(1, 0, 0)
const _q = new Quaternion()
const _r = new Quaternion()
const _v = new Vector3()
const _w = new Vector3()
const _u = new Vector3()

/**
 * Bakes every clip, and every pair of neighbouring motions of the graph's blend trees in `steps` steps, into `frames`
 * frames a row, through the same path a `threejs-character` poses its ragdoll (`sampleClip`, `poseFromAngles`,
 * `blendPoses`, the hips offset and pitch, the joint chain): a frame is exactly the CPU pose at its phase.
 */
export function bakeClips(
  clips: Record<string, Clip>,
  graph?: Pick<GraphOptions, 'states'>,
  frames = 32,
  steps = 8
): BakedClips {
  const rows: { name: string; a: Clip; b: Clip; t: number }[] = []
  const clip: Record<string, number> = {}
  const pair: Record<string, number> = {}
  for (const [name, c] of Object.entries(clips)) {
    clip[name] = rows.length
    rows.push({ name, a: c, b: c, t: 0 })
  }
  for (const state of Object.values(graph?.states ?? {})) {
    const m = state.blend?.motions ?? []
    for (let k = 0; k + 1 < m.length; k++) {
      const [a, b] = [m[k][0], m[k + 1][0]]
      if (!clips[a] || !clips[b] || pair[`${a}>${b}`] !== undefined) continue
      pair[`${a}>${b}`] = rows.length
      for (let j = 0; j <= steps; j++)
        rows.push({ name: `${a}>${b} ${j}/${steps}`, a: clips[a], b: clips[b], t: j / steps })
    }
  }
  const desc = createHumanoid()
  const sim = new RagdollSim(desc)
  const B = desc.bodies.length
  const data = new Float32Array(rows.length * frames * B * 8)
  const angles: Record<string, JointAngles> = {}
  const ra = { y: 0, pitch: 0 }
  const rb = { y: 0, pitch: 0 }
  const pa = createPose(desc)
  const pb = createPose(desc)
  const hips = (desc.bodies[0].a[1] + desc.bodies[0].b[1]) / 2
  rows.forEach(({ a, b, t }, r) => {
    const loop = a.loop && b.loop
    for (let f = 0; f < frames; f++) {
      const phase = f / (loop ? frames : frames - 1)
      sampleClip(a, phase, angles, ra)
      poseFromAngles(desc, angles, pa)
      sampleClip(b, phase, angles, rb)
      poseFromAngles(desc, angles, pb)
      blendPoses(pa, pb, t, pa)
      const y = ra.y + (rb.y - ra.y) * t
      const pitch = ra.pitch + (rb.pitch - ra.pitch) * t
      sim.place(_v.set(0, hips + y, 0), _q.setFromAxisAngle(RIGHT, pitch * DEG), pa)
      sim.bodies.forEach((body, i) => {
        const { x, y, z, w } = body.quaternion
        data.set([x, y, z, w, body.position.x, body.position.y, body.position.z, 0], ((r * frames + f) * B + i) * 8)
      })
    }
  })
  return {
    names: rows.map((r) => r.name),
    frames,
    bodies: B,
    loop: rows.map((r) => r.a.loop && r.b.loop),
    clip,
    pair,
    steps,
    data
  }
}

/** Largest number of clips a far agent blends: a crossfade between two states, each a two-clip blend tree. */
export const FAR_CLIPS = 4
/** Body capsule detail far away: cap segments and radial segments. */
const FAR_CAP = 2
const FAR_RADIAL = 8

/**
 * The crowd's far tier: every agent's body capsules merged into one instanced draw, posed in the vertex shader from
 * {@link BakedClips} in a float texture. Each instance holds its agent's root, heading and motion, and up to
 * {@link FAR_CLIPS} clips (row, phase, phase rate, weight) as of its last tick; the shader plays them on from there
 * to {@link BakedCrowd.time}, so a far agent costs no CPU between its ticks. Instance `i` is agent `i`; scale 0 hides
 * it.
 */
export class BakedCrowd {
  readonly mesh: Mesh<InstancedBufferGeometry, MeshStandardNodeMaterial>
  /** Seconds the shader plays the instances to (the crowd's time). */
  readonly time = uniform(0)
  private bake: BakedClips
  private readonly texture: DataTexture
  /** Dynamic per-instance interleaved buffer (root, move, time/scale, and FAR_CLIPS clips) to stay within WebGPU's 8 vertex buffer limit. */
  private readonly inst: InstancedInterleavedBuffer
  /** Per instance: root x, y, z and heading. */
  private readonly root: InterleavedBufferAttribute
  /** Per instance: velocity x, y, z and yaw rate. */
  private readonly move: InterleavedBufferAttribute
  /** Per instance: the time root, motion and clips hold at, and the scale (0 hides it). */
  private readonly at: InterleavedBufferAttribute
  /** Per instance, per clip: row code, phase, phase rate and weight. */
  private readonly clips: InterleavedBufferAttribute[] = []
  /** Per instance: skin, shirt, trousers and shoes, sRGB packed as 24-bit integers. */
  private readonly look: InstancedBufferAttribute
  private dirty = false
  private readonly scratch: { row: number; phase: number; rate: number; weight: number }[] = []

  /**
   * @param bake The clips.
   * @param count Instances (agents).
   * @param bodies The reference humanoid's body capsules (radius, core length), in ragdoll order, and the colour slot
   * (0 to 3 of each instance's look) each wears.
   */
  constructor(bake: BakedClips, count: number, bodies: { radius: number; length: number; wear: number }[]) {
    this.bake = bake
    const n = Math.max(1, count)
    const g = new InstancedBufferGeometry()
    const merged = mergeCapsules(bodies)
    for (const name of ['position', 'normal', 'body', 'wear']) g.setAttribute(name, merged.getAttribute(name))
    g.setIndex(merged.getIndex())
    g.instanceCount = n
    const stride = 12 + FAR_CLIPS * 4
    this.inst = new InstancedInterleavedBuffer(new Float32Array(n * stride), stride).setUsage(DynamicDrawUsage)
    const add = (name: string, size: number, offset: number) => {
      const a = new InterleavedBufferAttribute(this.inst, size, offset)
      g.setAttribute(name, a)
      return a
    }
    this.root = add('aRoot', 4, 0)
    this.move = add('aMove', 4, 4)
    this.at = add('aTime', 2, 8)
    for (let k = 0; k < FAR_CLIPS; k++) this.clips.push(add(`aClip${k}`, 4, 12 + k * 4))
    this.look = new InstancedBufferAttribute(new Float32Array(n * 4), 4)
    g.setAttribute('aLook', this.look)
    this.texture = new DataTexture(bake.data, bake.bodies * 2, bake.names.length * bake.frames, RGBAFormat, FloatType)
    this.texture.needsUpdate = true
    const material = new MeshStandardNodeMaterial({ roughness: 0.75, metalness: 0 })
    this.mesh = new Mesh(g, material)
    this.mesh.name = 'Crowd.far'
    this.mesh.castShadow = true
    this.mesh.receiveShadow = true
    this.mesh.frustumCulled = false // the instances spread over the area and move on the GPU
    this.shade(material)
  }

  /** Sets instance `i`'s look: skin, shirt, trousers and shoes as sRGB hex. */
  setLook(i: number, look: readonly number[]): void {
    ;(this.look.array as Float32Array).set(look, i * 4)
    this.look.needsUpdate = true
  }

  /**
   * Writes instance `i`: root position and heading, velocity and yaw rate, the time they hold at, its scale
   * (height / 1.75) and the clips it plays, heaviest first (at most {@link FAR_CLIPS}, weights renormalised).
   */
  write(
    i: number,
    root: Vector3,
    heading: number,
    velocity: Vector3,
    turn: number,
    time: number,
    scale: number,
    samples: readonly Sample[]
  ): void {
    this.root.setXYZW(i, root.x, root.y, root.z, heading)
    this.move.setXYZW(i, velocity.x, velocity.y, velocity.z, turn)
    this.at.setXY(i, time, scale)
    const rows = this.rows(samples)
    let total = 0
    for (const r of rows) total += r.weight
    this.clips.forEach((a, k) => {
      const r = rows[k]
      if (!r || !(total > 0)) a.setXYZW(i, 0, 0, 0, 0)
      else a.setXYZW(i, r.row * 2 + (this.bake.loop[r.row] ? 1 : 0), r.phase, r.rate, r.weight / total)
    })
    this.dirty = true
  }

  /**
   * The graph's samples as baked rows, heaviest first (at most {@link FAR_CLIPS}): two clips of one playback that are
   * neighbouring motions of a blend tree become the two baked steps around their mix; clips that aren't baked drop.
   */
  private rows(samples: readonly Sample[]) {
    const { clip, pair, steps } = this.bake
    const out = this.scratch
    out.length = 0
    for (let k = 0; k < samples.length; k++) {
      const s = samples[k]
      const n = samples[k + 1]
      const first = n && n.phase === s.phase && n.rate === s.rate ? pair[`${s.clip}>${n.clip}`] : undefined
      if (first === undefined) {
        if (clip[s.clip] !== undefined) out.push({ row: clip[s.clip], phase: s.phase, rate: s.rate, weight: s.weight })
        continue
      }
      const sum = s.weight + n.weight
      if (!(sum > 0)) {
        k++
        continue
      }
      const u = (n.weight / sum) * steps
      const j = Math.min(steps - 1, Math.floor(u))
      out.push({ row: first + j, phase: s.phase, rate: s.rate, weight: sum * (j + 1 - u) })
      out.push({ row: first + j + 1, phase: s.phase, rate: s.rate, weight: sum * (u - j) })
      k++
    }
    return out
      .filter((r) => r.weight > 0)
      .sort((a, b) => b.weight - a.weight)
      .slice(0, FAR_CLIPS)
  }

  /** Hides instance `i` (its agent is drawn on the CPU). */
  hide(i: number): void {
    this.at.setY(i, 0)
    this.dirty = true
  }

  /** Uploads what was written since the last call. */
  commit(): void {
    if (!this.dirty) return
    this.dirty = false
    this.inst.needsUpdate = true
  }

  /**
   * Body `b` of instance `i` at `time`, world space: the CPU twin of the vertex shader (the same extrapolation, frame
   * lookup and blend).
   */
  body(i: number, b: number, time: number, position: Vector3, quaternion: Quaternion): void {
    const { frames: F, bodies: B, data } = this.bake
    const dt = time - this.at.getX(i)
    const q = [0, 0, 0, 0]
    const s = [0, 0, 0, 0]
    let ref: number[] | null = null
    _v.set(0, 0, 0)
    for (const a of this.clips) {
      const loop = a.getX(i) % 2
      const row = Math.floor(a.getX(i) / 2)
      const ph0 = a.getY(i) + a.getZ(i) * dt
      const ph = loop ? ph0 - Math.floor(ph0) : Math.min(1, Math.max(0, ph0))
      const f = ph * (loop ? F : F - 1)
      const f0 = Math.floor(f)
      const u = f - f0
      const f1 = loop ? (f0 + 1) % F : Math.min(f0 + 1, F - 1)
      const o0 = ((row * F + f0) * B + b) * 8
      const o1 = ((row * F + f1) * B + b) * 8
      const flip = dotAt(data, o0, data, o1) >= 0 ? 1 : -1
      for (let j = 0; j < 4; j++) s[j] = data[o0 + j] + (data[o1 + j] * flip - data[o0 + j]) * u
      ref ??= [...s]
      const w = a.getW(i) * (dotAt(ref, 0, s, 0) >= 0 ? 1 : -1)
      for (let j = 0; j < 4; j++) q[j] += s[j] * w
      _w.set(data[o0 + 4], data[o0 + 5], data[o0 + 6])
      _v.addScaledVector(_w.lerp(_u.set(data[o1 + 4], data[o1 + 5], data[o1 + 6]), u), a.getW(i))
    }
    _r.setFromAxisAngle(_u.set(0, 1, 0), this.root.getW(i) + this.move.getW(i) * dt)
    quaternion.set(q[0], q[1], q[2], q[3]).normalize().premultiply(_r)
    position
      .copy(_v)
      .multiplyScalar(this.at.getY(i))
      .applyQuaternion(_r)
      .add(_w.set(this.root.getX(i), this.root.getY(i), this.root.getZ(i)))
      .addScaledVector(_u.set(this.move.getX(i), this.move.getY(i), this.move.getZ(i)), dt)
  }

  /** Frees the GPU resources. */
  dispose(): void {
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
    this.texture.dispose()
  }

  /** The vertex shader: the instance's clips from the texture, blended, then scaled, turned and moved to its root. */
  private shade(material: MeshStandardNodeMaterial) {
    const F = this.bake.frames
    const tex = this.texture
    const body: N = attribute('body', 'float')
    const wear: N = attribute('wear', 'float')
    const root: N = attribute('aRoot', 'vec4')
    const move: N = attribute('aMove', 'vec4')
    const at: N = attribute('aTime', 'vec2')
    const look: N = attribute('aLook', 'vec4')
    const dt: N = this.time.sub(at.x)
    const x: N = body.mul(2)
    const load = (col: N, y: N): N => textureLoad(tex, ivec2(floor(col.add(0.5)) as N, floor(y.add(0.5)) as N))
    const sampleClipSlot = (s: N) => {
      const loop = mod(s.x, 2)
      const row = floor(s.x.div(2))
      const ph0 = s.y.add(s.z.mul(dt))
      const ph = mix(clamp(ph0, 0, 1), fract(ph0), loop)
      const f = ph.mul(mix(float(F - 1), float(F), loop))
      const f0 = floor(f)
      const u = f.sub(f0)
      const f1 = mix(min(f0.add(1), F - 1), mod(f0.add(1), F), loop)
      const y0 = row.mul(F).add(f0)
      const y1 = row.mul(F).add(f1)
      const qa = load(x, y0)
      const qb = load(x, y1)
      const qs: N = mix(qa, qb.mul(select(dot(qa, qb).greaterThanEqual(0), 1, -1)), u)
      const ps: N = mix(load(x.add(1), y0).xyz, load(x.add(1), y1).xyz, u)
      return { qs, ps }
    }
    const evalPose = Fn(() => {
      const q: N = vec4(0).toVar()
      const p: N = vec3(0).toVar()
      const ref: N = vec4(0, 0, 0, 1).toVar()
      // Clip 0 is heaviest; skip unused slots (weight == 0) dynamically — coherent across every vertex of an instance.
      const s0: N = attribute('aClip0', 'vec4')
      If(s0.w.greaterThan(0), () => {
        const { qs, ps } = sampleClipSlot(s0)
        ref.assign(qs)
        q.assign(qs.mul(s0.w))
        p.assign(ps.mul(s0.w))
      })
      for (let k = 1; k < FAR_CLIPS; k++) {
        const s: N = attribute(`aClip${k}`, 'vec4')
        If(s.w.greaterThan(0), () => {
          const { qs, ps } = sampleClipSlot(s)
          q.addAssign(qs.mul(select(dot(ref, qs).greaterThanEqual(0), 1, -1)).mul(s.w))
          p.addAssign(ps.mul(s.w))
        })
      }
      const r: N = normalize(select(dot(q, q).greaterThan(1e-8), q, vec4(0, 0, 0, 1)))
      const turn = (v: N): N => v.add(cross(r.xyz, cross(r.xyz, v).add(v.mul(r.w))).mul(2))
      const heading: N = root.w.add(move.w.mul(dt))
      const c = cos(heading)
      const sn = sin(heading)
      const yaw = (v: N): N => vec3(v.x.mul(c).add(v.z.mul(sn)), v.y, v.z.mul(c).sub(v.x.mul(sn)))
      normalLocal.assign(yaw(turn(normalGeometry)))
      return root.xyz.add(move.xyz.mul(dt)).add(yaw(p.add(turn(positionGeometry)).mul(at.y)))
    })
    material.positionNode = evalPose()
    // The look: four sRGB colours packed as 24-bit integers, picked by the body's colour slot, unpacked per vertex
    // (a packed value can't be interpolated).
    const packed: N = select(
      wear.lessThan(0.5),
      look.x,
      select(wear.lessThan(1.5), look.y, select(wear.lessThan(2.5), look.z, look.w))
    )
    const rgb = vec3(floor(packed.div(65536)), mod(floor(packed.div(256)), 256), mod(packed, 256)).div(255)
    material.colorNode = vec4(varying(sRGBTransferEOTF(rgb)) as N, 1)
  }
}

/** TSL node graphs are dynamically typed; this alias keeps the shader code readable. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const dotAt = (a: ArrayLike<number>, i: number, b: ArrayLike<number>, k: number) =>
  a[i] * b[k] + a[i + 1] * b[k + 1] + a[i + 2] * b[k + 2] + a[i + 3] * b[k + 3]

/** The body capsules merged into one interleaved geometry, with each vertex's body index and colour slot. */
function mergeCapsules(bodies: { radius: number; length: number; wear: number }[]): BufferGeometry {
  const parts = bodies.map((b) => new CapsuleGeometry(b.radius, b.length, FAR_CAP, FAR_RADIAL))
  const vertices = parts.reduce((n, g) => n + g.attributes.position.count, 0)
  const indices = parts.reduce((n, g) => n + g.index!.count, 0)
  const data = new Float32Array(vertices * 8)
  const index = new Uint32Array(indices)
  let v = 0
  let i = 0
  parts.forEach((g, k) => {
    const pos = g.attributes.position.array as Float32Array
    const nrm = g.attributes.normal.array as Float32Array
    const count = g.attributes.position.count
    const wear = bodies[k].wear
    for (let j = 0; j < count; j++) {
      const o = (v + j) * 8
      const s = j * 3
      data[o] = pos[s]
      data[o + 1] = pos[s + 1]
      data[o + 2] = pos[s + 2]
      data[o + 3] = nrm[s]
      data[o + 4] = nrm[s + 1]
      data[o + 5] = nrm[s + 2]
      data[o + 6] = k
      data[o + 7] = wear
    }
    const src = g.index!.array
    for (let j = 0; j < src.length; j++) index[i + j] = src[j] + v
    v += count
    i += src.length
    g.dispose()
  })
  const g = new BufferGeometry()
  const interleaved = new InterleavedBuffer(data, 8)
  g.setAttribute('position', new InterleavedBufferAttribute(interleaved, 3, 0))
  g.setAttribute('normal', new InterleavedBufferAttribute(interleaved, 3, 3))
  g.setAttribute('body', new InterleavedBufferAttribute(interleaved, 1, 6))
  g.setAttribute('wear', new InterleavedBufferAttribute(interleaved, 1, 7))
  g.setIndex(new BufferAttribute(index, 1))
  return g
}
