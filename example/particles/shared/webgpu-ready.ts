import * as THREE from 'three/webgpu'
import type { TerrainInput } from 'threejs-biomes'
import type { GrassInput } from 'threejs-grass'
import type { VegetationSpecies } from 'threejs-trees'
import { detectWebGPU, resolveDepthBufferMode } from '../../shared/demo-world-config'

/**
 * Checks whether a WebGPU adapter is available on startup (never blocking when headless Chrome disables
 * Vulkan surface composition, where forced WebGPU canvases read back transparent).
 */
export async function resolveWebGPU(params: URLSearchParams): Promise<boolean> {
  return detectWebGPU(params)
}

export interface CreateParticlesRendererOptions {
  depthBuffer?: 'reversed' | 'logarithmic' | { hasWater: boolean; hasBloom: boolean; hasParticles?: boolean }
  toneMapping?: THREE.ToneMapping
  exposure?: number
  shadowType?: THREE.ShadowMapType
  shadowMap?: boolean
}

/** Creates and initializes a `WebGPURenderer` after confirming WebGPU adapter availability. */
export async function createParticlesRenderer(
  params: URLSearchParams,
  options: CreateParticlesRendererOptions = {}
): Promise<{ renderer: THREE.WebGPURenderer; hasWebGPU: boolean }> {
  const hasWebGPU = await resolveWebGPU(params)
  const depthCfg =
    options.depthBuffer === 'logarithmic'
      ? { logarithmicDepthBuffer: hasWebGPU }
      : options.depthBuffer === 'reversed' || options.depthBuffer === undefined
        ? { reversedDepthBuffer: hasWebGPU }
        : resolveDepthBufferMode({ webgpu: hasWebGPU, ...options.depthBuffer })
  const renderer = new THREE.WebGPURenderer({
    antialias: true,
    alpha: false,
    ...depthCfg,
    forceWebGL: params.has('webgl') || !hasWebGPU
  })
  const pixelBudgetDpr = Math.max(1, Math.min(1.5, Math.sqrt(2_200_000 / Math.max(1, innerWidth * innerHeight))))
  renderer.setPixelRatio(Math.min(devicePixelRatio, pixelBudgetDpr))
  renderer.setSize(innerWidth, innerHeight)
  renderer.toneMapping = options.toneMapping ?? THREE.AgXToneMapping
  if (options.exposure !== undefined) renderer.toneMappingExposure = options.exposure
  if (options.shadowMap !== false) {
    renderer.shadowMap.enabled = true
    if (options.shadowType !== undefined) renderer.shadowMap.type = options.shadowType
  }
  document.body.appendChild(renderer.domElement)
  await renderer.init()
  return { renderer, hasWebGPU }
}

/** Plains / Utah high-desert scrub and scattered dry-site conifers for outdoor non-snow, non-lava particle stages. */
export const PARTICLES_STEPPE_SPECIES: VegetationSpecies[] = [
  {
    name: 'sagebrush',
    density: 0.65,
    group: 'shrub',
    spacing: 2.3,
    maxSlope: 0.82,
    cluster: { scale: 36, threshold: 0.3, strength: 0.68 }
  },
  {
    name: 'rabbitbrush',
    density: 0.48,
    group: 'shrub',
    spacing: 2.5,
    maxSlope: 0.82,
    cluster: { scale: 34, threshold: 0.34, strength: 0.68 }
  },
  {
    name: 'creosote',
    density: 0.24,
    group: 'shrub',
    spacing: 3.2,
    maxSlope: 0.8,
    cluster: { scale: 42, threshold: 0.38, strength: 0.66 }
  },
  {
    name: 'bunchgrass',
    density: 0.82,
    group: 'understory',
    spacing: 1.6,
    maxSlope: 0.86,
    cluster: { scale: 22, threshold: 0.28, strength: 0.7 }
  },
  {
    name: 'juniper',
    density: 0.26,
    group: 'aridWoodland',
    spacing: 7.5,
    maxSlope: 0.76,
    cluster: { scale: 64, threshold: 0.38, strength: 0.74 }
  },
  {
    name: 'pinyon',
    density: 0.2,
    group: 'aridWoodland',
    spacing: 8.5,
    maxSlope: 0.76,
    cluster: { scale: 68, threshold: 0.4, strength: 0.74 }
  }
]

export const PARTICLES_AMBIENT_GRASS: Partial<GrassInput> = {
  preset: 'utahSteppe',
  detail: 'ambient',
  maxBladeHeight: 0.22,
  maxDistance: 58,
  cameraClearance: 2.0
}

/** Worker-backed terrain config warmed asynchronously so particle stages match terrain on first render without frame spikes. */
export const PARTICLES_TERRAIN_SYNC = {
  buildBudget: 4,
  castShadow: false
} as TerrainInput

/** Minimum horizontal XZ distance from point `(x, z)` to segment `(ax, az)-(bx, bz)` for camera corridor clearance. */
export function pointToSegmentDistXZ(x: number, z: number, ax: number, az: number, bx: number, bz: number): number {
  const vx = bx - ax
  const vz = bz - az
  const len2 = vx * vx + vz * vz
  if (len2 <= 1e-8) return Math.hypot(x - ax, z - az)
  const t = Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / len2))
  return Math.hypot(x - (ax + vx * t), z - (az + vz * t))
}
