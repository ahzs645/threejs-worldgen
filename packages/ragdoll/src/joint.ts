import { Quaternion, Vector3 } from 'three/webgpu'

/**
 * Range of motion of one joint, in radians, measured in its joint frame: X is the flexion axis (side to side), Y the
 * twist axis (along the child bone at the neutral pose) and Z the remaining swing axis (front to back). Each range is
 * `[min, max]`; asymmetric ranges are fine (a hip flexes 110° but extends 20°). A hinge is a joint whose `swing2` and
 * `twist` ranges are `[0, 0]`.
 */
export interface JointLimits {
  /** Swing about X (flexion and extension), as a rotation-vector component: `[min, max]` rad. */
  swing1: [number, number]
  /** Swing about Z (abduction and adduction, or lateral bend), as a rotation-vector component: `[min, max]` rad. */
  swing2: [number, number]
  /** Twist about Y (internal and external rotation): `[min, max]` rad. */
  twist: [number, number]
}

const Y = new Vector3(0, 1, 0)
const _inv = new Quaternion()
const _swing = new Quaternion()
const _twist = new Quaternion()
const _v = new Vector3()

/**
 * Splits `q` into a twist about the unit `axis` followed by a swing that moves the axis: `q = swing · twist`
 * (Dobrowolski, *Swing-twist decomposition in Clifford algebra*, 2015). The swing's vector part is perpendicular to
 * `axis`. At a swing of exactly 180° the twist is undefined and comes back as identity.
 *
 * @returns The twist angle in (−π, π] rad.
 */
export function swingTwist(q: Quaternion, axis: Vector3, swing: Quaternion, twist: Quaternion): number {
  const d = q.x * axis.x + q.y * axis.y + q.z * axis.z
  const len = Math.hypot(d, q.w)
  if (len < 1e-9) twist.identity()
  else twist.set((axis.x * d) / len, (axis.y * d) / len, (axis.z * d) / len, q.w / len)
  swing.copy(q).multiply(_inv.copy(twist).invert())
  if (len < 1e-9) return 0
  let angle = 2 * Math.atan2(d / len, q.w / len)
  if (angle > Math.PI) angle -= 2 * Math.PI
  else if (angle <= -Math.PI) angle += 2 * Math.PI
  return angle
}

/** The rotation vector (axis × angle, angle in [0, π]) of `q`. */
export function toRotationVector(q: Quaternion, out: Vector3): Vector3 {
  const sign = q.w < 0 ? -1 : 1 // q and −q are the same rotation: take the short way round
  const s = Math.hypot(q.x, q.y, q.z)
  const k = (s < 1e-12 ? 2 : (2 * Math.atan2(s, q.w * sign)) / s) * sign
  return out.set(q.x * k, q.y * k, q.z * k)
}

/** The rotation of rotation vector `v` (axis × angle). */
export function fromRotationVector(v: Vector3, out: Quaternion): Quaternion {
  const angle = v.length()
  if (angle < 1e-12) return out.set(v.x / 2, v.y / 2, v.z / 2, 1).normalize()
  const s = Math.sin(angle / 2) / angle
  return out.set(v.x * s, v.y * s, v.z * s, Math.cos(angle / 2))
}

/**
 * The joint-frame rotation of a swing with rotation-vector components `swing1` (about X) and `swing2` (about Z),
 * after a `twist` about Y, all in radians: the inverse of what {@link clampSwingTwist} reads.
 */
export function jointRotation(swing1: number, swing2: number, twist: number, out: Quaternion): Quaternion {
  fromRotationVector(_v.set(swing1, 0, swing2), out)
  return out.multiply(_twist.setFromAxisAngle(Y, twist))
}

const clamp = (x: number, [lo, hi]: [number, number]) => (x < lo ? lo : x > hi ? hi : x)
const EPS = 1e-9

/**
 * Clamps a joint-frame rotation to `limits`: the swing to an elliptical cone (radially, toward the cone's centre,
 * which is continuous and cheap but not the closest point on the ellipse), the twist to its range. A zero-width swing
 * range pins that axis, so a hinge keeps only its flexion. Writes the clamped rotation to `out`.
 *
 * @returns Whether `q` was outside the limits.
 */
export function clampSwingTwist(q: Quaternion, limits: JointLimits, out: Quaternion): boolean {
  const twist = swingTwist(q, Y, _swing, _twist)
  const r = toRotationVector(_swing, _v)
  const [l1, h1] = limits.swing1
  const [l2, h2] = limits.swing2
  const c1 = (l1 + h1) / 2
  const c2 = (l2 + h2) / 2
  const a = (h1 - l1) / 2
  const b = (h2 - l2) / 2
  let r1 = r.x
  let r2 = r.z
  if (a < EPS || b < EPS) {
    r1 = a < EPS ? c1 : clamp(r1, limits.swing1)
    r2 = b < EPS ? c2 : clamp(r2, limits.swing2)
  } else {
    const f = ((r1 - c1) / a) ** 2 + ((r2 - c2) / b) ** 2
    if (f > 1) {
      const k = 1 / Math.sqrt(f)
      r1 = c1 + (r1 - c1) * k
      r2 = c2 + (r2 - c2) * k
    }
  }
  const tw = clamp(twist, limits.twist)
  if (r1 === r.x && r2 === r.z && tw === twist && Math.abs(r.y) < EPS) {
    out.copy(q)
    return false
  }
  jointRotation(r1, r2, tw, out)
  return true
}
