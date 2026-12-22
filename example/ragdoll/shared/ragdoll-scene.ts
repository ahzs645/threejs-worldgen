import { Quaternion, Vector3, type Camera } from 'three/webgpu'
import { STRENGTH_PRESETS, createHumanoid, poseFromAngles, type Ragdoll, type StrengthPreset } from 'threejs-ragdoll'

// Shared by the ragdoll sandboxes (ragdoll.ts and ragdoll-r3f.tsx): the target poses, the strength curves, seeded
// drops onto the terrain and a camera that follows the pelvis.

const DESC = createHumanoid()
const both = (a: [number, number, number], left: string, right: string) => ({ [left]: a, [right]: a })

/** Target poses for the motors, in joint angles (degrees, `[swing1, swing2, twist]`; see `poseFromAngles`). */
export const POSES = {
  neutral: {},
  /** Arms over the head and knees up: the protective curl after a fall. */
  tuck: {
    lumbar: [30, 0, 0],
    thoracic: [25, 0, 0],
    lowerNeck: [25, 0, 0],
    ...both([-95, 0, 0], 'leftHip', 'rightHip'),
    ...both([120, 0, 0], 'leftKnee', 'rightKnee'),
    ...both([-70, 20, 0], 'leftShoulder', 'rightShoulder'),
    ...both([-130, 0, 0], 'leftElbow', 'rightElbow')
  },
  sit: {
    ...both([-90, 0, 0], 'leftHip', 'rightHip'),
    ...both([90, 0, 0], 'leftKnee', 'rightKnee'),
    ...both([-30, 0, 0], 'leftShoulder', 'rightShoulder'),
    ...both([-60, 0, 0], 'leftElbow', 'rightElbow')
  },
  /** Arms and legs spread wide: the limits stop it short of what it asks for. */
  starfish: {
    ...both([0, 90, 0], 'leftShoulder', 'rightShoulder'),
    ...both([0, 45, 0], 'leftHip', 'rightHip')
  },
  /** Arms forward to break the fall. */
  brace: {
    lumbar: [15, 0, 0],
    ...both([-90, 10, 0], 'leftShoulder', 'rightShoulder'),
    ...both([-20, 0, 0], 'leftElbow', 'rightElbow'),
    ...both([-30, 0, 0], 'leftHip', 'rightHip'),
    ...both([40, 0, 0], 'leftKnee', 'rightKnee')
  }
} satisfies Record<string, Partial<Record<string, [number, number, number]>>>

/** A target pose name. */
export type PoseName = keyof typeof POSES

/** The strength curve applied at each drop: a preset (from the drop on) or `constant` (the `strength` option alone). */
export const CURVES = ['constant', ...(Object.keys(STRENGTH_PRESETS) as StrengthPreset[])] as const

/** Garments the sandbox can dress the ragdoll in (NeDO cloth; WebGPU only). */
export const GARMENTS = ['coat', 'cape', 'skirt', 'none'] as const

/** The sandbox's own settings (the `sandbox` folder of the panel). */
export interface DropSettings {
  walkBlend: number
  pose: PoseName
  /** NeDO cloth on the ragdoll. */
  garment: (typeof GARMENTS)[number]
  curve: (typeof CURVES)[number]
  /** Metres above the ground at the drop. */
  dropHeight: number
  /** Seconds at rest before it drops again (0: never). */
  redrop: number
}

/** The sandbox defaults. */
export const DEFAULT_DROP: DropSettings = {
  walkBlend: 1,
  pose: 'tuck',
  garment: 'coat',
  curve: 'brace',
  dropHeight: 3,
  redrop: 2.5
}

/** The pose `name` for `ragdoll`'s bodies. */
export function poseOf(name: PoseName) {
  return poseFromAngles(DESC, POSES[name] as Record<string, [number, number, number]>)
}

// Integer hash → [0, 1): drops differ from each other but every page load plays the same sequence.
function rand(i: number): number {
  let h = Math.imul(i ^ 0x9e3779b9, 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

const _q = new Quaternion()
const _axis = new Vector3()

/**
 * Drops the ragdoll for the `n`-th time: `dropHeight` above the ground at `(x, z)`, tumbling (a seeded tilt and
 * spin), in its target pose, with the strength curve restarted.
 */
export function drop(
  ragdoll: Ragdoll,
  n: number,
  settings: DropSettings,
  height: (x: number, z: number) => number,
  x = 0,
  z = 0
) {
  ragdoll.sim.kinematic = false
  const ground = height(x, z)
  const yaw = rand(n * 4) * Math.PI * 2
  const tilt = (0.6 + rand(n * 4 + 1) * 0.9) * (rand(n * 4 + 2) < 0.5 ? -1 : 1)
  _q.setFromAxisAngle(_axis.set(0, 1, 0), yaw).multiply(
    new Quaternion().setFromAxisAngle(_axis.set(1, 0, 0.3).normalize(), tilt)
  )
  const pose = poseOf(settings.pose)
  ragdoll.setTarget(pose)
  ragdoll.setStrength(settings.curve === 'constant' ? 1 : settings.curve)
  const velocity = new Vector3((rand(n * 4 + 3) - 0.5) * 2, 0, (rand(n * 4 + 5) - 0.5) * 2)
  ragdoll.place(new Vector3(x, (Number.isFinite(ground) ? ground : 0) + settings.dropHeight, z), _q, pose, velocity)
}

/**
 * A drop spot: the nearest point (on a spiral from 40 m out to 600 m) on dry land whose ground stays within 8° of level
 * for 5 m around, so the ragdoll lands and settles instead of rolling down a hillside. It starts 40 m out because the
 * demo globe's ground is noisy right at the origin (its north pole).
 */
export function findSpot(height: (x: number, z: number) => number, seaLevel: number): [number, number] {
  const flat = Math.tan((8 * Math.PI) / 180) * 5
  for (let r = 40; r <= 600; r += 8) {
    const n = Math.max(1, Math.round(r / 6))
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2
      const x = Math.cos(a) * r
      const z = Math.sin(a) * r
      const h = height(x, z)
      if (!(h > seaLevel + 4)) continue
      let ok = true
      for (let k = 0; k < 8 && ok; k++)
        ok = Math.abs(height(x + Math.cos(k * 0.785) * 5, z + Math.sin(k * 0.785) * 5) - h) < flat
      if (ok) return [x, z]
    }
  }
  return [40, 0]
}

const _target = new Vector3()

/** Moves `camera` and its orbit `target` along with the pelvis, smoothed, so the orbit stays where the user left it. */
export function follow(ragdoll: Ragdoll, camera: Camera, target: Vector3, dt: number) {
  _target
    .copy(ragdoll.sim.bodies[0].position)
    .sub(target)
    .multiplyScalar(1 - Math.exp(-dt * 3))
  target.add(_target)
  camera.position.add(_target)
}

/** `?freeze=<seconds>`: stop the physics at that simulated time (for screenshots of a fall). */
export const FREEZE = Number.parseFloat(new URLSearchParams(location.search).get('freeze') ?? '')

let lastHit = '—'

/** One line of state for the HUD, with the hardest contact event since the last call. */
export function describe(ragdoll: Ragdoll): string {
  const { sim } = ragdoll
  let limits = 0
  for (let j = 0; j < sim.desc.joints.length; j++) if (sim.atLimit(j)) limits++
  const p = sim.bodies[0].position
  const hits = ragdoll.drainContacts()
  if (hits.length) {
    const e = hits.reduce((a, b) => (b.magnitude > a.magnitude ? b : a))
    lastHit = `${e.body} ← ${e.tag} ${e.speed.toFixed(1)} m/s ${e.magnitude.toFixed(0)} N·s (${hits.length} events)`
  }
  return `${sim.settled ? 'at rest' : 'moving'} · t ${sim.time.toFixed(1)} s · kinetic ${sim.kineticEnergy().toFixed(0)} J · ${limits}/${sim.desc.joints.length} joints at a limit · pelvis (${p.x.toFixed(1)}, ${p.y.toFixed(2)}, ${p.z.toFixed(1)})\nhardest contact ${lastHit}`
}
