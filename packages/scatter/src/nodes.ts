import { Fn, attribute, bool, fract, screenCoordinate, uniform, varying, vec4 } from 'three/tsl'
import { type Node, Vector3, Vector4 } from 'three/webgpu'

/**
 * TSL: the per-instance `scatterParams` of a scattered object (x = yaw in radians, y = brightness tint, z = random
 * 0..1, w = the instance's width ÷ height, 1 for a uniform scale). On geometry without that attribute (e.g. the same material on a single hand-placed mesh) it is the
 * neutral `vec4(0, 1, 0.5, 0)`, so materials can use it unconditionally.
 */
export function scatterParamsNode(): Node<'vec4'> {
  return Fn((builder: any) =>
    builder.geometry?.hasAttribute('scatterParams') ? attribute('scatterParams', 'vec4') : vec4(0, 1, 0.5, 0)
  )() as any
}

/**
 * TSL: whether a fragment survives the dithered crossfade between two mesh levels of a scatter (`ScatterLOD.fade`).
 * Set it as `maskNode` on every material of both levels. Each instance fades by its own distance from the camera; the
 * near level keeps exactly the pixels the far level drops, so the pair never shows a hole, and shadows fade with it.
 * `true` on geometry without the crossfade's `scatterPosition` attribute (levels that don't fade, hand-placed meshes).
 */
export function scatterFadeMask(): Node<'bool'> {
  // Per drawn pool: the camera in scatter space and the band (fade-in start, width, fade-out start, width).
  const camera = uniform(new Vector3()).onObjectUpdate(({ object }: any) => object?.userData.scatterCamera)
  const band = uniform(new Vector4(-1e9, 1, 1e9, 1)).onObjectUpdate(({ object }: any) => object?.userData.scatterFade)
  return Fn((builder: any) => {
    if (!builder.geometry?.hasAttribute('scatterPosition')) return bool(true)
    const d = varying(attribute('scatterPosition', 'vec4').xyz.distance(camera))
    const fadeIn = d.sub(band.x).div(band.y).saturate()
    const fadeOut = d.sub(band.z).div(band.w).saturate()
    // Interleaved gradient noise: an even spread of thresholds over every few pixels.
    const t = fract(fract(screenCoordinate.x.mul(0.06711056).add(screenCoordinate.y.mul(0.00583715))).mul(52.9829189))
    return t.lessThan(fadeIn).and(t.greaterThanEqual(fadeOut))
  })() as any
}
