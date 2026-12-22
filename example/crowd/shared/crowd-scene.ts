import {
  BoxGeometry,
  CapsuleGeometry,
  Color,
  DodecahedronGeometry,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardNodeMaterial,
  Quaternion,
  Vector3
} from 'three/webgpu'
import { slopeAt } from 'threejs-heightfield'
import { ColliderSet } from 'threejs-ragdoll'
import type { Agent, Crowd, CrowdOptions } from 'threejs-crowd'

// Shared by the crowd sandboxes (crowd.ts and crowd-r3f.tsx): a crowd runs about a clearing among crates, posts and
// boulders (colliders: the agents steer around them, the ragdolls hit them), and heavy balls are bowled into it. A
// ball fast enough knocks the agents it touches into writhing ragdolls (the default `knockdown` trigger, capped at
// `maxRagdolls`; the rest stagger), which tumble into their neighbours and get up again.

/** The demo's crowd settings (the area's centre is set to the clearing). */
export const START: Partial<CrowdOptions> = { count: 120, radius: 26, maxRagdolls: 8 }

/** The sandbox's own settings (the `boulders` folder of the panel). */
export interface BoulderSettings {
  /** Throw speed, m/s (10 and up knocks agents down). */
  speed: number
  /** Seconds between automatic throws (0: only on click and B). */
  every: number
  /** Mass in kg: the push each agent it touches gets. */
  mass: number
  /** Radius in metres. */
  radius: number
}

/** The sandbox defaults. */
export const DEFAULT_BOULDERS: BoulderSettings = { speed: 20, every: 3.5, mass: 10, radius: 0.45 }

/** Where agents may go: above the water, off the steep slopes. */
export function walkableOn(height: (x: number, z: number) => number, seaLevel: number) {
  return (x: number, z: number) => height(x, z) > seaLevel + 0.5 && slopeAt(height, x, z) < 0.45
}

/** Seeded crates, posts and boulders around `(cx, cz)`, as meshes and as the colliders the crowd and ragdolls use. */
export function createProps(cx: number, cz: number, radius: number, height: (x: number, z: number) => number) {
  const colliders = new ColliderSet()
  const object = new Group()
  const wood = new MeshStandardNodeMaterial({ color: new Color('#9a6b3f'), roughness: 0.8 })
  const stone = new MeshStandardNodeMaterial({ color: new Color('#8a877f'), roughness: 0.9 })
  let s = 7
  const rand = () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646
  const spot = () => {
    const r = radius * (0.25 + 0.7 * Math.sqrt(rand()))
    const a = rand() * Math.PI * 2
    const x = cx + Math.cos(a) * r
    const z = cz + Math.sin(a) * r
    return [x, height(x, z), z] as const
  }
  const add = (mesh: Mesh) => {
    mesh.castShadow = mesh.receiveShadow = true
    object.add(mesh)
  }
  const crate = new BoxGeometry(1.2, 1.2, 1.2)
  for (let i = 0; i < 8; i++) {
    const [x, y, z] = spot()
    const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), rand() * Math.PI)
    const mesh = new Mesh(crate, wood)
    mesh.position.set(x, y + 0.6, z)
    mesh.quaternion.copy(q)
    add(mesh)
    colliders.add({
      shape: 'box',
      center: [x, y + 0.6, z],
      size: [1.2, 1.2, 1.2],
      rotation: q.toArray() as [number, number, number, number],
      tag: 'crate'
    })
  }
  const post = new CapsuleGeometry(0.22, 2.6, 4, 12)
  for (let i = 0; i < 10; i++) {
    const [x, y, z] = spot()
    const mesh = new Mesh(post, wood)
    mesh.position.set(x, y + 1.3, z)
    add(mesh)
    colliders.add({ shape: 'capsule', a: [x, y - 0.5, z], b: [x, y + 2.6, z], radius: 0.22, tag: 'post' })
  }
  const rock = new DodecahedronGeometry(1, 1)
  for (let i = 0; i < 4; i++) {
    const [x, y, z] = spot()
    const r = 0.8 + rand() * 0.6
    const mesh = new Mesh(rock, stone)
    mesh.position.set(x, y + r * 0.35, z)
    mesh.scale.setScalar(r)
    add(mesh)
    colliders.add({ shape: 'sphere', center: [x, y + r * 0.35, z], radius: r * 0.95, tag: 'boulder' })
  }
  const dispose = () => {
    for (const g of [crate, post, rock]) g.dispose()
    wood.dispose()
    stone.dispose()
  }
  return { object, colliders, dispose }
}

const MAX = 8
const GRAVITY = -9.81
const _m = new Matrix4()
const _q = new Quaternion()
const _s = new Vector3()
const _v = new Vector3()

interface Ball {
  p: Vector3
  v: Vector3
  age: number
  hit: Set<Agent>
}

/**
 * Heavy balls in one `InstancedMesh`: ballistic, rolling on the ground, and hitting every agent they touch once
 * (`crowd.hitSphere`, tagged `ball`), losing a little speed each time.
 */
export class Boulders {
  /** Add this to the scene. */
  readonly object = new Group()
  /** Agents hit so far. */
  hits = 0
  private readonly mesh: InstancedMesh
  private readonly balls: Ball[] = []

  constructor() {
    const material = new MeshStandardNodeMaterial({ color: new Color('#e8562a'), roughness: 0.45 })
    this.mesh = new InstancedMesh(new DodecahedronGeometry(1, 2), material, MAX)
    this.mesh.castShadow = true
    this.mesh.frustumCulled = false
    this.mesh.count = 0
    this.object.add(this.mesh)
  }

  /** Throws a ball from `from` with velocity `v`. */
  throw(from: Vector3, v: Vector3) {
    if (this.balls.length >= MAX) this.balls.shift()
    this.balls.push({ p: from.clone(), v: v.clone(), age: 0, hit: new Set() })
  }

  /** Throws a ball from `from` at the thickest part of the crowd, arriving at `speed` and leading its target. */
  throwAtCrowd(crowd: Crowd, from: Vector3, speed: number) {
    let best: Agent | null = null
    let most = -1
    for (const a of crowd.agents) {
      if (a.character.mode !== 'animated') continue
      let n = 0
      for (const b of crowd.agents) if (a.character.position.distanceToSquared(b.character.position) < 9) n++
      if (n > most) [best, most] = [a, n]
    }
    if (!best) return
    const c = best.character
    const target = _v.copy(c.position).setY(c.position.y + 1)
    const t = target.distanceTo(from) / speed
    const run = c.vars.velocity ?? 0
    target.x += Math.sin(c.heading) * run * t
    target.z += Math.cos(c.heading) * run * t
    const v = target.sub(from).divideScalar(t)
    v.y -= 0.5 * GRAVITY * t
    this.throw(from, v)
  }

  /** Moves the balls, rolls them on the ground and hits the agents they touch. */
  update(dt: number, crowd: Crowd, height: (x: number, z: number) => number, settings: BoulderSettings) {
    const r = settings.radius
    for (const ball of this.balls) {
      ball.age += dt
      ball.v.y += GRAVITY * dt
      ball.p.addScaledVector(ball.v, dt)
      const g = height(ball.p.x, ball.p.z)
      if (Number.isFinite(g) && ball.p.y - r < g) {
        ball.p.y = g + r
        ball.v.y = Math.abs(ball.v.y) * 0.25
        ball.v.multiplyScalar(Math.exp(-dt * 0.6)) // rolling drag
      }
      const n = crowd.hitSphere(ball.p, r, ball.v, settings.mass, 'ball', ball.hit).length
      this.hits += n
      ball.v.multiplyScalar(0.88 ** n)
    }
    while (this.balls.length && this.balls[0].age > 7) this.balls.shift()
    this.mesh.count = this.balls.length
    _s.setScalar(r)
    this.balls.forEach((ball, i) => {
      this.mesh.setMatrixAt(i, _m.compose(ball.p, _q, _s))
    })
    this.mesh.instanceMatrix.needsUpdate = true
  }

  /** Frees the GPU resources. */
  dispose() {
    this.mesh.geometry.dispose()
    ;(this.mesh.material as MeshStandardNodeMaterial).dispose()
    this.mesh.dispose()
  }
}

/** Counts throws on the `every` timer. */
export class Thrower {
  count = 0
  private wait = 1.5

  /** True when it is time to throw. */
  tick(dt: number, settings: BoulderSettings): boolean {
    if (!(settings.every > 0)) return false
    this.wait -= dt
    if (this.wait > 0) return false
    this.wait = settings.every
    this.count++
    return true
  }
}

const _from = new Vector3()

/** Where throws start: a little right of and below the camera. */
export function throwOrigin(camera: { position: Vector3; quaternion: Quaternion }): Vector3 {
  return _from.set(0.6, -0.5, 0).applyQuaternion(camera.quaternion).add(camera.position)
}

/** One line of state for the HUD. */
export function describe(crowd: Crowd, boulders: Boulders): string {
  let far = 0
  let staggering = 0
  for (const a of crowd.agents) {
    if (a.far) far++
    if (a.character.state === 'flinch') staggering++
  }
  return `${crowd.agents.length} agents · ragdolls ${crowd.ragdolls}/${crowd.options.maxRagdolls} · staggering ${staggering} · far (${crowd.options.farHz} Hz) ${far} · agents hit ${boulders.hits}`
}
