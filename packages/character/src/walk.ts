import { Quaternion, Vector3 } from 'three/webgpu'
import type { HeightFn } from 'threejs-heightfield'
import { BONE_INDEX, createHumanoid, createPose, poseFromAngles } from 'threejs-ragdoll'
import { CLIPS, blendPoses, sampleClip, type JointAngles, type Pose } from './pose.ts'

const up = new Vector3(0, 1, 0)
const smooth = (x: number) => {
  const u = Math.max(0, Math.min(1, x))
  return u * u * (3 - 2 * u)
}

// Cache the gait once across a crowd. The leg solver replaces the sampled legs after blending.
const anatomy = createHumanoid()
let walk: Pose[] | undefined
function gait() {
  if (!walk) {
    const angles: Record<string, JointAngles> = {}
    const root = { y: 0, pitch: 0 }
    walk = Array.from({ length: 32 }, (_, i) => {
      sampleClip(CLIPS.walk, i / 32, angles, root)
      return poseFromAngles(anatomy, angles)
    })
    sampleClip(CLIPS.idle, 0, angles, root)
    walk.push(poseFromAngles(anatomy, angles))
  }
  return walk
}

// Body rotations in RagdollPose are absolute, so the level sole always has zero pitch.
function pitch(pose: Pose, bone: number, angle: number) {
  const i = bone * 4
  pose[i] = Math.sin(angle / 2)
  pose[i + 1] = pose[i + 2] = 0
  pose[i + 3] = Math.cos(angle / 2)
}

// Two-link sagittal IK. Neutral hip, knee and ankle anchors are at 0.92, 0.50 and 0.09 m.
function leg(pose: Pose, thigh: number, forward: number, down: number, scale: number) {
  const a = 0.42 * scale,
    b = 0.41 * scale
  const d = Math.hypot(forward, down)
  const knee = Math.acos(Math.max(Math.cos((140 * Math.PI) / 180), Math.min(1, (d * d - a * a - b * b) / (2 * a * b))))
  const hip = Math.atan2(-forward, down) - Math.atan2(b * Math.sin(knee), a + b * Math.cos(knee))
  pitch(pose, thigh, hip)
  pitch(pose, thigh + 1, hip + knee)
  pitch(pose, thigh + 2, 0)
}

/**
 * A distance-driven walk for the standard humanoid. Blends idle and walk, then fits both legs to
 * footholds sampled from the actual ground. Use one instance per walker. Does not advance physics.
 */
export class WalkCycle {
  readonly height: number
  /** Hips centre in world space. */
  readonly hips = new Vector3()
  /** Facing in world space. */
  readonly rotation = new Quaternion()
  /** Model-space body rotations, ready for Ragdoll.place. */
  readonly pose = createPose(anatomy)

  constructor(height = 1.75) {
    if (!(height > 0 && Number.isFinite(height))) throw new RangeError('height must be positive and finite')
    this.height = height
  }

  /**
   * Sample at world (x,z), facing heading radians about Y (0 faces +Z). Distance is signed metres
   * along the path, with zero centred on a left-foot plant. On stairs use the tread depth as stepLength.
   * Weight blends from standing (0) to full stride (1). The result is reused on the next call.
   */
  sample(
    x: number,
    z: number,
    heading: number,
    distance: number,
    stepLength: number,
    terrain: HeightFn,
    weight = 1
  ): this {
    if (!(stepLength > 0 && Number.isFinite(stepLength))) throw new RangeError('stepLength must be positive and finite')
    const k = this.height / 1.75
    const w = Math.max(0, Math.min(1, weight))
    const phase = distance / stepLength + 0.5
    const step = Math.floor(phase)
    const u = phase - step
    const left = step % 2 === 0
    const samples = gait()
    const frame = (u + (left ? 0 : 1)) * 16
    const index = Math.floor(frame) % 32
    blendPoses(samples[index], samples[(index + 1) % 32], frame % 1, this.pose)
    blendPoses(samples[32], this.pose, w, this.pose)

    const sx = Math.sin(heading),
      sz = Math.cos(heading)
    const side = (left ? 1 : -1) * 0.09 * k
    const stride = stepLength * w
    const plant = (0.5 - u) * stride
    const ground = (along: number, across: number) =>
      terrain(x + along * sx + across * sz, z + along * sz - across * sx)
    const stance = ground(plant, side)
    const from = ground(plant - stride, -side)
    const to = ground(plant + stride, -side)
    if (![stance, from, to].every(Number.isFinite))
      throw new RangeError('WalkCycle requires ground under each foothold')

    // Lift before moving past each riser, then lower only after the entire sole clears the lip.
    const swing = plant + stride * (2 * smooth((u - 0.2) / 0.6) - 1)
    const peak = Math.max(from, to) + 0.085 * k * w
    // The first and last risers have just one rise across the swing instead of two.
    // Clear that rise before the toe moves over it, even when the far landing is level.
    const lift = stance > from && to <= stance ? 0.31 : 0.46
    const lower = stance > to && from <= stance ? 0.31 : 0.46
    const airborne = from + (peak - from) * smooth(u / lift) + (to - peak) * smooth((u - 1 + lower) / lower)
    // The capsule centre is 55 mm ahead of its ankle. Centre each sole on the tread.
    const a = plant - 0.055 * k
    const b = swing - 0.055 * k
    const reach = (forward: number) => Math.sqrt(Math.max(0, (0.829 * k) ** 2 - forward ** 2))
    const rest = 0.92 + w * (0.013 * Math.sin(Math.PI * u) - 0.038)
    const y = Math.min(
      (stance + from + (to - from) * smooth(u)) / 2 + k * rest,
      stance + 0.12 * k + reach(a),
      airborne + 0.12 * k + reach(b)
    )
    this.hips.set(x, y, z)
    this.rotation.setFromAxisAngle(up, heading)
    leg(this.pose, left ? BONE_INDEX.leftUpperLeg : BONE_INDEX.rightUpperLeg, a, y - stance - 0.12 * k, k)
    leg(this.pose, left ? BONE_INDEX.rightUpperLeg : BONE_INDEX.leftUpperLeg, b, y - airborne - 0.12 * k, k)
    return this
  }
}
