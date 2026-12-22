import { Quaternion, Vector3 } from 'three/webgpu'
import type { RagdollPose } from 'threejs-ragdoll'

/**
 * A joint rotation in degrees, `[swing1, swing2, twist]` in the joint's frame, as `threejs-ragdoll`'s
 * `poseFromAngles` reads it: on the limbs negative swing1 is forward flexion (a hip lifting the thigh, a shoulder
 * raising the arm), a knee's positive swing1 bends it, an elbow's negative swing1 bends it, positive swing2 lifts a
 * limb sideways and positive twist turns it outward, on either side.
 */
export type JointAngles = [swing1: number, swing2: number, twist: number]

/** One keyframe of a {@link Clip}. */
export interface ClipKey {
  /** Seconds from the start of the clip. */
  t: number
  /** Joint angles by joint name (`leftHip`, `lumbar`, …); joints left out are at neutral. */
  angles: Partial<Record<string, JointAngles>>
  /** Hips height offset from standing, metres (−0.83 lies the body down); default 0. */
  y?: number
  /** Whole-body pitch about the hips, degrees: positive leans forward, −90 lies on the back; default 0. */
  pitch?: number
}

/**
 * An animation clip as plain JSON: keyframes of joint angles plus a hips height and pitch, played smoothly between
 * keys (Catmull-Rom). The built-in gaits ({@link CLIPS}) put the left foot down at phase 0 and the right at 0.5, so
 * crossfades and blend trees keep the feet in step.
 */
export interface Clip {
  /** Length in seconds. */
  duration: number
  /** Loops (a cycle); otherwise it plays once and holds its last key. */
  loop: boolean
  /** Ground speed the clip is made for, m/s (0 for clips played in place). */
  speed: number
  /** Keyframes, in time order. */
  keys: ClipKey[]
}

/** The hips offset of a sampled clip (see {@link ClipKey}). */
export interface RootOffset {
  /** Hips height offset, metres. */
  y: number
  /** Whole-body pitch, degrees. */
  pitch: number
}

/** A pose: one quaternion per ragdoll body, its rotation away from the neutral stance (`threejs-ragdoll`'s pose). */
export type Pose = RagdollPose

const jointsOf = new WeakMap<Clip, string[]>()

/** Catmull-Rom through p1 and p2 at u in [0, 1]: exact at the keys, smooth through them. */
const spline = (p0: number, p1: number, p2: number, p3: number, u: number) =>
  0.5 * (2 * p1 + (p2 - p0) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u * u + (3 * p1 - p0 - 3 * p2 + p3) * u * u * u)

/**
 * Samples `clip` at `phase` (0 to 1 of its duration) into `angles` (cleared first: joints the clip never moves are
 * left out, so they read neutral) and `root`. Loops wrap smoothly from the last key to the first; one-shots hold their
 * first and last keys.
 */
export function sampleClip(clip: Clip, phase: number, angles: Record<string, JointAngles>, root: RootOffset): void {
  for (const k in angles) delete angles[k]
  const { keys, duration, loop } = clip
  const n = keys.length
  root.y = 0
  root.pitch = 0
  if (!n) return
  let joints = jointsOf.get(clip)
  if (!joints) jointsOf.set(clip, (joints = [...new Set(keys.flatMap((k) => Object.keys(k.angles)))]))
  const time = (loop ? phase - Math.floor(phase) : Math.min(1, Math.max(0, phase))) * duration
  // Segment i → i + 1 holding `time`; loops treat key n as key 0 one duration later.
  let i = n - 1
  while (i > 0 && keys[i].t > time) i--
  const at = (j: number) => (loop ? keys[((j % n) + n) % n] : keys[Math.min(n - 1, Math.max(0, j))])
  const tAt = (j: number) => (loop ? keys[((j % n) + n) % n].t + Math.floor(j / n) * duration : at(j).t)
  const span = tAt(i + 1) - tAt(i)
  const u = span > 0 ? Math.min(1, Math.max(0, (time - tAt(i)) / span)) : 0
  const [k0, k1, k2, k3] = [at(i - 1), at(i), at(i + 1), at(i + 2)]
  const v = (f: (k: ClipKey) => number) => spline(f(k0), f(k1), f(k2), f(k3), u)
  root.y = v((k) => k.y ?? 0)
  root.pitch = v((k) => k.pitch ?? 0)
  for (const j of joints) {
    const out: JointAngles = [0, 0, 0]
    for (let c = 0; c < 3; c++) out[c] = v((k) => k.angles[j]?.[c] ?? 0)
    angles[j] = out
  }
}

const _a = new Quaternion()
const _b = new Quaternion()

/** Blends two poses body by body, `w` = 0 giving `a` and 1 giving `b` (slerp, the short way round), into `out`. */
export function blendPoses(a: Pose, b: Pose, w: number, out: Pose): Pose {
  for (let i = 0; i < out.length; i += 4) _a.fromArray(a, i).slerp(_b.fromArray(b, i), w).toArray(out, i)
  return out
}

const _f = new Vector3()

/**
 * How a ragdoll lies, from its pose (`readPose`: world rotations): `back` when the pelvis's forward axis points up,
 * `front` when it points down.
 */
export function lyingSide(pose: Pose): 'back' | 'front' {
  return _f.set(0, 0, 1).applyQuaternion(_a.fromArray(pose, 0)).y >= 0 ? 'back' : 'front'
}

/**
 * The heading (rotation about +Y, radians) that lines a get-up clip up with a body lying with its head toward
 * `(dx, dz)` from its hips: the clip's own first frame lies at `pitchDeg`, its head toward −Z when on its back
 * (pitch −90°) and +Z when on its front.
 */
export function getUpHeading(dx: number, dz: number, pitchDeg: number): number {
  const h = Math.atan2(dx, dz) - Math.atan2(0, Math.sin((pitchDeg * Math.PI) / 180))
  return Math.atan2(Math.sin(h), Math.cos(h))
}

// ---- Built-in clips -------------------------------------------------------------------------------------------------
// Procedural, so the package ships no assets: each gait is a few analytic curves (cosines and bumps per joint),
// sampled into keyframes. Left leg at phase φ, right leg at φ + ½; arms swing against the legs.

const TAU = Math.PI * 2
/** A bump of height 1 at phase c, width w, wrapping around the cycle. */
const bump = (p: number, c: number, w: number) => {
  const d = p - c - Math.round(p - c)
  return Math.exp(-0.5 * (d / w) ** 2)
}
const r1 = (x: number) => Math.round(x * 10) / 10
const r3 = (x: number) => Math.round(x * 1000) / 1000

interface GaitCurves {
  duration: number
  speed: number
  hip: (p: number) => number
  knee: (p: number) => number
  ankle: (p: number) => number
  shoulder: (p: number) => number
  abduct: number
  elbow: (p: number) => number
  lumbar: number
  twist: number
  y: (p: number) => number
  pitch: number
}

/** A looping gait sampled at `n` keys per cycle; the left side at phase p, the right at p + ½. */
function gait(g: GaitCurves, n = 12): Clip {
  const keys: ClipKey[] = []
  for (let i = 0; i < n; i++) {
    const p = i / n
    const q = p + 0.5
    keys.push({
      t: r3(p * g.duration),
      angles: {
        lumbar: [g.lumbar, 0, r1(-g.twist * Math.cos(TAU * p))],
        thoracic: [0, 0, r1(2 * g.twist * Math.cos(TAU * p))],
        leftHip: [r1(g.hip(p)), 0, 0],
        rightHip: [r1(g.hip(q)), 0, 0],
        leftKnee: [r1(g.knee(p)), 0, 0],
        rightKnee: [r1(g.knee(q)), 0, 0],
        leftAnkle: [r1(g.ankle(p)), 0, 0],
        rightAnkle: [r1(g.ankle(q)), 0, 0],
        leftShoulder: [r1(g.shoulder(p)), g.abduct, 0],
        rightShoulder: [r1(g.shoulder(q)), g.abduct, 0],
        leftElbow: [r1(g.elbow(p)), 0, 0],
        rightElbow: [r1(g.elbow(q)), 0, 0]
      },
      y: r3(g.y(p)),
      pitch: g.pitch
    })
  }
  return { duration: g.duration, loop: true, speed: g.speed, keys }
}

const STAND: ClipKey['angles'] = {
  leftHip: [-3, 0, 0],
  rightHip: [-3, 0, 0],
  leftKnee: [4, 0, 0],
  rightKnee: [4, 0, 0],
  leftShoulder: [2, 5, 0],
  rightShoulder: [2, 5, 0],
  leftElbow: [-10, 0, 0],
  rightElbow: [-10, 0, 0]
}
const both = (a: JointAngles, l: string, r: string) => ({ [l]: a, [r]: a })
const CROUCH: ClipKey['angles'] = {
  lumbar: [25, 0, 0],
  thoracic: [10, 0, 0],
  ...both([-105, 0, 0], 'leftHip', 'rightHip'),
  ...both([120, 0, 0], 'leftKnee', 'rightKnee'),
  ...both([-18, 0, 0], 'leftAnkle', 'rightAnkle'),
  ...both([-55, 12, 0], 'leftShoulder', 'rightShoulder'),
  ...both([-30, 0, 0], 'leftElbow', 'rightElbow')
}

/**
 * The built-in clips, made procedurally (no assets): `idle` (breathing), `walk` (1.4 m/s), `run` (4.5 m/s), `turn`
 * (stepping in place), `flinch` (a recoil from a hit), `protect` (a curl with the arms over the head: what a powered
 * ragdoll reaches for on the ground) and `getUpBack` / `getUpFront` (from lying face up or down to standing).
 */
export const CLIPS = {
  idle: gait(
    {
      duration: 4,
      speed: 0,
      hip: () => -3,
      knee: () => 4,
      ankle: () => 0,
      shoulder: (p) => 2 + 1.5 * Math.sin(TAU * p),
      abduct: 5,
      elbow: () => -10,
      lumbar: 1,
      twist: 0,
      y: (p) => -0.01 + 0.004 * Math.sin(TAU * p),
      pitch: 0
    },
    8
  ),
  walk: gait({
    duration: 1.05,
    speed: 1.4,
    hip: (p) => -(7.5 + 17.5 * Math.cos(TAU * p)),
    knee: (p) => 5 + 12 * bump(p, 0.1, 0.08) + 55 * bump(p, 0.72, 0.11),
    ankle: (p) => -8 * bump(p, 0.35, 0.1) + 18 * bump(p, 0.62, 0.07),
    shoulder: (p) => 16 * Math.cos(TAU * p),
    abduct: 6,
    elbow: (p) => -(15 + 12 * (0.5 - 0.5 * Math.cos(TAU * p))),
    lumbar: 3,
    twist: 3,
    y: (p) => -0.01 - 0.03 * (0.5 + 0.5 * Math.cos(2 * TAU * p)),
    pitch: 2
  }),
  run: gait({
    duration: 0.68,
    speed: 4.5,
    hip: (p) => -(17.5 + 32.5 * Math.cos(TAU * p)),
    knee: (p) => 15 + 25 * bump(p, 0.1, 0.07) + 95 * bump(p, 0.62, 0.12),
    ankle: (p) => -12 * bump(p, 0.25, 0.08) + 25 * bump(p, 0.42, 0.07),
    shoulder: (p) => 38 * Math.cos(TAU * p),
    abduct: 10,
    elbow: (p) => -(80 + 15 * (0.5 - 0.5 * Math.cos(TAU * p))),
    lumbar: 6,
    twist: 6,
    y: (p) => -0.07 + 0.05 * (0.5 - 0.5 * Math.cos(2 * TAU * (p - 0.15))),
    pitch: 8
  }),
  turn: gait(
    {
      duration: 1,
      speed: 0,
      hip: (p) => -3 - 25 * bump(p, 0.25, 0.1),
      knee: (p) => 4 + 45 * bump(p, 0.25, 0.1),
      ankle: (p) => 10 * bump(p, 0.25, 0.1),
      shoulder: () => 2,
      abduct: 8,
      elbow: () => -15,
      lumbar: 2,
      twist: 2,
      y: (p) => -0.02 - 0.01 * Math.cos(2 * TAU * p),
      pitch: 0
    },
    8
  ),
  flinch: {
    duration: 0.6,
    loop: false,
    speed: 0,
    keys: [
      { t: 0, angles: STAND },
      {
        t: 0.12,
        angles: {
          lumbar: [-12, 0, 0],
          thoracic: [-10, 0, 0],
          lowerNeck: [-20, 0, 0],
          ...both([-15, 0, 0], 'leftHip', 'rightHip'),
          ...both([22, 0, 0], 'leftKnee', 'rightKnee'),
          ...both([-45, 25, 0], 'leftShoulder', 'rightShoulder'),
          ...both([-105, 0, 0], 'leftElbow', 'rightElbow')
        },
        y: -0.06,
        pitch: -6
      },
      {
        t: 0.3,
        angles: {
          lumbar: [5, 0, 0],
          ...both([-10, 0, 0], 'leftHip', 'rightHip'),
          ...both([15, 0, 0], 'leftKnee', 'rightKnee'),
          ...both([-25, 15, 0], 'leftShoulder', 'rightShoulder'),
          ...both([-60, 0, 0], 'leftElbow', 'rightElbow')
        },
        y: -0.04,
        pitch: 3
      },
      { t: 0.6, angles: STAND }
    ]
  },
  protect: {
    duration: 1,
    loop: true,
    speed: 0,
    keys: [
      {
        t: 0,
        angles: {
          lumbar: [30, 0, 0],
          thoracic: [25, 0, 0],
          lowerNeck: [25, 0, 0],
          ...both([-95, 0, 0], 'leftHip', 'rightHip'),
          ...both([120, 0, 0], 'leftKnee', 'rightKnee'),
          ...both([-70, 20, 0], 'leftShoulder', 'rightShoulder'),
          ...both([-130, 0, 0], 'leftElbow', 'rightElbow')
        }
      }
    ]
  },
  getUpBack: {
    duration: 1.8,
    loop: false,
    speed: 0,
    keys: [
      { t: 0, angles: {}, y: -0.83, pitch: -90 },
      {
        t: 0.45,
        angles: {
          lumbar: [20, 0, 0],
          ...both([-50, 0, 0], 'leftHip', 'rightHip'),
          ...both([60, 0, 0], 'leftKnee', 'rightKnee'),
          ...both([40, 15, 0], 'leftShoulder', 'rightShoulder'),
          ...both([-20, 0, 0], 'leftElbow', 'rightElbow')
        },
        y: -0.81,
        pitch: -60
      },
      {
        t: 0.9,
        angles: {
          lumbar: [30, 0, 0],
          thoracic: [20, 0, 0],
          ...both([-100, 0, 0], 'leftHip', 'rightHip'),
          ...both([130, 0, 0], 'leftKnee', 'rightKnee'),
          ...both([-15, 0, 0], 'leftAnkle', 'rightAnkle'),
          ...both([-30, 10, 0], 'leftShoulder', 'rightShoulder'),
          ...both([-40, 0, 0], 'leftElbow', 'rightElbow')
        },
        y: -0.75,
        pitch: -10
      },
      { t: 1.35, angles: CROUCH, y: -0.52, pitch: 25 },
      { t: 1.8, angles: STAND, y: -0.01, pitch: 0 }
    ]
  },
  getUpFront: {
    duration: 1.8,
    loop: false,
    speed: 0,
    keys: [
      { t: 0, angles: {}, y: -0.83, pitch: 90 },
      {
        t: 0.45,
        angles: {
          ...both([-40, 0, 0], 'leftHip', 'rightHip'),
          ...both([80, 0, 0], 'leftKnee', 'rightKnee'),
          ...both([-80, 10, 0], 'leftShoulder', 'rightShoulder'),
          ...both([-10, 0, 0], 'leftElbow', 'rightElbow')
        },
        y: -0.5,
        pitch: 60
      },
      {
        t: 0.9,
        angles: {
          lumbar: [10, 0, 0],
          ...both([-40, 0, 0], 'leftHip', 'rightHip'),
          ...both([90, 0, 0], 'leftKnee', 'rightKnee'),
          ...both([20, 0, 0], 'leftAnkle', 'rightAnkle'),
          ...both([-20, 10, 0], 'leftShoulder', 'rightShoulder'),
          ...both([-30, 0, 0], 'leftElbow', 'rightElbow')
        },
        y: -0.48,
        pitch: 30
      },
      { t: 1.35, angles: CROUCH, y: -0.52, pitch: 25 },
      { t: 1.8, angles: STAND, y: -0.01, pitch: 0 }
    ]
  }
} satisfies Record<string, Clip>
