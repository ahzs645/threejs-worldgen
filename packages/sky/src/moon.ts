/**
 * The moon disc drawn in the sky: a real sphere intersected per pixel, lit by the sun from the actual
 * sun direction (so phases and the terminator come from geometry), with Lommel–Seeliger reflectance,
 * procedural maria and craters fixed to the moon's body frame (so the same face keeps pointing at the
 * planet), and earthshine on the dark side.
 */
import {
  cross,
  dot,
  exp,
  float,
  fwidth,
  length,
  max,
  mix,
  mx_fractal_noise_float,
  mx_worley_noise_float,
  normalize,
  smoothstep,
  sqrt,
  transpose,
  vec3
} from 'three/tsl'
import type { SkyUniforms } from './atmosphere.ts'
import { smoothstep as smooth } from './util.ts'

/** Calibration multiplier keeping sunlit lunar peak luminance below daylight white clip. */
export const LUNAR_RADIANCE_SCALE = 0.38

/**
 * Pure radial profile of a rimmed, flat-floored lunar crater at normalised radius `distRatio = d / r0`
 * (0 at centre, 1 at rim crest). Mirrors the TSL crater relief in {@link moonRadiance}.
 */
export function lunarCraterProfile(distRatio: number, depth: number, rimHeight: number): number {
  const bowl = -smooth(0.95, 0.36, distRatio) * depth
  const rim = smooth(0.7, 1.0, distRatio) * smooth(1.36, 1.0, distRatio) * rimHeight
  return bowl + rim
}

/**
 * Pure Lommel–Seeliger lunar reflectance factor at incidence cosine `cosI` and emission cosine `cosE`,
 * softly clamped at grazing limbs. Mirrors {@link moonRadiance}.
 */
export function lunarLommelSeeliger(cosI: number, cosE: number): number {
  const i = Math.max(0, cosI)
  const e = Math.max(1e-4, cosE)
  return Math.min(1.35, (i / (i + e * 0.85 + 0.08)) * 1.85)
}

function craterProfileNode(d: any, r0: number, depth: number, rimH: number) {
  const u = d.div(r0)
  const bowl = smoothstep(0.95, 0.36, u).mul(depth).negate()
  const rim = smoothstep(0.7, 1.0, u)
    .mul(smoothstep(1.36, 1.0, u))
    .mul(rimH)
  return bowl.add(rim)
}

function craterHeightNode(nb: any, maria: any) {
  const d1 = mx_worley_noise_float(nb.mul(5.2).add(vec3(1.7, 4.3, 2.9)))
  const d2 = mx_worley_noise_float(nb.mul(13.0).add(vec3(7.1, 2.2, 5.4)))
  const d3 = mx_worley_noise_float(nb.mul(31.0).add(vec3(3.9, 8.5, 1.1)))
  const h1 = craterProfileNode(d1, 0.28, 0.024, 0.012).mul(mix(float(1), float(0.3), maria))
  const h2 = craterProfileNode(d2, 0.26, 0.014, 0.007).mul(mix(float(1), float(0.55), maria))
  const h3 = craterProfileNode(d3, 0.25, 0.007, 0.0035)
  return h1.add(h2).add(h3)
}

function moonEjectaRays(n: any) {
  const ejScale = 4.1
  const shift = vec3(9.4, 2.1, 6.3)
  const ejP = n.mul(ejScale).add(shift)
  const ejD = mx_worley_noise_float(ejP)
  const ejId = mx_worley_noise_float(ejP, 1, 1)
  const eps = 0.01
  const gx = mx_worley_noise_float(
    normalize(n.add(vec3(eps, 0, 0)))
      .mul(ejScale)
      .add(shift)
  ).sub(ejD)
  const gy = mx_worley_noise_float(
    normalize(n.add(vec3(0, eps, 0)))
      .mul(ejScale)
      .add(shift)
  ).sub(ejD)
  const gz = mx_worley_noise_float(
    normalize(n.add(vec3(0, 0, eps)))
      .mul(ejScale)
      .add(shift)
  ).sub(ejD)
  const g3 = vec3(gx, gy, gz)
  const gTan = g3.sub(n.mul(dot(g3, n)))
  const rDir = gTan.div(max(length(gTan), 1e-4))
  const thetaVec = cross(n, rDir)
  const streaks = smoothstep(0.05, 0.55, mx_fractal_noise_float(thetaVec.mul(7.5).add(n.mul(2.5)), 3, 2.1, 0.5))
  const halo = smoothstep(0.14, 0.04, ejD)
  const rays = exp(ejD.mul(-5.5)).mul(streaks)
  const active = smoothstep(0.72, 0.88, ejId)
  return halo.mul(0.5).add(rays).mul(active).mul(0.065)
}

/** Procedural lunar albedo (≈0.07 maria … 0.18 bright highlands, up to ~0.24 crater rays) at a unit body-frame normal. */
export function moonAlbedo(n: any): any {
  const maria = smoothstep(0.05, 0.28, mx_fractal_noise_float(n.mul(1.6).add(vec3(3.1, 7.7, 1.3)), 4, 2, 0.5))
  const d1 = mx_worley_noise_float(n.mul(5.2).add(vec3(1.7, 4.3, 2.9)))
  const d2 = mx_worley_noise_float(n.mul(13.0).add(vec3(7.1, 2.2, 5.4)))
  const rims = smoothstep(0.2, 0.28, d1)
    .mul(smoothstep(0.38, 0.28, d1))
    .mul(0.032)
    .add(
      smoothstep(0.18, 0.26, d2)
        .mul(smoothstep(0.35, 0.26, d2))
        .mul(0.022)
    )
  const bowls = smoothstep(0.24, 0.08, d1)
    .mul(-0.018)
    .add(smoothstep(0.22, 0.07, d2).mul(-0.01))
  const grain = mx_fractal_noise_float(n.mul(24), 3, 2, 0.5).mul(0.028)
  const rays = moonEjectaRays(n)
  return mix(float(0.155), float(0.07), maria).add(rims).add(bowls).add(rays).add(grain).clamp(0.04, 0.26)
}

/**
 * Coverage (0..1, anti-aliased) of the moon disc along view direction `d`. Uses derivatives, so call
 * it outside any per-pixel branch.
 */
export function moonCoverage(u: SkyUniforms, d: any) {
  const m = u.moonDirection
  const D = float(1).div(max(u.moonAngularRadius, 1e-6)) // distance to the centre in moon radii
  const sinT = length(cross(d, m)) // precise for tiny angles, unlike acos(dot)
  const h2 = float(1).sub(D.mul(D).mul(sinT).mul(sinT))
  const edge = max(fwidth(h2), 1e-5)
  const coverage = smoothstep(edge.negate(), edge, h2)
    .mul(dot(d, m).greaterThan(0).select(1, 0))
    .mul(u.moonAngularRadius.greaterThan(0).select(1, 0))
  return { coverage, h2, D }
}

/** Radiance of the moon surface along `d` (assumes `d` is inside the disc; no derivatives). */
export function moonRadiance(u: SkyUniforms, d: any, h2: any, D: any): any {
  const m = u.moonDirection
  const t = D.mul(dot(d, m)).sub(sqrt(max(h2, 0)))
  const n = normalize(d.mul(t).sub(m.mul(D))) // outward surface normal, render space
  const nb = normalize(u.moonMatrix.mul(n)) // body frame: features stay put
  const maria = smoothstep(0.05, 0.28, mx_fractal_noise_float(nb.mul(1.6).add(vec3(3.1, 7.7, 1.3)), 4, 2, 0.5))
  const eps = 0.005
  const h0 = craterHeightNode(nb, maria)
  const hx = craterHeightNode(normalize(nb.add(vec3(eps, 0, 0))), maria)
  const hy = craterHeightNode(normalize(nb.add(vec3(0, eps, 0))), maria)
  const hz = craterHeightNode(normalize(nb.add(vec3(0, 0, eps))), maria)
  const grad3 = vec3(hx.sub(h0), hy.sub(h0), hz.sub(h0)).div(eps)
  // Project onto the 3D tangent plane at `nb`, then rotate back into render space via `transpose(moonMatrix)`.
  const gradBody = grad3.sub(nb.mul(dot(grad3, nb)))
  const gradRender = transpose(u.moonMatrix).mul(gradBody)
  const bumpStrength = 0.55
  const nbPerturbed = normalize(nb.sub(gradBody.mul(bumpStrength)))
  const nLit = normalize(n.sub(gradRender.mul(bumpStrength)))
  const albedo = moonAlbedo(nbPerturbed).mul(u.moonAlbedoScale)
  const cosI = max(dot(nLit, u.sunDirection), 0)
  const cosE = max(dot(n, d.negate()), 1e-4)
  const lommel = cosI
    .div(cosI.add(cosE.mul(0.85)).add(0.08))
    .mul(1.85)
    .min(1.35)
  const sunlit = albedo
    .mul(lommel)
    .mul(u.sunIntensity)
    .mul(u.moonBrightness)
    .mul(LUNAR_RADIANCE_SCALE / Math.PI)
  const shine = albedo.mul(u.earthshine).mul(float(1).sub(u.moonIllumination)).mul(cosE.mul(0.5).add(0.5))
  return vec3(1.0, 0.98, 0.94).mul(sunlit.add(shine))
}
