import {
  Color,
  Group,
  InstancedMesh,
  Matrix4,
  MeshStandardNodeMaterial,
  Quaternion,
  SphereGeometry,
  Vector3
} from 'three/webgpu'
import { DEFAULT_CHARACTER, type Character, type CharacterOptions } from 'threejs-character'

// Shared by the character sandboxes (character.ts and character-r3f.tsx): the character runs a circle (the `speed`
// and `turn` variables), balls are thrown at it, and its triggers decide: a fast ball (10 m/s and up, the default
// `knockdown` trigger) drops it into a powered ragdoll with the momentum of its run, a slower one makes it flinch, and
// once the ragdoll settles it gets up and runs on.

/** The demo's character settings: the package defaults, running a circle about 6.7 m across. */
export const START: Partial<CharacterOptions> = {
  vars: { ...DEFAULT_CHARACTER.vars, speed: 3, turn: 0.45 }
}

/** The sandbox's own settings (the `balls` folder of the panel). */
export interface BallSettings {
  /** Speed of the knock-down throws, m/s. */
  hard: number
  /** Speed of the flinch throws, m/s. */
  soft: number
  /** Seconds between automatic throws (0: only on click and the keys); they alternate soft and hard. */
  every: number
  /** Ball mass in kg: the push it gives a ragdoll. */
  mass: number
}

/** The sandbox defaults. */
export const DEFAULT_BALLS: BallSettings = { hard: 14, soft: 6, every: 3, mass: 3 }

const RADIUS = 0.11
const MAX = 12
const GRAVITY = -9.81
const _m = new Matrix4()
const _q = new Quaternion()
const _hidden = new Vector3(0, 0, 0)
const _one = new Vector3(1, 1, 1)
const _a = new Vector3()
const _b = new Vector3()
const _c = new Vector3()
const _n = new Vector3()
const _axis = new Vector3()

interface Ball {
  p: Vector3
  v: Vector3
  age: number
  spent: boolean
}

/**
 * Thrown balls in one `InstancedMesh`: ballistic, bouncing on the ground, and reporting their first touch on the
 * character as a hit (`character.hit`) with the ball's speed and momentum, tagged `ball`.
 */
export class Balls {
  /** Add this to the scene. */
  readonly object = new Group()
  /** Speed of the last ball that hit, m/s. */
  lastHit = 0
  private readonly mesh: InstancedMesh
  private readonly balls: Ball[] = []

  constructor() {
    const material = new MeshStandardNodeMaterial({ color: new Color('#e8562a'), roughness: 0.45 })
    this.mesh = new InstancedMesh(new SphereGeometry(RADIUS, 20, 12), material, MAX)
    this.mesh.castShadow = true
    this.mesh.frustumCulled = false
    for (let i = 0; i < MAX; i++) this.mesh.setMatrixAt(i, _m.compose(_hidden, _q, _hidden))
    this.object.add(this.mesh)
  }

  /** Throws a ball from `from` with velocity `v`. */
  throw(from: Vector3, v: Vector3) {
    if (this.balls.length >= MAX) this.balls.shift()
    this.balls.push({ p: from.clone(), v: v.clone(), age: 0, spent: false })
  }

  /**
   * Throws a ball from `from` that reaches the character's chest at `speed`, leading it by its run and lifting the
   * arc against gravity.
   */
  throwAt(character: Character, from: Vector3, speed: number) {
    const chest = character.ragdoll.sim.bodies.find((b) => b.name === 'chest')!.position
    const t = chest.distanceTo(from) / speed
    const run = character.mode === 'animated' ? character.vars.velocity : 0
    _a.set(Math.sin(character.heading) * run, 0, Math.cos(character.heading) * run)
    _b.copy(chest).addScaledVector(_a, t).sub(from).divideScalar(t)
    _b.y -= 0.5 * GRAVITY * t
    this.throw(from, _b)
  }

  /** Moves the balls, bounces them on the ground and reports hits on the character. */
  update(dt: number, character: Character, height: (x: number, z: number) => number, mass: number) {
    const bodies = character.ragdoll.sim.bodies
    for (const ball of this.balls) {
      ball.age += dt
      ball.v.y += GRAVITY * dt
      ball.p.addScaledVector(ball.v, dt)
      if (!ball.spent) {
        for (const body of bodies) {
          // Closest point on the body's capsule core to the ball.
          _axis.set(0, 1, 0).applyQuaternion(body.quaternion).multiplyScalar(body.halfHeight)
          _a.copy(body.position).sub(_axis)
          _b.copy(body.position).add(_axis)
          _c.subVectors(_b, _a)
          const len2 = _c.lengthSq()
          const s = len2 > 0 ? Math.min(1, Math.max(0, _n.subVectors(ball.p, _a).dot(_c) / len2)) : 0
          _c.multiplyScalar(s).add(_a)
          const d = ball.p.distanceTo(_c)
          if (d > RADIUS + body.radius) continue
          _n.subVectors(ball.p, _c).divideScalar(d || 1)
          this.lastHit = ball.v.length()
          character.hit({
            body: body.name,
            impulse: ball.v.clone().multiplyScalar(mass),
            point: _c.clone().addScaledVector(_n, body.radius),
            speed: this.lastHit,
            tag: 'ball'
          })
          ball.v.reflect(_n).multiplyScalar(0.3)
          ball.spent = true
          break
        }
      }
      const g = height(ball.p.x, ball.p.z)
      if (Number.isFinite(g) && ball.p.y - RADIUS < g) {
        ball.p.y = g + RADIUS
        ball.v.y = Math.abs(ball.v.y) * 0.4
        ball.v.x *= 0.8
        ball.v.z *= 0.8
        ball.spent = true
      }
    }
    while (this.balls.length && this.balls[0].age > 5) this.balls.shift()
    for (let i = 0; i < MAX; i++) {
      const ball = this.balls[i]
      this.mesh.setMatrixAt(i, ball ? _m.compose(ball.p, _q, _one) : _m.compose(_hidden, _q, _hidden))
    }
    this.mesh.instanceMatrix.needsUpdate = true
  }

  /** Frees the GPU resources. */
  dispose() {
    this.mesh.geometry.dispose()
    ;(this.mesh.material as MeshStandardNodeMaterial).dispose()
    this.mesh.dispose()
  }
}

const _from = new Vector3()

/** Where throws start: a little right of and below the camera, so the ball flies into view. */
export function throwOrigin(camera: { position: Vector3; quaternion: Quaternion }): Vector3 {
  return _from.set(0.4, -0.3, 0).applyQuaternion(camera.quaternion).add(camera.position)
}

/** Counts throws and alternates soft and hard ones on the `every` timer. */
export class Thrower {
  count = 0
  private wait = 1.5

  /** Throws when the timer runs out; returns the speed thrown (0: none). */
  tick(dt: number, settings: BallSettings): number {
    if (!(settings.every > 0)) return 0
    this.wait -= dt
    if (this.wait > 0) return 0
    this.wait = settings.every
    return this.count++ % 2 === 0 ? settings.soft : settings.hard
  }
}

/** One line of state for the HUD. */
export function describe(c: Character, balls: Balls): string {
  const rest = c.mode === 'ragdoll' ? (c.ragdoll.sim.settled ? ' (at rest)' : ' (moving)') : ''
  return `state ${c.state} · mode ${c.mode}${rest} · velocity ${(c.vars.velocity ?? 0).toFixed(1)} m/s · health ${c.vars.health} · last trigger ${c.lastTrigger || '—'} · last ball ${balls.lastHit.toFixed(1)} m/s`
}
