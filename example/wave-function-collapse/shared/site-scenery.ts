import * as THREE from 'three/webgpu'
import type { TerrainInput } from 'threejs-biomes'
import type { GrassInput } from 'threejs-grass'
import type { VegetationSpecies } from 'threejs-trees'

/** Shared courtyard stage elevation so built plaza pads stay safely above the underlying `WorldTerrain` pad. */
export const WFC_STAGE_Y = 1.2

/** Height offset keeping the flattened `WorldTerrain` pad cleanly below the architectural plaza slab. */
export const WFC_PAD_OFFSET = -0.18

/** Curated Plains / Utah high-desert scrub, bunchgrass, and scattered juniper/pinyon for architectural surrounds. */
export const WFC_STEPPE_SPECIES: VegetationSpecies[] = [
  {
    name: 'sagebrush',
    density: 0.68,
    group: 'shrub',
    spacing: 2.2,
    maxSlope: 0.82,
    cluster: { scale: 36, threshold: 0.3, strength: 0.68 }
  },
  {
    name: 'rabbitbrush',
    density: 0.5,
    group: 'shrub',
    spacing: 2.4,
    maxSlope: 0.82,
    cluster: { scale: 34, threshold: 0.34, strength: 0.68 }
  },
  {
    name: 'creosote',
    density: 0.28,
    group: 'shrub',
    spacing: 3.0,
    maxSlope: 0.8,
    cluster: { scale: 42, threshold: 0.38, strength: 0.66 }
  },
  {
    name: 'bunchgrass',
    density: 0.85,
    group: 'understory',
    spacing: 1.5,
    maxSlope: 0.86,
    cluster: { scale: 22, threshold: 0.28, strength: 0.7 }
  },
  {
    name: 'juniper',
    density: 0.28,
    group: 'aridWoodland',
    spacing: 7.0,
    maxSlope: 0.76,
    cluster: { scale: 64, threshold: 0.38, strength: 0.74 }
  },
  {
    name: 'pinyon',
    density: 0.22,
    group: 'aridWoodland',
    spacing: 8.0,
    maxSlope: 0.76,
    cluster: { scale: 68, threshold: 0.4, strength: 0.74 }
  }
]

export const WFC_TREES_CONFIG = {
  species: WFC_STEPPE_SPECIES,
  variants: 2,
  impostors: false,
  maxDistance: 130,
  buildBudget: 4
}

export const WFC_AMBIENT_GRASS: Partial<GrassInput> = {
  preset: 'utahSteppe',
  detail: 'ambient',
  maxBladeHeight: 0.22,
  maxDistance: 65,
  cameraClearance: 2.0
}

/** Worker-backed terrain config paired with warmup before dismiss keeps courtyard pads refined on frame 1. */
export const WFC_TERRAIN_CONFIG = {
  buildBudget: 4,
  castShadow: false
} as TerrainInput

/**
 * Trims per-frame cost of the shared world around a WFC building (common 102). The globe ocean's default FFT waves cost
 * ~17-23% of the main thread (CPU synthesis plus per-frame texture uploads) on every WFC page, while the nearest sea
 * is ~1.1 km out at the horizon, where FFT and Gerstner waves look the same.
 * ponytail: page-level switch; gate the FFT on ocean visibility in threejs-water if other demos need the same win.
 */
export function trimWfcWorld(
  env: { readonly ocean: { set(input: { waveModel: 'gerstner' }): unknown } | null } | null
) {
  env?.ocean?.set({ waveModel: 'gerstner' })
}

/**
 * Builds dressed stone perimeter curbs and four corner planted stone beds anchoring an architectural courtyard.
 */
export function buildCourtyardPerimeterProps(stageY: number, halfSpan = 18, planterOffset = 16.2): THREE.Group {
  const group = new THREE.Group()
  const curbMat = new THREE.MeshStandardNodeMaterial({ color: '#8f8b83', roughness: 0.84, metalness: 0.04 })
  const soilMat = new THREE.MeshStandardNodeMaterial({ color: '#382c22', roughness: 0.95 })
  const foliageMat = new THREE.MeshStandardNodeMaterial({ color: '#4c5f38', roughness: 0.86 })
  const curbLen = halfSpan * 2 + 0.4
  const curbGeoX = new THREE.BoxGeometry(curbLen, 0.24, 0.42)
  const curbGeoZ = new THREE.BoxGeometry(0.42, 0.24, curbLen)
  const planterGeo = new THREE.BoxGeometry(2.1, 0.56, 2.1)
  const soilGeo = new THREE.BoxGeometry(1.72, 0.08, 1.72)
  const bushGeo = new THREE.IcosahedronGeometry(0.76, 2)

  for (const side of [-1, 1]) {
    const cx = new THREE.Mesh(curbGeoX, curbMat)
    cx.position.set(0, stageY + 0.08, side * halfSpan)
    cx.castShadow = cx.receiveShadow = true
    const cz = new THREE.Mesh(curbGeoZ, curbMat)
    cz.position.set(side * halfSpan, stageY + 0.08, 0)
    cz.castShadow = cz.receiveShadow = true
    group.add(cx, cz)
  }

  for (const [px, pz] of [
    [-planterOffset, -planterOffset],
    [planterOffset, -planterOffset],
    [-planterOffset, planterOffset],
    [planterOffset, planterOffset]
  ]) {
    const box = new THREE.Mesh(planterGeo, curbMat)
    box.position.set(px, stageY + 0.28, pz)
    box.castShadow = box.receiveShadow = true
    const soil = new THREE.Mesh(soilGeo, soilMat)
    soil.position.set(px, stageY + 0.54, pz)
    soil.receiveShadow = true
    const foliage = new THREE.Mesh(bushGeo, foliageMat)
    foliage.position.set(px, stageY + 0.92, pz)
    foliage.scale.set(1.05, 0.86, 1.05)
    foliage.castShadow = foliage.receiveShadow = true
    group.add(box, soil, foliage)
  }
  return group
}
