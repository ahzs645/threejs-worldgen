import { pivotBlend } from 'threejs-biomes'

// Google Earth style orbiting for three's OrbitControls on a planet. Close to the ground the controls orbit the point
// you look at, so the camera can't swing through the land. As the camera climbs, the orbit pivot slides along the view
// ray to the point on that ray nearest the planet centre, so dragging spins the globe about its centre instead of
// swinging the camera around a spot on the surface. The target only ever moves along the view ray, so the view
// itself never jumps; only the point the controls orbit and dolly towards changes.

type V3 = { x: number; y: number; z: number }

/**
 * Where an OrbitControls target should sit for a camera at `camera` looking at `target`, above a planet of `radius`
 * centred at `center`. Writes the result into `target` and returns it. Below `0.2 × radius` of altitude it leaves
 * `target` alone (the demos keep their own ground pivot there). It blends to the ray's closest approach to the centre
 * by `1.5 × radius`, using the same curve as `SurfaceControls`.
 */
export function globePivot<T extends V3>(
  target: T,
  camera: V3,
  center: readonly [number, number, number],
  radius: number
): T {
  if (radius <= 0) return target
  const cx = camera.x - center[0],
    cy = camera.y - center[1],
    cz = camera.z - center[2]
  const t = pivotBlend(Math.hypot(cx, cy, cz) - radius, radius)
  if (t <= 0) return target
  let fx = target.x - camera.x,
    fy = target.y - camera.y,
    fz = target.z - camera.z
  const len = Math.hypot(fx, fy, fz)
  if (len < 1e-9) return target
  fx /= len
  fy /= len
  fz /= len
  // Along the ray: distance to the closest approach to the centre, and to the sea-level sphere where the ray hits it.
  const along = -(cx * fx + cy * fy + cz * fz)
  const miss2 = cx * cx + cy * cy + cz * cz - along * along
  const ground = miss2 < radius * radius ? along - Math.sqrt(radius * radius - miss2) : along
  const depth = Math.max(1e-3, ground + (along - ground) * t)
  target.x = camera.x + fx * depth
  target.y = camera.y + fy * depth
  target.z = camera.z + fz * depth
  return target
}
