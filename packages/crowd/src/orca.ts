// ORCA (optimal reciprocal collision avoidance, van den Berg et al. 2011) on the ground plane: each agent picks the
// velocity closest to the one it wants that keeps it clear of every neighbour for `timeHorizon` seconds, assuming the
// neighbour does half the avoiding (a static obstacle does none). The constraints are half-planes in velocity space,
// solved by the incremental 2D linear programs of the paper's reference implementation (RVO2), written fresh here.

/** An agent as ORCA sees it, on X and Z. */
export interface OrcaAgent {
  x: number
  z: number
  /** Current velocity, m/s. */
  vx: number
  vz: number
  /** Velocity it wants (toward its goal), m/s. */
  px: number
  pz: number
  radius: number
  maxSpeed: number
}

/** Something that doesn't move or avoid: a tree trunk, a prop, a fallen ragdoll. */
export interface OrcaObstacle {
  x: number
  z: number
  radius: number
}

interface Line {
  px: number
  pz: number
  dx: number
  dz: number
}

const EPS = 1e-5
const lines: Line[] = []
const projected: Line[] = []
const r = { x: 0, z: 0 }
const line = (pool: Line[], i: number): Line => (pool[i] ??= { px: 0, pz: 0, dx: 0, dz: 0 })
const det = (ax: number, az: number, bx: number, bz: number) => ax * bz - az * bx

/**
 * The new velocity of `self` into `out`: as close to its preferred velocity as the neighbours and obstacles allow
 * within `timeHorizon` seconds, never faster than its `maxSpeed`. `dt` is the step it moves by (it resolves overlaps
 * within one step). Deterministic: the same inputs in the same order give the same velocity.
 */
export function orcaVelocity(
  self: OrcaAgent,
  neighbors: readonly OrcaAgent[],
  obstacles: readonly OrcaObstacle[],
  timeHorizon: number,
  dt: number,
  out: { x: number; z: number }
): void {
  let n = 0
  const inv = 1 / timeHorizon
  const add = (ox: number, oz: number, ovx: number, ovz: number, radius: number, share: number) => {
    const rx = ox - self.x
    const rz = oz - self.z
    const vx = self.vx - ovx
    const vz = self.vz - ovz
    const dist2 = rx * rx + rz * rz
    const R = self.radius + radius
    const R2 = R * R
    const l = line(lines, n++)
    let ux: number
    let uz: number
    if (dist2 > R2) {
      // No collision yet: the velocity obstacle is a cone truncated by a circle at the time horizon.
      const wx = vx - inv * rx
      const wz = vz - inv * rz
      const w2 = wx * wx + wz * wz
      const dot = wx * rx + wz * rz
      if (dot < 0 && dot * dot > R2 * w2) {
        // Closest to the cut-off circle.
        const w = Math.sqrt(w2)
        const nx = wx / w
        const nz = wz / w
        l.dx = nz
        l.dz = -nx
        ux = (R * inv - w) * nx
        uz = (R * inv - w) * nz
      } else {
        // Closest to one of the cone's legs.
        const leg = Math.sqrt(dist2 - R2)
        if (det(rx, rz, wx, wz) > 0) {
          l.dx = (rx * leg - rz * R) / dist2
          l.dz = (rx * R + rz * leg) / dist2
        } else {
          l.dx = -(rx * leg + rz * R) / dist2
          l.dz = -(-rx * R + rz * leg) / dist2
        }
        const d = vx * l.dx + vz * l.dz
        ux = d * l.dx - vx
        uz = d * l.dz - vz
      }
    } else {
      // Already overlapping: get apart within this step.
      const s = 1 / dt
      const wx = vx - s * rx
      const wz = vz - s * rz
      const w = Math.hypot(wx, wz) || EPS
      const nx = wx / w
      const nz = wz / w
      l.dx = nz
      l.dz = -nx
      ux = (R * s - w) * nx
      uz = (R * s - w) * nz
    }
    l.px = self.vx + share * ux
    l.pz = self.vz + share * uz
  }
  for (const o of obstacles) add(o.x, o.z, 0, 0, o.radius, 1)
  for (const o of neighbors) add(o.x, o.z, o.vx, o.vz, o.radius, 0.5)
  const fail = program2(lines, n, self.maxSpeed, self.px, self.pz, false, r)
  if (fail < n) program3(n, fail, self.maxSpeed, r)
  out.x = r.x
  out.z = r.z
}

/** The best velocity on line `i` within speed `radius` that satisfies lines 0..i−1; false if there is none. */
function program1(ls: Line[], i: number, radius: number, ox: number, oz: number, direction: boolean, res: typeof r) {
  const li = ls[i]
  const dot = li.px * li.dx + li.pz * li.dz
  const disc = dot * dot + radius * radius - (li.px * li.px + li.pz * li.pz)
  if (disc < 0) return false
  const sq = Math.sqrt(disc)
  let left = -dot - sq
  let right = -dot + sq
  for (let k = 0; k < i; k++) {
    const lk = ls[k]
    const den = det(li.dx, li.dz, lk.dx, lk.dz)
    const num = det(lk.dx, lk.dz, li.px - lk.px, li.pz - lk.pz)
    if (Math.abs(den) <= EPS) {
      if (num < 0) return false
      continue
    }
    const t = num / den
    if (den >= 0) right = Math.min(right, t)
    else left = Math.max(left, t)
    if (left > right) return false
  }
  let t: number
  if (direction) t = ox * li.dx + oz * li.dz > 0 ? right : left
  else t = Math.min(right, Math.max(left, li.dx * (ox - li.px) + li.dz * (oz - li.pz)))
  res.x = li.px + t * li.dx
  res.z = li.pz + t * li.dz
  return true
}

/** The velocity closest to `o` (or furthest along it, with `direction`) within all `n` lines; the first line it fails, or `n`. */
function program2(ls: Line[], n: number, radius: number, ox: number, oz: number, direction: boolean, res: typeof r) {
  const len = Math.hypot(ox, oz)
  if (direction) {
    res.x = ox * radius
    res.z = oz * radius
  } else if (len > radius) {
    res.x = (ox / len) * radius
    res.z = (oz / len) * radius
  } else {
    res.x = ox
    res.z = oz
  }
  for (let i = 0; i < n; i++) {
    const l = ls[i]
    if (det(l.dx, l.dz, l.px - res.x, l.pz - res.z) > 0) {
      const x = res.x
      const z = res.z
      if (!program1(ls, i, radius, ox, oz, direction, res)) {
        res.x = x
        res.z = z
        return i
      }
    }
  }
  return n
}

/** No velocity satisfies every line (a dense crowd): the one that violates them least, from line `begin` on. */
function program3(n: number, begin: number, radius: number, res: typeof r) {
  let distance = 0
  for (let i = begin; i < n; i++) {
    const li = lines[i]
    if (det(li.dx, li.dz, li.px - res.x, li.pz - res.z) <= distance) continue
    let m = 0
    for (let k = 0; k < i; k++) {
      const lk = lines[k]
      const p = line(projected, m)
      const d = det(li.dx, li.dz, lk.dx, lk.dz)
      if (Math.abs(d) <= EPS) {
        if (li.dx * lk.dx + li.dz * lk.dz > 0) continue
        p.px = 0.5 * (li.px + lk.px)
        p.pz = 0.5 * (li.pz + lk.pz)
      } else {
        const t = det(lk.dx, lk.dz, li.px - lk.px, li.pz - lk.pz) / d
        p.px = li.px + t * li.dx
        p.pz = li.pz + t * li.dz
      }
      const dx = lk.dx - li.dx
      const dz = lk.dz - li.dz
      const len = Math.hypot(dx, dz) || 1
      p.dx = dx / len
      p.dz = dz / len
      m++
    }
    const x = res.x
    const z = res.z
    if (program2(projected, m, radius, -li.dz, li.dx, true, res) < m) {
      res.x = x
      res.z = z
    }
    distance = det(li.dx, li.dz, li.px - res.x, li.pz - res.z)
  }
}
