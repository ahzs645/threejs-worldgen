// The gallery's clearings in the shared world's vegetation (common 127): every placed asset stands in one, and once
// it is framed its inspection sightline is kept free of trees too. createDemoWorld's `exclude` reads them, next to
// the land-use corridors, as an exact-edge mask (the 16 m cover lattice is too coarse for a 5 m footprint).

/** One placed asset's clearing: its footprint and, once it has been framed, the camera it is inspected from. */
export interface Clearing {
  x: number
  z: number
  /** Footprint radius, metres. */
  radius: number
  /** Inspection camera (x, z), set when the asset is framed. */
  eye?: readonly [number, number]
}

/** How far past an asset's footprint shrubs, understory and grass give way (`small`), and trees (`tall`), metres. */
export const CLEARING_PAD = { small: 2, tall: 8.5 }
/** How far past the asset's footprint radius trees keep off its sightline, metres. */
export const SIGHTLINE_PAD = 2

function distToSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const abx = bx - ax
  const abz = bz - az
  const len2 = abx * abx + abz * abz
  const t = len2 > 1e-6 ? Math.max(0, Math.min(1, ((px - ax) * abx + (pz - az) * abz) / len2)) : 0
  return Math.hypot(px - (ax + t * abx), pz - (az + t * abz))
}

/** Whether (x, z) lies in a clearing: for `tall` plants (trees) the wider ring and the sightlines too. */
export function inClearing(clearings: Iterable<Clearing>, x: number, z: number, tall: boolean): boolean {
  for (const c of clearings) {
    if (Math.hypot(x - c.x, z - c.z) < c.radius + (tall ? CLEARING_PAD.tall : CLEARING_PAD.small)) return true
    if (tall && c.eye && distToSegment(x, z, c.x, c.z, c.eye[0], c.eye[1]) < c.radius + SIGHTLINE_PAD) return true
  }
  return false
}

/** A circle holding everything `c` clears, for rebuilding the vegetation there. */
export function clearingBounds(c: Clearing): { x: number; z: number; radius: number } {
  const ring = c.radius + CLEARING_PAD.tall
  if (!c.eye) return { x: c.x, z: c.z, radius: ring }
  const half = Math.hypot(c.eye[0] - c.x, c.eye[1] - c.z) / 2
  return { x: (c.x + c.eye[0]) / 2, z: (c.z + c.eye[1]) / 2, radius: half + ring }
}
