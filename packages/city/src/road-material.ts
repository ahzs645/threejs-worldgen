import {
  abs,
  attribute,
  float,
  fract,
  fwidth,
  mix,
  mx_noise_float,
  positionWorld,
  select,
  smoothstep,
  uv
} from 'three/tsl'
import { CENTRE_LINES, RoadSurface, type CentreLine, type RoadSurfaceInput } from 'threejs-props'
import type { CityUniforms } from './facade-material.ts'
import type { RoadType } from './graph.ts'
import type { RoadLookOptions } from './options.ts'
import { eq, type N } from './shader-utils.ts'

/** Markings of one road class. */
export interface RoadMarkings {
  /** Lanes per direction. */
  lanes: number
  /** Centre line style. */
  centreLine: CentreLine
  /** Dashed lines between lanes. */
  laneLines: boolean
  /** Solid lines along both edges. */
  edgeLines: boolean
}

/** Markings per road class: arterials a double centre line and lanes each way, collectors a single dashed line, local streets bare edges. */
export const ROAD_MARKINGS: Record<RoadType, RoadMarkings> = {
  primary: { lanes: 2, centreLine: 'double', laneLines: true, edgeLines: true },
  secondary: { lanes: 1, centreLine: 'dashed', laneLines: false, edgeLines: true },
  minor: { lanes: 1, centreLine: 'none', laneLines: false, edgeLines: false }
}

/** The city's {@link RoadLookOptions} as a threejs-props {@link RoadSurface} look. Marking styles come per road class. */
export function roadSurfaceLook(look: RoadLookOptions): RoadSurfaceInput {
  return {
    wear: look.wear,
    markings: look.markings,
    colors: {
      asphalt: look.colors.asphalt,
      cobblestone: look.colors.cobblestone,
      gravel: look.colors.gravel,
      dirt: look.colors.dirt,
      sidewalk: look.sidewalk,
      curb: look.kerb,
      concrete: look.concrete,
      marking: look.marking,
      centreLine: look.centerLine
    }
  }
}

const CLASSES: readonly RoadType[] = ['primary', 'secondary', 'minor']

/** A node that picks `pick` for the road class in `type` (the `road.y` vertex attribute). */
function perClass(type: N, pick: (m: RoadMarkings) => number): N {
  return CLASSES.reduce((node: N, k, i) => node.add(eq(type, i).mul(pick(ROAD_MARKINGS[k]))), float(0))
}

/**
 * Road material: threejs-props' {@link RoadSurface} on the city's road mesh, so city streets and props
 * road ribbons share one look and one weather model. Geometry attributes: `uv` (metres across from the
 * centreline, metres along) and `road` = (half carriageway width, class, surface, part) — see
 * `ROAD_VERTEX`. The class drives the markings ({@link ROAD_MARKINGS}) through the material's per-edge
 * inputs, so arterials, collectors and local streets are painted differently in one draw call. Weather
 * comes live from `uniforms.roadWeather`; change the look with {@link roadSurfaceLook} and
 * `RoadSurface.set`.
 */
export function createRoadMaterial(u: CityUniforms, look: RoadLookOptions): RoadSurface {
  const r = attribute('road', 'vec4') as N
  const w = u.roadWeather as N
  const part = r.w
  const hw = r.x
  const surf = r.z
  const surface = new RoadSurface(roadSurfaceLook(look), {
    part: select(part.greaterThan(3.5), float(4), part),
    halfWidth: hw,
    surfaceIndex: surf,
    lanes: perClass(r.y, (m) => m.lanes),
    centreLine: perClass(r.y, (m) => CENTRE_LINES.indexOf(m.centreLine)),
    laneLines: perClass(r.y, (m) => (m.laneLines ? 1 : 0)),
    edgeLines: perClass(r.y, (m) => (m.edgeLines ? 1 : 0)),
    states: { wetness: w.x, snow: w.y, burn: w.z, damage: w.w }
  })

  // Zebra crosswalks (part = 5) and right-hand approach stop bars (part = 6 for lat < 0, part = 7 for lat > 0).
  const coords = uv() as N
  const lat = coords.x
  const alat = abs(lat)
  const aa = fwidth(lat).add(1e-4)
  const bandLat = (x: N, half: N) => float(1).sub(smoothstep(half.sub(aa), half.add(aa), abs(x)))

  const cellLat = abs(fract(lat.div(0.9).add(0.5)).sub(0.5)).mul(0.9)
  const cwMargin = float(1).sub(smoothstep(hw.sub(0.4).sub(aa), hw.sub(0.25).add(aa), alat))
  const stripe = bandLat(cellLat, float(0.22)).mul(cwMargin)

  const barHalf = hw.sub(0.52).max(0.2).mul(0.5)
  const barCenter = hw.sub(0.16).mul(0.5)
  const barA = bandLat(lat.add(barCenter), barHalf)
  const barB = bandLat(lat.sub(barCenter), barHalf)

  const su = surface.uniforms as Record<string, N>
  const p = positionWorld as N
  const worn = float(1).sub(su.wear.mul(0.5).mul((mx_noise_float(p.mul(1.3)) as N).mul(0.5).add(0.5)))
  const weatherFade = float(1)
    .sub(smoothstep(0.15, 0.75, w.y).mul(0.85))
    .mul(float(1).sub(smoothstep(0.2, 0.85, w.z).mul(0.9)))
  const paintMask = eq(surf, 0)
    .mul(su.markings)
    .mul(worn)
    .mul(weatherFade)
    .mul(eq(part, 5).mul(stripe).add(eq(part, 6).mul(barA)).add(eq(part, 7).mul(barB)))

  const wetPaint = su.marking.mul(float(1).sub(w.x.mul(0.45)))
  surface.material.colorNode = mix(surface.material.colorNode as N, wetPaint, paintMask)
  surface.material.roughnessNode = mix(
    surface.material.roughnessNode as N,
    mix(float(0.6), float(0.12), w.x),
    paintMask
  )
  return surface
}
