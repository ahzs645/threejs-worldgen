import { Quaternion } from 'three/webgpu'
import { jointRotation, type JointLimits } from './joint.ts'
import type { BodyDesc, JointDesc, RagdollDesc, RagdollPose } from './sim.ts'

/** The humanoid's bodies, named after the canonical (VRM humanoid) bone each one follows; hands ride on the forearms. */
export const HUMANOID_BODIES = [
  'hips',
  'spine',
  'chest',
  'neck',
  'head',
  'leftUpperArm',
  'leftLowerArm',
  'rightUpperArm',
  'rightLowerArm',
  'leftUpperLeg',
  'leftLowerLeg',
  'leftFoot',
  'rightUpperLeg',
  'rightLowerLeg',
  'rightFoot'
] as const

/** A humanoid body name. */
export type HumanoidBody = (typeof HUMANOID_BODIES)[number]

/** The humanoid's joints, parents first. */
export const HUMANOID_JOINTS = [
  'lumbar',
  'thoracic',
  'lowerNeck',
  'upperNeck',
  'leftShoulder',
  'leftElbow',
  'rightShoulder',
  'rightElbow',
  'leftHip',
  'leftKnee',
  'leftAnkle',
  'rightHip',
  'rightKnee',
  'rightAnkle'
] as const

/** A humanoid joint name. */
export type HumanoidJoint = (typeof HUMANOID_JOINTS)[number]

type V3 = [number, number, number]
const S = Math.SQRT1_2
const UP: JointDesc['frame'] = [0, 0, 0, 1] // twist axis +Y: spine and neck
const DOWN: JointDesc['frame'] = [1, 0, 0, 0] // twist axis −Y: arms and legs; flexion forward is negative about X
const FORWARD: JointDesc['frame'] = [S, 0, 0, S] // twist axis +Z: feet; plantarflexion is positive about X

// Bodies of a 1.75 m adult standing at anatomical neutral (arms at the sides, palms in, feet forward), facing +Z with
// its left side towards +X. Mass shares (%) from Winter, Biomechanics and Motor Control of Human Movement (after
// Dempster); the hands are merged into the forearms. inertiaScale steadies the light ends of the chains.
const BODIES: [name: HumanoidBody, a: V3, b: V3, radius: number, massPercent: number, inertiaScale: number][] = [
  ['hips', [-0.07, 0.95, 0], [0.07, 0.95, 0], 0.1, 14.2, 1],
  ['spine', [0, 1.07, 0], [0, 1.17, 0], 0.1, 13.9, 1],
  ['chest', [-0.08, 1.32, 0], [0.08, 1.32, 0], 0.13, 21.6, 1],
  ['neck', [0, 1.49, 0], [0, 1.55, 0], 0.05, 1.2, 2],
  ['head', [0, 1.65, 0.01], [0, 1.65, 0.01], 0.1, 6.9, 2],
  ['leftUpperArm', [0.2, 1.38, 0], [0.215, 1.16, 0], 0.045, 2.8, 1],
  ['leftLowerArm', [0.22, 1.1, 0], [0.235, 0.84, 0], 0.04, 2.2, 1.5],
  ['rightUpperArm', [-0.2, 1.38, 0], [-0.215, 1.16, 0], 0.045, 2.8, 1],
  ['rightLowerArm', [-0.22, 1.1, 0], [-0.235, 0.84, 0], 0.04, 2.2, 1.5],
  ['leftUpperLeg', [0.09, 0.86, 0], [0.09, 0.55, 0], 0.07, 10, 1],
  ['leftLowerLeg', [0.09, 0.45, 0], [0.09, 0.13, 0], 0.05, 4.65, 1],
  ['leftFoot', [0.09, 0.045, -0.04], [0.09, 0.045, 0.15], 0.045, 1.45, 2],
  ['rightUpperLeg', [-0.09, 0.86, 0], [-0.09, 0.55, 0], 0.07, 10, 1],
  ['rightLowerLeg', [-0.09, 0.45, 0], [-0.09, 0.13, 0], 0.05, 4.65, 1],
  ['rightFoot', [-0.09, 0.045, -0.04], [-0.09, 0.045, 0.15], 0.045, 1.45, 2]
]

/** Limits in degrees, right side (left side mirrored): [swing1 lo, hi], [swing2 lo, hi], [twist lo, hi]. */
type Deg = [[number, number], [number, number], [number, number]]
const hinge = (lo: number, hi: number): Deg => [
  [lo, hi],
  [0, 0],
  [0, 0]
]

// Anatomical ranges (AAOS normal values, kept inside full range: a ragdoll at the extreme of human range already looks
// broken), peak isometric torque for a 70 kg adult in N·m, and each joint's share of the global motor strength
// (CHARACTERS.md, Joint constraints). Signs are in the joint frame: on the spine flexion is +X; on the limbs (frame
// DOWN) flexion forward is −X, abduction of the right limb is +Z and its external rotation is +Y.
const JOINTS: [
  HumanoidJoint,
  parent: HumanoidBody,
  child: HumanoidBody,
  anchor: V3,
  frame: JointDesc['frame'],
  Deg,
  torque: number,
  strength: number
][] = [
  [
    'lumbar',
    'hips',
    'spine',
    [0, 1.03, 0],
    UP,
    [
      [-15, 35],
      [-20, 20],
      [-10, 10]
    ],
    250,
    1
  ],
  [
    'thoracic',
    'spine',
    'chest',
    [0, 1.2, 0],
    UP,
    [
      [-15, 30],
      [-20, 20],
      [-25, 25]
    ],
    200,
    1
  ],
  [
    'lowerNeck',
    'chest',
    'neck',
    [0, 1.46, 0],
    UP,
    [
      [-30, 30],
      [-25, 25],
      [-40, 40]
    ],
    50,
    0.6
  ],
  [
    'upperNeck',
    'neck',
    'head',
    [0, 1.57, 0],
    UP,
    [
      [-25, 20],
      [-15, 15],
      [-30, 30]
    ],
    30,
    0.4
  ],
  [
    'leftShoulder',
    'chest',
    'leftUpperArm',
    [0.2, 1.42, 0],
    DOWN,
    [
      [-100, 45],
      [-30, 90],
      [-60, 70]
    ],
    80,
    0.8
  ],
  ['leftElbow', 'leftUpperArm', 'leftLowerArm', [0.215, 1.125, 0], DOWN, hinge(-145, 0), 60, 0.6],
  [
    'rightShoulder',
    'chest',
    'rightUpperArm',
    [-0.2, 1.42, 0],
    DOWN,
    [
      [-100, 45],
      [-30, 90],
      [-60, 70]
    ],
    80,
    0.8
  ],
  ['rightElbow', 'rightUpperArm', 'rightLowerArm', [-0.215, 1.125, 0], DOWN, hinge(-145, 0), 60, 0.6],
  [
    'leftHip',
    'hips',
    'leftUpperLeg',
    [0.09, 0.92, 0],
    DOWN,
    [
      [-110, 20],
      [-25, 45],
      [-35, 45]
    ],
    250,
    1
  ],
  ['leftKnee', 'leftUpperLeg', 'leftLowerLeg', [0.09, 0.5, 0], DOWN, hinge(0, 140), 200, 0.8],
  [
    'leftAnkle',
    'leftLowerLeg',
    'leftFoot',
    [0.09, 0.09, 0],
    FORWARD,
    [
      [-20, 45],
      [-25, 15],
      [-5, 5]
    ],
    120,
    0.5
  ],
  [
    'rightHip',
    'hips',
    'rightUpperLeg',
    [-0.09, 0.92, 0],
    DOWN,
    [
      [-110, 20],
      [-25, 45],
      [-35, 45]
    ],
    250,
    1
  ],
  ['rightKnee', 'rightUpperLeg', 'rightLowerLeg', [-0.09, 0.5, 0], DOWN, hinge(0, 140), 200, 0.8],
  [
    'rightAnkle',
    'rightLowerLeg',
    'rightFoot',
    [-0.09, 0.09, 0],
    FORWARD,
    [
      [-20, 45],
      [-25, 15],
      [-5, 5]
    ],
    120,
    0.5
  ]
]

const RAD = Math.PI / 180

/**
 * The humanoid ragdoll at anatomical neutral, standing at the origin facing +Z: 15 capsules (pelvis, two spine
 * segments, neck, head, upper arms, forearms with hands, thighs, shins, feet) on 14 joints with anatomical
 * swing-twist and hinge limits. Bodies scale with `height`, masses follow Winter's segment table, and motor torques
 * scale with `mass`.
 */
export function createHumanoid({ height = 1.75, mass = 70 }: { height?: number; mass?: number } = {}): RagdollDesc {
  const k = height / 1.75
  const v = (p: V3): V3 => [p[0] * k, p[1] * k, p[2] * k]
  const bodies: BodyDesc[] = BODIES.map(([name, a, b, radius, share, inertiaScale]) => ({
    name,
    a: v(a),
    b: v(b),
    radius: radius * k,
    mass: (mass * share) / 100,
    inertiaScale
  }))
  const index = (name: HumanoidBody) => HUMANOID_BODIES.indexOf(name)
  const joints: JointDesc[] = JOINTS.map(([name, parent, child, anchor, frame, [s1, s2, tw], torque, strength]) => {
    // The table is the right side; the left side mirrors swing2 (abduction) and twist.
    const left = name.startsWith('left')
    const range = ([lo, hi]: [number, number], mirror: boolean): [number, number] =>
      mirror ? [-hi * RAD, -lo * RAD] : [lo * RAD, hi * RAD]
    const limits: JointLimits = { swing1: range(s1, false), swing2: range(s2, left), twist: range(tw, left) }
    return {
      name,
      parent: index(parent),
      child: index(child),
      anchor: v(anchor),
      frame,
      limits,
      maxTorque: (torque * mass) / 70,
      strength,
      mirror: left
    }
  })
  return { bodies, joints }
}

/** The neutral pose of `desc` (identity rotations), to fill or pass to `setTarget`. */
export function createPose(desc: RagdollDesc): RagdollPose {
  const pose = new Float32Array(desc.bodies.length * 4)
  for (let i = 3; i < pose.length; i += 4) pose[i] = 1
  return pose
}

const _d = new Quaternion()
const _j = new Quaternion()
const _r = new Quaternion()

/**
 * A pose from joint angles in degrees, `[swing1, swing2, twist]` per joint name in its joint frame (see
 * {@link JointLimits}); joints left out stay neutral. On the humanoid: `leftKnee: [90, 0, 0]` bends a knee 90°,
 * `leftHip: [-90, 0, 0]` lifts a thigh level, `leftElbow: [-90, 0, 0]` bends an elbow, positive swing2 on a shoulder or
 * hip lifts the limb sideways (abduction) and positive twist turns it outward, on either side ({@link JointDesc.mirror}).
 */
export function poseFromAngles(
  desc: RagdollDesc,
  angles: Partial<Record<string, [swing1: number, swing2: number, twist: number]>>,
  out: RagdollPose = createPose(desc)
): RagdollPose {
  out.set(createPose(desc))
  for (const j of desc.joints) {
    const a = angles[j.name]
    if (!a) {
      // Children of a moved joint still follow their parent.
      _d.fromArray(out, j.parent * 4).toArray(out, j.child * 4)
      continue
    }
    const m = j.mirror ? -RAD : RAD
    jointRotation(a[0] * RAD, a[1] * m, a[2] * m, _r)
    // D(child) = D(parent) · J · q · J⁻¹, with J the joint's neutral frame.
    _j.fromArray(j.frame)
    _d.fromArray(out, j.parent * 4)
      .multiply(_j)
      .multiply(_r)
      .multiply(_j.invert())
      .toArray(out, j.child * 4)
  }
  return out
}
