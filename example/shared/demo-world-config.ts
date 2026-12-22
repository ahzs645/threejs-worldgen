/** Common environment/scenery packages managed automatically by {@link createDemoWorld} and `<DemoWorld>`. */
export const DEMO_PACKAGES = [
  'biomes',
  'terrain',
  'sky',
  'weathering',
  'water',
  'trees',
  'grass',
  'scatter',
  'props',
  'vehicles',
  /** The settlement network around the camera: roads, tracks, rail and power lines (`threejs-city`). */
  'city'
] as const

/** Package identifier accepted in `omit`. */
export type DemoPackage = (typeof DEMO_PACKAGES)[number]

/** Options for {@link resolveDemoPackages}. */
export interface ResolveDemoPackagesOptions {
  /** Packages omitted because the demo constructs/showcases them directly (or wants them off). */
  omit?: readonly DemoPackage[]
  /** Query string (`location.search`) checked for `?no<pkg>` debug/escape flags. */
  search?: string
  /** True when the caller supplies an external `world` even if `'biomes'` is omitted. */
  hasExternalWorld?: boolean
}

const URL_ESCAPE_FLAGS: Readonly<Record<string, readonly DemoPackage[]>> = {
  nobiomes: ['biomes'],
  noterrain: ['terrain'],
  nosky: ['sky'],
  noweathering: ['weathering'],
  nowater: ['water'],
  notrees: ['trees'],
  nograss: ['grass'],
  noscatter: ['scatter'],
  noprops: ['props'],
  novehicles: ['vehicles'],
  nocity: ['city']
}

/**
 * Resolves which common packages are enabled for a demo after applying `omit`, URL `?no<pkg>` flags,
 * and world-dependency rules.
 */
export function resolveDemoPackages(options: ResolveDemoPackagesOptions = {}): Record<DemoPackage, boolean> {
  const { omit = [], search = '', hasExternalWorld = false } = options
  const enabled = Object.fromEntries(DEMO_PACKAGES.map((pkg) => [pkg, true])) as Record<DemoPackage, boolean>

  for (const pkg of omit) {
    if (pkg in enabled) enabled[pkg] = false
  }

  if (search) {
    const params = new URLSearchParams(search)
    for (const [flag, pkgs] of Object.entries(URL_ESCAPE_FLAGS)) {
      if (params.has(flag)) {
        for (const pkg of pkgs) enabled[pkg] = false
      }
    }
  }

  // Without a biomes World (neither created nor supplied), World-dependent layers cannot spawn.
  if (!enabled.biomes && !hasExternalWorld) {
    enabled.terrain = false
    enabled.water = false
    enabled.trees = false
    enabled.grass = false
    enabled.scatter = false
    enabled.props = false
    enabled.city = false
  }

  // Background vegetation scatters trees through `threejs-scatter`.
  if (!enabled.trees || !enabled.scatter) {
    enabled.trees = false
    enabled.scatter = false
  }

  return enabled
}

/** Options for {@link createExclusionPredicate}. */
export interface ExclusionOptions {
  /** Center `[x, z]` of the demo's protected focus stage (default `[0, 0]`). */
  clearCenter?: readonly [number, number]
  /** Radial clearance (metres) around `clearCenter` kept free of background vegetation/props (default `0`). */
  clearRadius?: number
  /** Custom planar predicate returning `true` wherever background scenery should be kept out (`tall`: trees). */
  exclude?: (x: number, z: number, tall: boolean) => boolean
  /** Initial camera position `[x, y, z]` kept clear of tall trees (`tall`). */
  cameraPos?: readonly [number, number, number]
  /** Radial clearance (metres) around `cameraPos` for tall trees (default `12`). */
  cameraClearance?: number
}

/**
 * Builds a fast planar exclusion predicate `(x, z, tall?) => boolean` so surrounding trees, grass, scatter, and props
 * never encroach on a demo's primary stage, roads, buildings, or camera. `tall` (trees) also keeps them off the camera.
 */
export function createExclusionPredicate(
  options: ExclusionOptions = {}
): (x: number, z: number, tall?: boolean) => boolean {
  const cx = options.clearCenter?.[0] ?? 0
  const cz = options.clearCenter?.[1] ?? 0
  const clearR = Math.max(0, options.clearRadius ?? 0)
  const clearR2 = clearR * clearR
  const customExclude = options.exclude
  const camX = options.cameraPos?.[0]
  const camZ = options.cameraPos?.[2]
  const camClear = Math.max(0, options.cameraClearance ?? 12)
  const camClear2 = camClear * camClear

  return (x: number, z: number, tall = false): boolean => {
    if (clearR2 > 0) {
      const dx = x - cx
      const dz = z - cz
      if (dx * dx + dz * dz < clearR2) return true
    }
    if (tall && camClear2 > 0 && camX !== undefined && camZ !== undefined) {
      const dx = x - camX
      const dz = z - camZ
      if (dx * dx + dz * dz < camClear2) return true
    }
    if (customExclude?.(x, z, tall)) return true
    return false
  }
}

/** Depth buffer strategy supported on WebGPU and WebGL2. */
export type DepthBufferMode = 'auto' | 'reversed' | 'logarithmic' | 'standard'

/**
 * Checks whether a WebGPU adapter is available on startup with brief cold-start retries when `navigator.gpu`
 * exists (over plain HTTP LAN `navigator.gpu` is undefined so it returns `false` immediately).
 */
export async function detectWebGPU(params?: URLSearchParams | string): Promise<boolean> {
  const sp = typeof params === 'string' ? new URLSearchParams(params) : params
  if (sp?.has('webgl')) return false
  if (typeof navigator === 'undefined') return false
  const gpu = (navigator as unknown as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu
  if (gpu === undefined) return false
  for (let attempt = 0; attempt < 3; attempt++) {
    const adapter = await gpu.requestAdapter().catch(() => null)
    if (adapter !== null) return true
    if (attempt < 2) await new Promise<void>((r) => setTimeout(r, 80))
  }
  return false
}

/**
 * Picks `reversedDepthBuffer` / `logarithmicDepthBuffer` flags for `THREE.WebGPURenderer`. `'auto'` is reversed
 * float depth on WebGPU: water, sky and particles copy scene depth in the pass's own format (`sceneDepthTexture`),
 * so a bloom `RenderPipeline` no longer needs logarithmic depth and its per-fragment depth writes (common 90).
 */
export function resolveDepthBufferMode(options: {
  depthBuffer?: DepthBufferMode
  webgpu: boolean
  hasWater: boolean
  hasBloom: boolean
  hasParticles?: boolean
}): { reversedDepthBuffer: boolean; logarithmicDepthBuffer: boolean } {
  const { depthBuffer = 'auto', webgpu } = options
  if (!webgpu) return { reversedDepthBuffer: false, logarithmicDepthBuffer: false }
  if (depthBuffer === 'logarithmic') return { reversedDepthBuffer: false, logarithmicDepthBuffer: true }
  if (depthBuffer === 'reversed') return { reversedDepthBuffer: true, logarithmicDepthBuffer: false }
  if (depthBuffer === 'standard') return { reversedDepthBuffer: false, logarithmicDepthBuffer: false }
  return { reversedDepthBuffer: true, logarithmicDepthBuffer: false }
}
