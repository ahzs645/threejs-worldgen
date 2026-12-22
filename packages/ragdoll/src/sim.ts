import { Quaternion, Vector3 } from 'three/webgpu'
import type { HeightFn } from 'threejs-heightfield'
import type { ColliderSet } from './colliders.ts'
import { ContactTracker, type ContactEvent, type Touch } from './contacts.ts'
import { clampSwingTwist, toRotationVector, type JointLimits } from './joint.ts'
import {
  DEFAULT_RAGDOLL,
  STRENGTH_PRESETS,
  sampleCurve,
  type RagdollOptions,
  type StrengthCurve,
  type StrengthPreset
} from './options.ts'
import type { RagdollWorld } from './world.ts'

/** One rigid body of a {@link RagdollDesc}: a capsule (a sphere when `a` equals `b`). */
export interface BodyDesc {
  /** Name, unique in its ragdoll (the humanoid uses the canonical bone the body follows, such as `leftUpperArm`). */
  name: string
  /** One end of the capsule's core segment, world space, at the neutral pose. */
  a: [number, number, number]
  /** The other end of the core segment. */
  b: [number, number, number]
  /** Capsule radius in metres. */
  radius: number
  /** Mass in kg; 0 makes the body static (it never moves, like a fixed anchor). */
  mass: number
  /** Multiplies the inertia of the capsule shape, to keep chains of light bodies stable (default 1). */
  inertiaScale?: number
}

/** One joint of a {@link RagdollDesc}, linking a parent body to a child body. */
export interface JointDesc {
  /** Name, unique in its ragdoll (`leftKnee`). */
  name: string
  /** Index of the parent body; it must come before the child in the body list. */
  parent: number
  /** Index of the child body. */
  child: number
  /** Joint position, world space, at the neutral pose. */
  anchor: [number, number, number]
  /**
   * Joint frame, world space, at the neutral pose, as a quaternion `[x, y, z, w]`: its X is the flexion axis, its Y
   * runs along the child bone (the twist axis) and its Z is the other swing axis. {@link JointLimits} are in this frame.
   */
  frame: [number, number, number, number]
  /** Range of motion. */
  limits: JointLimits
  /** Largest torque the motor can apply, in N·m. */
  maxTorque: number
  /** This joint's share of the global motor strength (a neck is weaker than a hip), 0 to 1. */
  strength: number
  /**
   * Marks the left-side joint of a mirrored pair: {@link poseFromAngles} reads its swing2 and twist negated, so the same
   * angles make the same anatomical motion on both sides. Its `limits` are already mirrored.
   */
  mirror?: boolean
}

/** The bodies and joints of a ragdoll, at its neutral pose; parents come before their children. */
export interface RagdollDesc {
  /** The bodies. */
  bodies: BodyDesc[]
  /** The joints, each with its parent joint (if any) earlier in the list. */
  joints: JointDesc[]
}

/**
 * A pose: four floats (a quaternion) per body, in body order, each the body's rotation away from its neutral
 * orientation. Any common frame works (model or world space), because motors only chase the rotations between
 * bodies. Identity everywhere is the neutral pose.
 */
export type RagdollPose = Float32Array

/** Live state of one body. Read it; move bodies with {@link RagdollSim.place} or {@link RagdollSim.applyImpulse}. */
export class RagdollBody {
  /** Its {@link BodyDesc.name}. */
  readonly name: string
  /** Centre of mass, world space. */
  readonly position = new Vector3()
  /** Orientation, world space; the capsule runs along its local Y. */
  readonly quaternion = new Quaternion()
  /** Linear velocity in m/s. */
  readonly velocity = new Vector3()
  /** Angular velocity in rad/s, world space. */
  readonly angularVelocity = new Vector3()
  /** Capsule radius in metres. */
  readonly radius: number
  /** Half the length of the capsule's core segment, along local Y. */
  readonly halfHeight: number
  /** Mass in kg (0: static). */
  readonly mass: number
  /** @internal */ readonly invMass: number
  /** @internal Inverse principal inertia, body space. */ readonly invInertia = new Vector3()
  /** @internal Principal inertia, body space. */ readonly inertia = new Vector3()
  /** @internal */ readonly prevPosition = new Vector3()
  /** @internal */ readonly prevQuaternion = new Quaternion()
  /** @internal Neutral pose. */ readonly restPosition = new Vector3()
  /** @internal */ readonly restQuaternion = new Quaternion()

  /** @internal */
  constructor(desc: BodyDesc) {
    this.name = desc.name
    this.radius = desc.radius
    this.mass = desc.mass
    this.invMass = desc.mass > 0 ? 1 / desc.mass : 0
    const a = new Vector3(...desc.a)
    const axis = new Vector3(...desc.b).sub(a)
    this.halfHeight = axis.length() / 2
    this.restPosition.copy(a).addScaledVector(axis, 0.5)
    if (this.halfHeight > 0) this.restQuaternion.setFromUnitVectors(new Vector3(0, 1, 0), axis.normalize())
    // A solid cylinder as long as the core plus two thirds of the caps: close to a capsule, and simple.
    const r = desc.radius
    const len = 2 * this.halfHeight + (4 / 3) * r
    const m = desc.mass * (desc.inertiaScale ?? 1)
    const side = (m * (3 * r * r + len * len)) / 12
    this.inertia.set(side, (m * r * r) / 2, side)
    if (this.invMass > 0) this.invInertia.set(1 / side, 2 / (m * r * r), 1 / side)
    this.position.copy(this.restPosition)
    this.quaternion.copy(this.restQuaternion)
  }
}

interface Joint {
  desc: JointDesc
  parent: RagdollBody
  child: RagdollBody
  /** Anchor in each body's frame. */
  anchorP: Vector3
  anchorC: Vector3
  /** Joint frame in each body's frame. */
  frameP: Quaternion
  frameC: Quaternion
  /** Joint frame at the neutral pose, world space. */
  rest: Quaternion
  /** Limits after `limitScale`. */
  limits: JointLimits
  /** Motor target as asked, and clamped to the limits. */
  wanted: Quaternion
  target: Quaternion
  curve: readonly (readonly [number, number])[]
  curveStart: number
  atLimit: boolean
  /** Inertia of the child's whole subtree about the anchor at the neutral pose: what the motor swings. */
  inertia: number
}

interface Contact {
  body: RagdollBody
  r: Vector3
  n: Vector3
  /** The contact pair's record for events, and the other side's when it is another ragdoll's kinematic body. */
  touch: Touch | null
  mirror: Touch | null
}

/** Tag of the height-function ground in {@link ContactEvent}s. */
export const GROUND_TAG = 'ground'
/** Contact events kept for a sim nobody drains. */
const MAX_PENDING = 256
/** Contact pair keys: other thing × KEY + body index (so at most KEY bodies per ragdoll). */
const KEY = 256
/** Other-thing ids of another ragdoll's bodies start here (ids below are the ground, 0, and colliders, 1 + id). */
const OTHER_RAGDOLL = 2 ** 25
let nextId = 0
const NONE: readonly ContactEvent[] = Object.freeze([])

// Scratch, so a step allocates nothing.
const _a = new Vector3()
const _b = new Vector3()
const _c = new Vector3()
const _d = new Vector3()
const _n = new Vector3()
const _p = new Vector3()
const _r1 = new Vector3()
const _r2 = new Vector3()
const _w = new Vector3()
const _f1 = new Quaternion()
const _f2 = new Quaternion()
const _q = new Quaternion()
const _q2 = new Quaternion()
const _dq = new Quaternion()
const _i0 = new Vector3()
const _i1 = new Vector3()
const _j0 = new Vector3()
const _j1 = new Vector3()
const _rel = new Quaternion()
const _e0 = new Vector3()
const _e1 = new Vector3()
const _sp = new Vector3()
const _sn = new Vector3()
const _v1 = new Vector3()
const _v2 = new Vector3()
const _imp = new Vector3()
const _pt = new Vector3()
const _ids: number[] = []
/** Fastest a contact pushes a body out of ground it was already inside, m/s (see solveGround). */
const MAX_DEPENETRATION = 2
const LIMIT_SHOWN = Math.cos((0.5 * Math.PI) / 180 / 2) // `atLimit` from 0.5° past a limit
const _clamped = new Quaternion()

/** `I⁻¹ v` in world space, into `out`. */
function invInertiaTimes(b: RagdollBody, v: Vector3, out: Vector3): Vector3 {
  _q.copy(b.quaternion).invert()
  out.copy(v).applyQuaternion(_q).multiply(b.invInertia)
  return out.applyQuaternion(b.quaternion)
}

/** Generalised inverse mass of a positional correction along unit `n` at offset `r` from the centre of mass. */
function wPos(b: RagdollBody, r: Vector3, n: Vector3): number {
  if (b.invMass === 0) return 0
  _w.crossVectors(r, n).applyQuaternion(_q.copy(b.quaternion).invert())
  const i = b.invInertia
  return b.invMass + _w.x * _w.x * i.x + _w.y * _w.y * i.y + _w.z * _w.z * i.z
}

/** Generalised inverse mass of a rotation about unit `n`. */
function wRot(b: RagdollBody, n: Vector3): number {
  if (b.invMass === 0) return 0
  _w.copy(n).applyQuaternion(_q.copy(b.quaternion).invert())
  const i = b.invInertia
  return _w.x * _w.x * i.x + _w.y * _w.y * i.y + _w.z * _w.z * i.z
}

/** Rotates `b` by the small rotation vector `I⁻¹ p` (first order, then normalised). */
function rotate(b: RagdollBody, p: Vector3, sign: number) {
  invInertiaTimes(b, p, _w).multiplyScalar(0.5 * sign)
  const q = b.quaternion
  _dq.set(_w.x, _w.y, _w.z, 0).multiply(q)
  q.set(q.x + _dq.x, q.y + _dq.y, q.z + _dq.z, q.w + _dq.w).normalize()
}

/** Applies positional impulse `p` at offset `r` (sign +1 or −1). */
function push(b: RagdollBody, p: Vector3, r: Vector3, sign: number) {
  if (b.invMass === 0) return
  b.position.addScaledVector(p, b.invMass * sign)
  rotate(b, _c.crossVectors(r, p), sign)
}

/** World frame of a joint on body `b`, local frame `f`, into `out`. */
const frameOf = (b: RagdollBody, f: Quaternion, out: Quaternion) => out.copy(b.quaternion).multiply(f)

/** Closest points between segments p0-p1 and q0-q1, into `cp` and `cq`. */
function closestPoints(p0: Vector3, p1: Vector3, q0: Vector3, q1: Vector3, cp: Vector3, cq: Vector3) {
  const d1 = _a.subVectors(p1, p0)
  const d2 = _b.subVectors(q1, q0)
  const r = _d.subVectors(p0, q0)
  const a = d1.dot(d1)
  const e = d2.dot(d2)
  const f = d2.dot(r)
  let s = 0
  let t = 0
  if (a <= 1e-12 && e <= 1e-12) {
    // both points
  } else if (a <= 1e-12) t = Math.min(1, Math.max(0, f / e))
  else {
    const c = d1.dot(r)
    if (e <= 1e-12) s = Math.min(1, Math.max(0, -c / a))
    else {
      const b = d1.dot(d2)
      const den = a * e - b * b
      s = den > 1e-12 ? Math.min(1, Math.max(0, (b * f - c * e) / den)) : 0
      t = (b * s + f) / e
      if (t < 0) {
        t = 0
        s = Math.min(1, Math.max(0, -c / a))
      } else if (t > 1) {
        t = 1
        s = Math.min(1, Math.max(0, (b - c) / a))
      }
    }
  }
  cp.copy(p0).addScaledVector(d1, s)
  cq.copy(q0).addScaledVector(d2, t)
}

/** Ends of a body's core segment, world space. */
function ends(b: RagdollBody, e0: Vector3, e1: Vector3) {
  e1.set(0, b.halfHeight, 0).applyQuaternion(b.quaternion)
  e0.copy(b.position).sub(e1)
  e1.add(b.position)
}

/**
 * The ragdoll solver: rigid capsules joined by swing-twist and hinge joints with motors, standing on a height
 * function. Extended position-based dynamics (Müller et al., *Detailed Rigid Body Simulation with Extended Position
 * Based Dynamics*, 2020): every substep predicts the bodies, then moves them to satisfy the joints, limits, motors
 * and contacts, and reads the velocities back from the moves. Motors are compliant angular constraints (implicit
 * springs, stable at any strength) with their torque capped, so a weak or blocked motor gives in to gravity and
 * contacts. Deterministic: the same inputs in the same order give bit-identical results. No DOM or GPU, so it runs
 * in tests, workers and servers; {@link Ragdoll} draws it.
 */
export class RagdollSim {
  /** The bodies and joints it was built from. */
  readonly desc: RagdollDesc
  /** Live settings (only the solver ones matter here; see {@link RagdollSim.set}). */
  readonly options: RagdollOptions
  /** The bodies, in {@link RagdollDesc} order. */
  readonly bodies: RagdollBody[]
  private ground: HeightFn | null = null
  /** Remembered ground samples on the `groundCell` grid, by packed cell index. */
  private cells = new Map<number, number>()
  /** Simulated time in seconds. */
  time = 0
  /** Whether the root body has been still (below 0.2 m/s and 0.5 rad/s) for half a second. */
  settled = false
  /**
   * Static colliders it hits besides the ground (props, tree trunks, rocks); one set can serve many ragdolls. Null:
   * none.
   */
  colliders: ColliderSet | null = null
  /** What other ragdolls' contact events say they hit when they hit this one. */
  tag = 'ragdoll'
  /**
   * In a {@link RagdollWorld}: moved from outside (an animated character placing it every frame) instead of simulated.
   * Ragdolls bounce off its bodies, which don't move, and it still hears those hits ({@link drainContacts}).
   */
  kinematic = false
  /** The {@link RagdollWorld} stepping it, if any (set by `RagdollWorld.add`). */
  world: RagdollWorld | null = null
  /** @internal Unique per sim, for contact pair keys. */
  readonly id = nextId++
  /** @internal World-space bounds of each body for this step's broadphase: min x, y, z, max x, y, z per body. */
  readonly bounds: Float64Array
  private readonly joints: Joint[]
  private readonly pairs: [RagdollBody, RagdollBody][] = []
  private readonly contacts: Contact[] = []
  private contactCount = 0
  private stillFor = 0
  private readonly tracker: ContactTracker
  private pending: ContactEvent[] = []
  /** This step's collider candidates: body index, collider id, flattened. */
  private readonly candidates: number[] = []

  /**
   * @param desc Bodies and joints at the neutral pose; the bodies start there.
   * @param input Settings; anything left out uses {@link DEFAULT_RAGDOLL}.
   * @param height Ground height function.
   */
  constructor(desc: RagdollDesc, input: Partial<RagdollOptions> = {}, height?: HeightFn) {
    this.desc = desc
    this.options = {
      ...DEFAULT_RAGDOLL,
      ...input,
      appearance: { ...DEFAULT_RAGDOLL.appearance, ...input.appearance }
    }
    this.ground = height ?? null
    this.bodies = desc.bodies.map((b) => new RagdollBody(b))
    this.bounds = new Float64Array(this.bodies.length * 6)
    this.tracker = new ContactTracker(this.options.contactThreshold)
    this.joints = desc.joints.map((j) => {
      const parent = this.bodies[j.parent]
      const child = this.bodies[j.child]
      const anchor = new Vector3(...j.anchor)
      const rest = new Quaternion(...j.frame).normalize()
      const invP = parent.restQuaternion.clone().invert()
      const invC = child.restQuaternion.clone().invert()
      return {
        desc: j,
        parent,
        child,
        anchorP: anchor.clone().sub(parent.restPosition).applyQuaternion(invP),
        anchorC: anchor.clone().sub(child.restPosition).applyQuaternion(invC),
        frameP: invP.clone().multiply(rest),
        frameC: invC.clone().multiply(rest),
        rest,
        limits: { swing1: [0, 0], swing2: [0, 0], twist: [0, 0] },
        wanted: new Quaternion(),
        target: new Quaternion(),
        curve: STRENGTH_PRESETS.full,
        curveStart: 0,
        atLimit: false,
        inertia: 0
      }
    })
    // Each motor swings its child and everything below it, so its stiffness uses that subtree's inertia about the joint
    // (point masses plus each body's mean principal inertia): then motorFrequency means the same on a hand as on a leg.
    for (const j of [...this.joints].reverse()) {
      const anchor = new Vector3(...j.desc.anchor)
      const below = (i: number): number[] => [
        i,
        ...desc.joints.filter((k) => k.parent === i).flatMap((k) => below(k.child))
      ]
      for (const i of below(j.desc.child)) {
        const b = this.bodies[i]
        j.inertia += b.mass * b.restPosition.distanceToSquared(anchor) + (b.inertia.x + b.inertia.y + b.inertia.z) / 3
      }
    }
    // Pairs that may collide: not jointed together, and apart at the neutral pose (touching neighbours like the thighs
    // and the pelvis would otherwise fight forever).
    const jointed = new Set(desc.joints.map((j) => `${j.parent},${j.child}`))
    for (let i = 0; i < this.bodies.length; i++) {
      for (let k = i + 1; k < this.bodies.length; k++) {
        const bi = this.bodies[i]
        const bk = this.bodies[k]
        if (jointed.has(`${i},${k}`) || jointed.has(`${k},${i}`) || (bi.invMass === 0 && bk.invMass === 0)) continue
        ends(bi, _i0, _i1)
        ends(bk, _j0, _j1)
        closestPoints(_i0, _i1, _j0, _j1, _r1, _r2)
        if (_r1.distanceTo(_r2) > bi.radius + bk.radius + 0.01) this.pairs.push([bi, bk])
      }
    }
    this.applyLimits()
  }

  /** Changes settings; limits and motor targets follow `limitScale` at once. */
  /** Ground height at (x, z) (NaN: no ground there), or null for no ground. Setting it forgets the sampled grid. */
  get height(): HeightFn | null {
    return this.ground
  }

  set height(height: HeightFn | null) {
    this.ground = height
    this.cells.clear()
  }

  set(input: Partial<RagdollOptions>): this {
    if (input.groundCell !== undefined && input.groundCell !== this.options.groundCell) this.cells.clear()
    Object.assign(this.options, input)
    this.tracker.threshold = this.options.contactThreshold
    this.applyLimits()
    return this
  }

  /**
   * Takes the contact events since the last call: one per contact a body made, or pressed harder (by more than
   * `contactThreshold`), in each physics step. Only the latest 256 wait for a caller that never drains.
   */
  drainContacts(): readonly ContactEvent[] {
    if (!this.pending.length) return NONE
    const out = this.pending
    this.pending = []
    return out
  }

  private applyLimits() {
    const k = Math.max(0, this.options.limitScale)
    for (const j of this.joints) {
      const { swing1, swing2, twist } = j.desc.limits
      j.limits.swing1 = [swing1[0] * k, swing1[1] * k]
      j.limits.swing2 = [swing2[0] * k, swing2[1] * k]
      j.limits.twist = [twist[0] * k, twist[1] * k]
      clampSwingTwist(j.wanted, j.limits, j.target)
    }
  }

  /**
   * Sets the pose the motors chase (see {@link RagdollPose}). Each joint's target is the rotation between its bodies
   * in that pose, clamped to the joint's limits (a target outside them would make the motor fight the limit forever).
   */
  setTarget(pose: RagdollPose): this {
    for (const j of this.joints) {
      const p = j.desc.parent * 4
      const c = j.desc.child * 4
      // target = R⁻¹ · Dp⁻¹ · Dc · R, with R the joint's neutral world frame.
      _f1.set(pose[p], pose[p + 1], pose[p + 2], pose[p + 3]).invert()
      _f2.set(pose[c], pose[c + 1], pose[c + 2], pose[c + 3])
      j.wanted.copy(j.rest).invert().multiply(_f1).multiply(_f2).multiply(j.rest).normalize()
      clampSwingTwist(j.wanted, j.limits, j.target)
    }
    return this
  }

  /**
   * Sets a strength curve (or a constant, or a {@link STRENGTH_PRESETS} name), starting now, on the joints whose
   * child body is in `bodies` (default: every joint). It multiplies `options.strength` and each joint's strength.
   */
  setStrength(curve: number | StrengthCurve | StrengthPreset, bodies?: readonly string[]): this {
    const keys =
      typeof curve === 'number' ? [[0, curve] as const] : typeof curve === 'string' ? STRENGTH_PRESETS[curve] : curve
    for (const j of this.joints) {
      if (bodies && !bodies.includes(j.child.name)) continue
      j.curve = keys
      j.curveStart = this.time
    }
    return this
  }

  /**
   * Moves the whole ragdoll, at rest or moving as one: the root body (the first) to `position`, every body to
   * `quaternion` × its pose rotation × its neutral orientation (default pose: neutral), joints kept together.
   */
  place(position: Vector3, quaternion: Quaternion, pose?: RagdollPose, velocity?: Vector3): this {
    const set = (b: RagdollBody, i: number) => {
      _q2.copy(quaternion)
      if (pose) _q2.multiply(_dq.set(pose[i * 4], pose[i * 4 + 1], pose[i * 4 + 2], pose[i * 4 + 3]))
      b.quaternion.copy(_q2).multiply(b.restQuaternion).normalize()
    }
    set(this.bodies[0], 0)
    this.bodies[0].position.copy(position)
    for (const j of this.joints) {
      set(j.child, j.desc.child)
      _a.copy(j.anchorP).applyQuaternion(j.parent.quaternion).add(j.parent.position)
      j.child.position.copy(_a).sub(_b.copy(j.anchorC).applyQuaternion(j.child.quaternion))
    }
    for (const b of this.bodies) {
      b.velocity.set(0, 0, 0)
      if (velocity && b.invMass > 0) b.velocity.copy(velocity)
      b.angularVelocity.set(0, 0, 0)
      b.prevPosition.copy(b.position)
      b.prevQuaternion.copy(b.quaternion)
    }
    this.settled = false
    this.stillFor = 0
    return this
  }

  /** Applies an impulse (N·s, world space) at a world point on body `body` (index or name), as from a hit. */
  applyImpulse(body: number | string, impulse: Vector3, point: Vector3): this {
    const b = typeof body === 'number' ? this.bodies[body] : this.bodies.find((x) => x.name === body)
    if (!b || b.invMass === 0) return this
    b.velocity.addScaledVector(impulse, b.invMass)
    b.angularVelocity.add(invInertiaTimes(b, _c.subVectors(point, b.position).cross(impulse), _d))
    this.settled = false
    this.stillFor = 0
    return this
  }

  /** The current rotation of joint `j` (child frame relative to parent frame, in the joint frame), into `out`. */
  jointRotation(j: number, out: Quaternion): Quaternion {
    return out.copy(this.relative(this.joints[j], _rel))
  }

  /** The motor target of joint `j`, clamped to its limits, into `out`. */
  jointTarget(j: number, out: Quaternion): Quaternion {
    return out.copy(this.joints[j].target)
  }

  /** Whether joint `j` was on a limit during the last substep. */
  atLimit(j: number): boolean {
    return this.joints[j].atLimit
  }

  /** The current pose: each body's world rotation away from its neutral orientation (see {@link RagdollPose}). */
  readPose(out: RagdollPose = new Float32Array(this.bodies.length * 4)): RagdollPose {
    this.bodies.forEach((b, i) => {
      _q2.copy(b.restQuaternion).invert().premultiply(b.quaternion)
      out.set([_q2.x, _q2.y, _q2.z, _q2.w], i * 4)
    })
    return out
  }

  /** Total kinetic energy in J. */
  kineticEnergy(): number {
    let e = 0
    for (const b of this.bodies) {
      if (b.invMass === 0) continue
      _w.copy(b.angularVelocity).applyQuaternion(_q.copy(b.quaternion).invert())
      e += 0.5 * b.mass * b.velocity.lengthSq()
      e += 0.5 * (b.inertia.x * _w.x * _w.x + b.inertia.y * _w.y * _w.y + b.inertia.z * _w.z * _w.z)
    }
    return e
  }

  /** Gravitational potential energy in J, zero at y = 0. */
  potentialEnergy(): number {
    let e = 0
    for (const b of this.bodies) e -= b.mass * this.options.gravity * b.position.y
    return e
  }

  /**
   * Advances `dt` seconds as one step of `options.substeps` substeps, alone: a {@link RagdollWorld} member steps with
   * the world instead, to collide with the other ragdolls in it.
   */
  step(dt: number): void {
    const n = Math.max(1, Math.round(this.options.substeps))
    const h = dt / n
    this.beginStep(dt)
    for (let s = 0; s < n; s++) {
      this.solveSubstep(h)
      this.finishSubstep(h)
    }
    this.endStep(dt)
  }

  /** @internal Starts a step: contact bookkeeping and the collider broadphase (bounds grown by this step's motion). */
  beginStep(dt: number): void {
    this.tracker.begin()
    this.candidates.length = 0
    const margin = 0.05
    this.bodies.forEach((b, i) => {
      ends(b, _e0, _e1)
      const grow =
        b.radius +
        margin +
        (this.kinematic ? 0 : (b.velocity.length() + b.angularVelocity.length() * b.halfHeight) * dt)
      const o = i * 6
      this.bounds[o] = Math.min(_e0.x, _e1.x) - grow
      this.bounds[o + 1] = Math.min(_e0.y, _e1.y) - grow
      this.bounds[o + 2] = Math.min(_e0.z, _e1.z) - grow
      this.bounds[o + 3] = Math.max(_e0.x, _e1.x) + grow
      this.bounds[o + 4] = Math.max(_e0.y, _e1.y) + grow
      this.bounds[o + 5] = Math.max(_e0.z, _e1.z) + grow
      if (!this.colliders || this.kinematic || b.invMass === 0) return
      _v1.set(this.bounds[o], this.bounds[o + 1], this.bounds[o + 2])
      _v2.set(this.bounds[o + 3], this.bounds[o + 4], this.bounds[o + 5])
      _ids.length = 0
      for (const id of this.colliders.query(_v1, _v2, _ids)) this.candidates.push(i, id)
    })
  }

  /** @internal First half of a substep: predict, then joints, ground, colliders and self-collision. */
  solveSubstep(h: number): void {
    const o = this.options
    this.integrate(h)
    this.contactCount = 0
    for (const j of this.joints) this.solveJoint(j, h)
    if (this.ground) for (let i = 0; i < this.bodies.length; i++) this.solveGround(this.bodies[i], i, h)
    if (this.colliders) this.solveColliders(h)
    if (o.selfCollision) for (const [a, b] of this.pairs) this.solvePair(a, b)
  }

  /** @internal Second half of a substep: velocities from the moves, then joint and contact damping. */
  finishSubstep(h: number): void {
    this.updateVelocities(h)
    for (const j of this.joints) this.dampJoint(j, h)
    this.dampContacts()
  }

  /** @internal Ends a step: time, rest, and this step's contact events. */
  endStep(dt: number): void {
    if (!this.kinematic) {
      this.time += dt
      const root = this.bodies[0]
      this.stillFor = root.velocity.length() < 0.2 && root.angularVelocity.length() < 0.5 ? this.stillFor + dt : 0
      this.settled = this.stillFor >= 0.5
    }
    this.tracker.end(this.pending)
    if (this.pending.length > MAX_PENDING) this.pending.splice(0, this.pending.length - MAX_PENDING)
  }

  /** @internal The contact record of body `i` against thing `other` (see KEY), created on first touch this step. */
  touch(i: number, other: number, tag: string): Touch {
    return this.tracker.touch(other * KEY + i, this.bodies[i].name, tag)
  }

  private integrate(h: number) {
    const g = this.options.gravity
    for (const b of this.bodies) {
      b.prevPosition.copy(b.position)
      b.prevQuaternion.copy(b.quaternion)
      if (b.invMass === 0) continue
      b.velocity.y += g * h
      b.position.addScaledVector(b.velocity, h)
      const w = b.angularVelocity
      const q = b.quaternion
      _dq.set(w.x, w.y, w.z, 0).multiply(q)
      q.set(q.x + 0.5 * h * _dq.x, q.y + 0.5 * h * _dq.y, q.z + 0.5 * h * _dq.z, q.w + 0.5 * h * _dq.w).normalize()
    }
  }

  private strengthOf(j: Joint): number {
    const s = this.options.strength * sampleCurve(j.curve, this.time - j.curveStart) * j.desc.strength
    return s < 0 ? 0 : s > 1 ? 1 : s
  }

  /** Joint rotation of `j` (see {@link RagdollSim.jointRotation}), into `out` (not `_f1`, `_f2`, `_q2` or `_dq`). */
  private relative(j: Joint, out: Quaternion): Quaternion {
    frameOf(j.parent, j.frameP, out).invert()
    return out.multiply(frameOf(j.child, j.frameC, _f2))
  }

  /**
   * Rotates the child against the parent by the rotation taking joint rotation `from` to `to`, as an angular
   * constraint with compliance `alpha` over h² (0: hard), its impulse capped at `maxImpulse`.
   */
  private turn(j: Joint, from: Quaternion, to: Quaternion, alpha: number, maxImpulse: number) {
    // World rotation that moves the child frame onto parent frame × to: F1 · to · from⁻¹ · F1⁻¹.
    frameOf(j.parent, j.frameP, _f1)
    _dq.copy(_f1).multiply(to).multiply(_q2.copy(from).invert()).multiply(_q2.copy(_f1).invert())
    toRotationVector(_dq, _n)
    const theta = _n.length()
    if (theta < 1e-9) return
    _n.divideScalar(theta)
    const w = wRot(j.parent, _n) + wRot(j.child, _n)
    if (w === 0) return
    const dl = Math.min(theta / (w + alpha), maxImpulse)
    _p.copy(_n).multiplyScalar(dl)
    rotate(j.child, _p, 1)
    rotate(j.parent, _p, -1)
  }

  private solveJoint(j: Joint, h: number) {
    const o = this.options
    // Motor: a compliant constraint toward the target with stiffness s·(2πf)²·I (compliance w / (s·(2πf)²) over h²),
    // its torque capped at maxTorque.
    const s = this.strengthOf(j)
    if (s > 0) {
      const k = s * (2 * Math.PI * o.motorFrequency) ** 2 * j.inertia // N·m per rad
      this.turn(j, this.relative(j, _rel), j.target, 1 / (k * h * h), j.desc.maxTorque * o.maxTorque * h * h)
    }
    // Limits: hard.
    j.atLimit = false
    if (clampSwingTwist(this.relative(j, _rel), j.limits, _clamped)) {
      j.atLimit = Math.abs(_rel.dot(_clamped)) < LIMIT_SHOWN // past it by more than numerical noise (hinges always correct)
      this.turn(j, _rel, _clamped, 0, Infinity)
    }
    // Ball socket: pull the two anchors together.
    const a1 = _r1.copy(j.anchorP).applyQuaternion(j.parent.quaternion)
    const a2 = _r2.copy(j.anchorC).applyQuaternion(j.child.quaternion)
    _d.copy(j.parent.position).add(a1).sub(j.child.position).sub(a2)
    const c = _d.length()
    if (c < 1e-9) return
    _n.copy(_d).divideScalar(c)
    const w = wPos(j.parent, a1, _n) + wPos(j.child, a2, _n)
    if (w === 0) return
    _p.copy(_n).multiplyScalar(c / w)
    push(j.child, _p, a2, 1)
    push(j.parent, _p, a1, -1)
  }

  private solveGround(b: RagdollBody, i: number, h: number) {
    if (b.invMass === 0) return
    const ends = b.halfHeight > b.radius ? 3 : b.halfHeight > 0 ? 2 : 1
    for (let e = 0; e < ends; e++) {
      const y = ends === 1 ? 0 : e === 2 ? 0 : e === 0 ? -b.halfHeight : b.halfHeight
      const sp = _sp.set(0, y, 0).applyQuaternion(b.quaternion).add(b.position)
      const g = this.groundAt(sp.x, sp.z, _sn)
      if (!(g === g)) continue
      const depth = b.radius - (sp.y - g) * _sn.y
      if (depth <= 0) continue
      this.solveStatic(b, sp, _sn, depth, h, this.touch(i, 0, GROUND_TAG), null)
    }
  }

  /** Bodies against the static colliders this step's broadphase found near them. */
  private solveColliders(h: number) {
    const set = this.colliders!
    const c = this.candidates
    for (let k = 0; k < c.length; k += 2) {
      const i = c[k]
      const shape = set.shape(c[k + 1])
      if (!shape) continue
      const b = this.bodies[i]
      ends(b, _e0, _e1)
      // The capsule's ends, and the point of its core deepest in the shape when that is away from both ends.
      const deep = b.halfHeight > 0 ? shape.deepest(_e0, _e1) : 0
      const samples = b.halfHeight === 0 ? 1 : deep > 0.15 && deep < 0.85 ? 3 : 2
      for (let s = 0; s < samples; s++) {
        const t = samples === 1 ? 0 : s === 2 ? deep : s
        if (s) ends(b, _e0, _e1) // the last sample's push moved it
        _sp.copy(_e0).lerp(_e1, t)
        const depth = b.radius - shape.distance(_sp, _sn)
        if (depth <= 0) continue
        this.solveStatic(b, _sp, _sn, depth, h, this.touch(i, 1 + c[k + 1], shape.tag), null)
      }
    }
  }

  /**
   * @internal A contact against something that does not move (ground, collider, kinematic body): body `b`'s core point
   * `sp` is `depth` too close along unit `n` (out of the obstacle). Pushes it out (capped for old penetration), applies
   * static friction, records it for damping and adds the impulses to `touch` (and, negated, to `mirror`).
   */
  solveStatic(b: RagdollBody, sp: Vector3, n: Vector3, depth: number, h: number, touch: Touch, mirror: Touch | null) {
    const r = _r1.copy(sp).addScaledVector(n, -b.radius).sub(b.position) // deepest point, from the centre of mass
    const speed = Math.max(0, -_v1.crossVectors(b.angularVelocity, r).add(b.velocity).dot(n))
    // Penetration made by this substep's own motion is undone in full. Older penetration (ground that jumps under a
    // moving sample: rough or badly sampled terrain) comes out at MAX_DEPENETRATION at most, or it would be a launch.
    _q.copy(b.quaternion).invert()
    const moved = _d
      .copy(r)
      .add(b.position)
      .sub(_c.copy(r).applyQuaternion(_q).applyQuaternion(b.prevQuaternion).add(b.prevPosition))
    const fix = Math.min(depth, Math.max(0, -moved.dot(n)) + MAX_DEPENETRATION * h)
    const w = wPos(b, r, n)
    const dl = fix / w
    _p.copy(n).multiplyScalar(dl)
    push(b, _p, r, 1)
    _pt.copy(r).add(b.position)
    _imp.copy(_p).divideScalar(h)
    touch.add(_imp, _pt, n, speed)
    if (mirror) mirror.add(_imp.negate(), _pt, _v2.copy(n).negate(), speed)
    // Static friction, positional: undo the tangential slide of the contact point this substep, up to μ·λn.
    _q.copy(b.quaternion).invert()
    const local = _b.copy(r).applyQuaternion(_q) // contact point in body space (pose before this push is close enough)
    const prev = _c.copy(local).applyQuaternion(b.prevQuaternion).add(b.prevPosition)
    const now = _d.copy(r).add(b.position)
    const slide = now.sub(prev)
    slide.addScaledVector(n, -slide.dot(n))
    const len = slide.length()
    if (len > 1e-9) {
      slide.divideScalar(len)
      const jt = len / wPos(b, r, slide)
      const max = this.options.friction * dl
      _p.copy(slide).multiplyScalar(-(jt < max ? jt : max))
      push(b, _p, r, 1)
      _imp.copy(_p).divideScalar(h)
      touch.push(_imp)
      mirror?.push(_imp.negate())
    }
    const contact =
      this.contacts[this.contactCount] ??
      (this.contacts[this.contactCount] = { body: b, r: new Vector3(), n: new Vector3(), touch: null, mirror: null })
    contact.body = b
    contact.r.copy(r)
    contact.n.copy(n)
    contact.touch = touch
    contact.mirror = mirror
    this.contactCount++
  }

  /** Ground height at (x, z), with its normal in `normal` (up where the slope can't be had). */
  private groundAt(x: number, z: number, normal: Vector3): number {
    const height = this.ground!
    const c = this.options.groundCell
    if (!(c > 0)) {
      const k = 0.05
      const g = height(x, z)
      normal.set(height(x - k, z) - height(x + k, z), 2 * k, height(x, z - k) - height(x, z + k))
      if (!(normal.x === normal.x && normal.z === normal.z)) normal.set(0, 1, 0)
      normal.normalize()
      return g
    }
    // Bilinear on the grid; the normal comes from the same four corners.
    const fx = x / c
    const fz = z / c
    const ix = Math.floor(fx)
    const iz = Math.floor(fz)
    const tx = fx - ix
    const tz = fz - iz
    const h00 = this.cell(ix, iz, c)
    const h10 = this.cell(ix + 1, iz, c)
    const h01 = this.cell(ix, iz + 1, c)
    const h11 = this.cell(ix + 1, iz + 1, c)
    const dx = ((h10 - h00) * (1 - tz) + (h11 - h01) * tz) / c
    const dz = ((h01 - h00) * (1 - tx) + (h11 - h10) * tx) / c
    normal.set(-dx, 1, -dz)
    if (!(normal.x === normal.x && normal.z === normal.z)) normal.set(0, 1, 0)
    normal.normalize()
    return (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz
  }

  private cell(ix: number, iz: number, c: number): number {
    // Packed index: exact for |ix|, |iz| < 2^24 cells (1600 km at 10 cm).
    const key = (ix + 0x1000000) * 0x2000000 + (iz + 0x1000000)
    let h = this.cells.get(key)
    if (h === undefined) {
      // ponytail: forget everything past 64k samples (~650 m² at 10 cm); an LRU would keep the ones under the ragdoll.
      if (this.cells.size >= 65536) this.cells.clear()
      h = this.ground!(ix * c, iz * c)
      this.cells.set(key, h)
    }
    return h
  }

  private solvePair(a: RagdollBody, b: RagdollBody) {
    ends(a, _i0, _i1)
    ends(b, _j0, _j1)
    closestPoints(_i0, _i1, _j0, _j1, _r1, _r2)
    _n.subVectors(_r1, _r2)
    const dist = _n.length()
    const pen = a.radius + b.radius - dist
    if (pen <= 0 || dist < 1e-9) return
    _n.divideScalar(dist)
    const ra = _r1.addScaledVector(_n, -a.radius).sub(a.position)
    const rb = _r2.addScaledVector(_n, b.radius).sub(b.position)
    const w = wPos(a, ra, _n) + wPos(b, rb, _n)
    if (w === 0) return
    _p.copy(_n).multiplyScalar(pen / w)
    push(a, _p, ra, 1)
    push(b, _p, rb, -1)
  }

  private updateVelocities(h: number) {
    const max = this.options.maxAngularVelocity
    for (const b of this.bodies) {
      if (b.invMass === 0) continue
      b.velocity.subVectors(b.position, b.prevPosition).divideScalar(h)
      _dq.copy(b.prevQuaternion).invert().premultiply(b.quaternion)
      const k = (_dq.w < 0 ? -2 : 2) / h
      b.angularVelocity.set(_dq.x * k, _dq.y * k, _dq.z * k)
      const w = b.angularVelocity.length()
      if (w > max) b.angularVelocity.multiplyScalar(max / w)
    }
  }

  /** Motor damping toward zero relative spin, then joint friction (scaled by 1 − strength), both torque-capped. */
  private dampJoint(j: Joint, h: number) {
    const o = this.options
    const s = this.strengthOf(j)
    // A damper of `c` N·m·s/rad on the relative spin, never past stopping it, its torque capped.
    const brake = (c: number, maxTorque: number) => {
      _d.subVectors(j.child.angularVelocity, j.parent.angularVelocity)
      const rel = _d.length()
      if (rel < 1e-9 || maxTorque <= 0) return
      _n.copy(_d).divideScalar(rel)
      const w = wRot(j.parent, _n) + wRot(j.child, _n)
      if (w === 0) return
      const impulse = Math.min(c * rel * h, rel / w, maxTorque * h)
      _p.copy(_n).multiplyScalar(-impulse)
      j.child.angularVelocity.add(invInertiaTimes(j.child, _p, _c))
      j.parent.angularVelocity.sub(invInertiaTimes(j.parent, _p, _c))
    }
    // c = 2ζ·√(k·I) with k = s·(2πf)²·I: the damping ratio stays ζ at any strength.
    if (s > 0)
      brake(
        2 * o.motorDamping * Math.sqrt(s) * 2 * Math.PI * o.motorFrequency * j.inertia,
        j.desc.maxTorque * o.maxTorque
      )
    brake(Infinity, o.frictionTorque * (1 - s))
  }

  /** Removes the normal velocity at every contact of this substep (no bounce). */
  private dampContacts() {
    for (let i = 0; i < this.contactCount; i++) {
      const { body: b, r, n, touch, mirror } = this.contacts[i]
      const vn = _a.crossVectors(b.angularVelocity, r).add(b.velocity).dot(n)
      if (vn >= 0) continue
      const w = wPos(b, r, n)
      _p.copy(n).multiplyScalar(-vn / w)
      b.velocity.addScaledVector(_p, b.invMass)
      b.angularVelocity.add(invInertiaTimes(b, _c.crossVectors(r, _p), _d))
      touch?.push(_p)
      mirror?.push(_p.negate())
    }
  }
}

/** @internal Contact key of body `i` of `sim` as the other thing (see KEY). */
export const ragdollKey = (sim: RagdollSim, i: number): number => OTHER_RAGDOLL + sim.id * KEY + i

/** @internal A contact between two simulated bodies, for the world's damping. */
export interface PairContact {
  a: RagdollBody
  b: RagdollBody
  ra: Vector3
  rb: Vector3
  n: Vector3
  ta: Touch
  tb: Touch
}

/** Displacement this substep of the point at offset `r` from `b`'s centre of mass, into `out`. */
function pointMotion(b: RagdollBody, r: Vector3, out: Vector3): Vector3 {
  _q.copy(b.quaternion).invert()
  return out
    .copy(r)
    .add(b.position)
    .sub(_c.copy(r).applyQuaternion(_q).applyQuaternion(b.prevQuaternion).add(b.prevPosition))
}

/**
 * @internal Body `ia` of `sa` against body `ib` of `sb`, two different ragdolls: a kinematic one is an obstacle for the
 * other (a static contact), two simulated ones push each other apart by their masses with friction. Returns the pair
 * contact to damp, filled into `slot`, or null.
 */
export function solveBodies(
  sa: RagdollSim,
  ia: number,
  sb: RagdollSim,
  ib: number,
  h: number,
  slot: PairContact
): PairContact | null {
  const a = sa.bodies[ia]
  const b = sb.bodies[ib]
  ends(a, _i0, _i1)
  ends(b, _j0, _j1)
  closestPoints(_i0, _i1, _j0, _j1, _r1, _r2)
  _n.subVectors(_r1, _r2)
  const dist = _n.length()
  const pen = a.radius + b.radius - dist
  if (pen <= 0) return null
  if (dist > 1e-9) _n.divideScalar(dist)
  else if (_n.subVectors(a.position, b.position).lengthSq() > 1e-18) _n.normalize()
  else _n.set(0, 1, 0)
  const ta = sa.touch(ia, ragdollKey(sb, ib), sb.tag)
  const tb = sb.touch(ib, ragdollKey(sa, ia), sa.tag)
  if (sb.kinematic || b.invMass === 0) {
    _sp.copy(_r1)
    _sn.copy(_n)
    sa.solveStatic(a, _sp, _sn, pen, h, ta, tb)
    return null
  }
  const ra = slot.ra.copy(_r1).addScaledVector(_n, -a.radius).sub(a.position)
  const rb = slot.rb.copy(_r2).addScaledVector(_n, b.radius).sub(b.position)
  const n = slot.n.copy(_n)
  _v1.crossVectors(a.angularVelocity, ra).add(a.velocity)
  _v2.crossVectors(b.angularVelocity, rb).add(b.velocity)
  const speed = Math.max(0, -_v1.sub(_v2).dot(n))
  const closing = pointMotion(a, ra, _v1)
    .sub(pointMotion(b, rb, _v2))
    .dot(n)
  const fix = Math.min(pen, Math.max(0, -closing) + MAX_DEPENETRATION * h)
  const w = wPos(a, ra, n) + wPos(b, rb, n)
  if (w === 0) return null
  const dl = fix / w
  _p.copy(n).multiplyScalar(dl)
  push(a, _p, ra, 1)
  push(b, _p, rb, -1)
  _pt.copy(ra).add(a.position)
  _imp.copy(_p).divideScalar(h)
  ta.add(_imp, _pt, n, speed)
  tb.add(_imp.negate(), _pt, _e0.copy(n).negate(), speed)
  // Static friction between the two, positional, as on the ground.
  const slide = pointMotion(a, ra, _v1).sub(pointMotion(b, rb, _v2))
  slide.addScaledVector(n, -slide.dot(n))
  const len = slide.length()
  if (len > 1e-9) {
    slide.divideScalar(len)
    const wt = wPos(a, ra, slide) + wPos(b, rb, slide)
    const max = ((sa.options.friction + sb.options.friction) / 2) * dl
    const jt = Math.min(len / wt, max)
    _p.copy(slide).multiplyScalar(-jt)
    push(a, _p, ra, 1)
    push(b, _p, rb, -1)
    _imp.copy(_p).divideScalar(h)
    ta.push(_imp)
    tb.push(_imp.negate())
  }
  slot.a = a
  slot.b = b
  slot.ta = ta
  slot.tb = tb
  return slot
}

/** @internal Removes the closing normal velocity of a pair contact (no bounce), after both bodies' velocity update. */
export function dampPair(c: PairContact): void {
  const { a, b, ra, rb, n } = c
  const vn = _a
    .crossVectors(a.angularVelocity, ra)
    .add(a.velocity)
    .sub(_b.crossVectors(b.angularVelocity, rb).add(b.velocity))
    .dot(n)
  if (vn >= 0) return
  const w = wPos(a, ra, n) + wPos(b, rb, n)
  if (w === 0) return
  _p.copy(n).multiplyScalar(-vn / w)
  a.velocity.addScaledVector(_p, a.invMass)
  a.angularVelocity.add(invInertiaTimes(a, _c.crossVectors(ra, _p), _d))
  b.velocity.addScaledVector(_p, -b.invMass)
  b.angularVelocity.sub(invInertiaTimes(b, _c.crossVectors(rb, _p), _d))
  c.ta.push(_p)
  c.tb.push(_p.negate())
}
