import type { DirectionalLight, Object3D } from 'three/webgpu'
import { neutralGrassMap, type GrassUniforms } from './material.ts'
import { presets, type GrassStyle, type PresetName } from './presets.ts'
import type { GrassMap } from './grass-map.ts'

/** Quality/coverage preset tier (`'ambient'` is lightweight universal ground cover). */
export type GrassDetail = 'full' | 'balanced' | 'ambient'

/** Per-sample `[0..1]` local density multiplier in tangent-plane XZ coordinates. */
export type GrassDensityFn = (x: number, z: number) => number

/** Per-sample linear RGB tint multiplier `[r, g, b]` in tangent-plane XZ coordinates. */
export type GrassColorFn = (x: number, z: number) => [number, number, number]

/** Tangent frame matching `threejs-biomes` `LocalFrame`: x = east, y = up, z = south (`-north`). */
export interface GrassFrame {
  /** Planet-centred position of the frame origin (metres). */
  origin: readonly number[]
  /** Unit east vector (+X). */
  east: readonly number[]
  /** Unit north vector (-Z). */
  north: readonly number[]
  /** Unit up vector (+Y). */
  up: readonly number[]
}

/** Floating render origin as `[x, y, z]` array or `{ x, y, z }` vector. */
export type GrassOrigin = readonly number[] | { readonly x: number; readonly y: number; readonly z: number }

/**
 * One of the four levels of detail. Density is interpolated linearly between consecutive LODs, so
 * blades thin out smoothly with distance instead of popping at tile borders.
 */
export interface GrassLOD {
  /** Distance from the camera (metres, 3D) at which this LOD is fully reached. */
  distance: number
  /** Fraction (0..1) of the full blade density kept at this distance. */
  density: number
  /** Vertical segments per blade (or billboard). More = smoother bending, more vertices. */
  segments: number
}

/** Procedural wind. Gusts are scrolling noise along `direction` plus a travelling ripple. */
export interface WindOptions {
  /** World-space XZ direction the wind blows towards. Normalised internally. */
  direction: [x: number, z: number]
  /** How far blades bend. 0 = still, ~0.35 = breeze, 1+ = storm. */
  strength: number
  /** Noise frequency in 1/metres. Smaller = broader gusts. */
  scale: number
  /** How fast gusts travel across the field. */
  speed: number
}

/** An object, or a React-style ref to one (`current` is `null` until mounted). */
export type ObjectRef<T extends Object3D = Object3D> =
  | T
  | {
      /** The object, or `null` while it is not mounted. */
      current: T | null
    }

/** Something that pushes grass aside: characters, vehicles, balls… */
export interface Interactor {
  /** The object (or a React ref to it). Its world position is read every frame. */
  object: ObjectRef
  /** Influence radius in metres. Blades inside are bent away from the object. */
  radius: number
}

/** Every setting of a {@link Grass} field. All are optional on input; see {@link GrassInput}. */
export interface GrassSettings extends GrassStyle {
  /** Starting look; any {@link GrassStyle} field you pass overrides the preset's value. */
  preset: PresetName
  /** Detailed geometric blades, or lightweight view-facing billboard tufts. */
  type: 'blades' | 'billboards'
  /** Edge length of a streaming tile in metres. Tiles are re-centred around the camera. */
  tileSize: number
  /** Radius (metres) around the camera that has grass. Blades fade out over the last 15%. */
  maxDistance: number
  /** Exactly four levels of detail, ordered near → far. */
  lods: GrassLOD[]
  /** Procedural wind; see {@link WindOptions}. */
  wind: WindOptions
  /** Steepest terrain gradient (rise / run) that still grows grass. `Infinity` disables the check. */
  maxSlope: number
  /** Coverage/height control texture; see {@link GrassMap}. `null` = grass everywhere. */
  grassMap: GrassMap | null
  /** Up to 16 objects that push grass aside. */
  interactors: Interactor[]
  /** Global multiplier on how strongly interactors bend grass. */
  interactionStrength: number
  /** Whether grass within `shadowDistance` casts shadows (needs a shadow-casting light). */
  castShadow: boolean
  /** Radius (metres) around the camera in which grass casts shadows. Shadows are costly: keep it small. */
  shadowDistance: number
  /** Whether grass receives shadows. */
  receiveShadow: boolean
  /** Light used for back-lit translucency. `null` = first DirectionalLight found in the scene. */
  sun: DirectionalLight | null
  /** Tints grass by LOD (red, yellow, green, blue) to help tune `lods`. */
  debugLods: boolean
  /** Milliseconds per frame spent (re)building tiles, nearest first. Spreads work to avoid frame spikes. */
  buildBudget: number
  /** Detail tier: `'full'` (default), `'balanced'`, or `'ambient'` (lightweight low ground cover). Picks the default
   *  `lods` curve and range; blade density itself comes only from camera distance through `lods`. */
  detail: GrassDetail
  /** Radius around the camera inside which blades smoothly shrink/fade (metres; `0` disables). */
  cameraClearance: number
  /** Hard ceiling on blade height in metres (`Infinity` disables clamping). */
  maxBladeHeight: number
  /**
   * Minimum terrain height in metres, compared with what `terrain` returns (`-Infinity` disables). On a curved world
   * that is local y, which falls below sea level a little way from the frame origin: gate by altitude in `terrain`.
   */
  minAltitude: number
  /** Maximum terrain height in metres, as `minAltitude` (`Infinity` disables). */
  maxAltitude: number
  /** Optional `[0..1]` local density multiplier function resolved from function-valued `density`. */
  densityFn: GrassDensityFn | null
  /** Optional linear RGB tint multiplier sampled per blade in local XZ coordinates. */
  sampleColor: GrassColorFn | null
  /** Floating render origin subtracted from `frame.origin` (world position at render `(0, 0, 0)`). */
  origin: [number, number, number]
  /** Optional spherical/local tangent frame placing the field on a globe or tilted terrain. */
  frame: GrassFrame | null
}

/** Partial settings accepted by {@link Grass.create}, {@link Grass.set} and the `<Grass>` component. */
export type GrassInput = Partial<
  Omit<GrassSettings, 'wind' | 'density' | 'densityFn' | 'sampleColor' | 'origin' | 'frame'>
> & {
  /** Wind settings to change; unspecified fields keep their current value. */
  wind?: Partial<WindOptions>
  /** Blades per square metre, or a `(x, z) => [0..1]` local density multiplier function. */
  density?: number | GrassDensityFn
  /** Optional linear RGB tint multiplier sampled per blade in local XZ coordinates. */
  sampleColor?: GrassColorFn | null
  /** Floating render origin `[x, y, z]` or Vector3-like object. */
  origin?: GrassOrigin
  /** Optional spherical/local tangent frame (`LocalFrame` compatible). */
  frame?: GrassFrame | null
}

const DEFAULTS: Omit<GrassSettings, keyof GrassStyle | 'wind'> = {
  preset: 'kentuckyBluegrass',
  type: 'blades',
  tileSize: 25,
  maxDistance: 200,
  lods: [
    { distance: 10, density: 1, segments: 5 },
    { distance: 28, density: 0.28, segments: 3 },
    { distance: 65, density: 0.08, segments: 2 },
    { distance: 130, density: 0.02, segments: 1 }
  ],
  maxSlope: 1.2,
  grassMap: null,
  interactors: [],
  interactionStrength: 1,
  castShadow: true,
  shadowDistance: 20,
  receiveShadow: true,
  sun: null,
  debugLods: false,
  buildBudget: 3,
  detail: 'full',
  cameraClearance: 0,
  maxBladeHeight: Infinity,
  minAltitude: -Infinity,
  maxAltitude: Infinity,
  densityFn: null,
  sampleColor: null,
  origin: [0, 0, 0],
  frame: null
}
// `balanced` and `ambient` carry their lighter blade budget inside the distance curve (×0.68 and ×0.4 of the
// shapes they were tuned from), so density comes only from camera distance (common 105).
const BALANCED_LODS: GrassLOD[] = [
  { distance: 8, density: 0.68, segments: 4 },
  { distance: 22, density: 0.204, segments: 3 },
  { distance: 52, density: 0.0612, segments: 2 },
  { distance: 105, density: 0.0136, segments: 1 }
]
// Ambient grass is ground cover: thin it gently so soil never shows between blades past a few metres
// (grass #03). Single-segment far blades keep it cheaper than `balanced` in vertices.
const AMBIENT_LODS: GrassLOD[] = [
  { distance: 6, density: 0.4, segments: 3 },
  { distance: 20, density: 0.168, segments: 2 },
  { distance: 50, density: 0.064, segments: 1 },
  { distance: 110, density: 0.02, segments: 1 }
]
const DEFAULT_WIND: WindOptions = { direction: [1, 0.35], strength: 0.45, scale: 0.045, speed: 0.8 }

/** Billboard clumps hold ~9 strands, so they need far fewer instances for the same look. */
export const BILLBOARD_DENSITY_RATIO = 1 / 5

/** Normalises an array or Vector3-like origin into a fresh `[x, y, z]` tuple. */
export function normalizeOrigin(origin?: GrassOrigin): [number, number, number] {
  if (!origin) return [0, 0, 0]
  if ('x' in origin) return [origin.x, origin.y, origin.z]
  return [origin[0] ?? 0, origin[1] ?? 0, origin[2] ?? 0]
}

/** Merges defaults ← preset ← input into complete settings and validates them. */
export function resolveSettings(input: GrassInput): GrassSettings {
  const preset = presets[input.preset ?? DEFAULTS.preset]
  const detail: GrassDetail = input.detail ?? DEFAULTS.detail
  const isAmbient = detail === 'ambient'
  const isBalanced = detail === 'balanced'
  const { density: densityInput, origin: originInput, wind: windInput, ...rest } = input
  const density = typeof densityInput === 'number' ? densityInput : preset.density
  const densityFn = typeof densityInput === 'function' ? densityInput : null
  const s: GrassSettings = {
    ...DEFAULTS,
    ...preset,
    ...rest,
    detail,
    density,
    densityFn,
    sampleColor: input.sampleColor ?? null,
    origin: normalizeOrigin(originInput),
    frame: input.frame ?? null,
    lods: input.lods ?? (isAmbient ? AMBIENT_LODS : isBalanced ? BALANCED_LODS : DEFAULTS.lods),
    maxDistance: input.maxDistance ?? (isAmbient ? 110 : isBalanced ? 160 : DEFAULTS.maxDistance),
    maxBladeHeight: input.maxBladeHeight ?? (isAmbient ? 0.28 : DEFAULTS.maxBladeHeight),
    cameraClearance: input.cameraClearance ?? (isAmbient ? 1.8 : DEFAULTS.cameraClearance),
    castShadow: input.castShadow ?? (isAmbient ? false : DEFAULTS.castShadow),
    wind: { ...DEFAULT_WIND, ...windInput }
  }
  if (s.lods.length !== 4) throw new Error('Grass: `lods` must contain exactly 4 levels.')
  return s
}

/** Pushes every uniform-backed (visual) setting to the shader. */
export function writeSettings(u: GrassUniforms, s: GrassSettings): void {
  u.baseColor.value.set(s.baseColor)
  u.tipColor.value.set(s.tipColor)
  u.colorVariation.value = s.colorVariation
  u.bladeHeight.value = s.bladeHeight
  u.bladeWidth.value = s.bladeWidth
  u.maxBladeHeight.value = Number.isFinite(s.maxBladeHeight) ? Math.max(0, s.maxBladeHeight) : 1e6
  u.cameraClearance.value = Math.max(0, s.cameraClearance)
  u.curvature.value = s.curvature
  u.stiffness.value = Math.max(0.05, s.stiffness)
  u.windDirection.value.set(...s.wind.direction).normalize()
  u.windStrength.value = s.wind.strength
  u.windScale.value = s.wind.scale
  u.windSpeed.value = s.wind.speed
  u.lodDistances.value.set(...(s.lods.map((l) => l.distance) as [number, number, number, number]))
  u.lodDensities.value.set(...(s.lods.map((l) => l.density) as [number, number, number, number]))
  u.maxDistance.value = s.maxDistance
  u.interactionStrength.value = s.interactionStrength
  u.patchiness.value = s.patchiness
  u.translucency.value = s.translucency
  u.roughness.value = s.roughness ?? 0.5
  u.debugLods.value = s.debugLods ? 1 : 0
  if (s.grassMap) {
    u.map.value = s.grassMap.texture
    u.mapBounds.value.set(s.grassMap.minX, s.grassMap.minZ, s.grassMap.size, s.grassMap.size)
  } else {
    u.map.value = neutralGrassMap // drop the previous map's texture, not just its bounds
    u.mapBounds.value.set(-1e6, -1e6, 2e6, 2e6)
  }
}

const fnIds = new WeakMap<object, number>()
let nextFnId = 1
function fnId(fn: object | null | undefined): number {
  if (!fn) return 0
  let id = fnIds.get(fn)
  if (!id) fnIds.set(fn, (id = nextFnId++))
  return id
}

function numKey(n: number): number | string {
  return n === Infinity ? 'inf' : n === -Infinity ? '-inf' : n
}

/** Key identifying a tangent frame; used to rebuild tiles only when the frame itself changes. */
export function frameKey(frame: GrassFrame | null): string {
  return frame ? JSON.stringify([frame.origin, frame.east, frame.north, frame.up]) : ''
}

/** Settings that change tile contents and therefore require a rebuild. */
export function layoutKey(s: GrassSettings): string {
  return JSON.stringify([
    s.type,
    s.tileSize,
    s.density,
    s.detail,
    s.heightVariation,
    s.widthVariation,
    s.clumping,
    s.clumpSize,
    s.maxSlope,
    Number.isFinite(s.maxBladeHeight) ? [numKey(s.maxBladeHeight), s.bladeHeight] : 'inf',
    numKey(s.minAltitude),
    numKey(s.maxAltitude),
    fnId(s.densityFn),
    fnId(s.sampleColor),
    s.lods
  ])
}

/** Settings that require a new material instance. Only the draw type is baked into the material;
 *  everything else is uniform-driven. */
export function materialKey(s: GrassSettings): string {
  return s.type
}
