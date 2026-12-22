/**
 * Architectural material variants (`KHR_materials_variants` extraction + zero-branch per-instance
 * tint/wear modulation for restrained architectural palettes).
 *
 * All built-in palettes are strictly restrained architectural concrete, limestone, brownstone,
 * slate, and weathered industrial tones — zero cartoon colours and zero material cloning.
 */
import type { Material, Mesh, Object3D } from 'three/webgpu'
import type { SynthesisPlacement, Vec3 } from '../core/base.ts'

/** Per-instance visual modulation applied by a named architectural material variant. */
export interface ArchitecturalVariantModulation {
  /** Multiplicative RGB tint applied on top of each instance's base `aTint`. */
  readonly tint: Vec3
  /** Additive wear offset applied on top of each instance's base `aWear` (clamped to `[0, 1]`). */
  readonly wearOffset: number
}

/** Built-in restrained architectural palettes (shared by `<Building style>` and `<WFCBuilding variant>`). */
export const ARCHITECTURAL_VARIANTS: Readonly<Record<string, ArchitecturalVariantModulation>> = {
  default: { tint: [1.0, 1.0, 1.0], wearOffset: 0 },
  concrete: { tint: [0.98, 0.98, 0.97], wearOffset: 0.04 },
  limestone: { tint: [1.06, 1.03, 0.96], wearOffset: -0.04 },
  brownstone: { tint: [0.84, 0.72, 0.65], wearOffset: 0.06 },
  slate: { tint: [0.84, 0.87, 0.91], wearOffset: 0.03 },
  industrial: { tint: [0.91, 0.91, 0.89], wearOffset: 0.14 }
}

/** Parsed `KHR_materials_variants` metadata discovered on a loaded glTF scene. */
export interface GltfMaterialVariants {
  /** Variant names declared in `extensions.KHR_materials_variants.variants`. */
  readonly names: readonly string[]
  /** Per-variant mapping from mesh name (or `'*'`) to variant material index. */
  readonly mappingsByVariant: ReadonlyMap<string, ReadonlyMap<string, number>>
  /** Extracted materials indexed by glTF material index (if available from parser). */
  readonly materials: readonly Material[]
}

/** Minimal glTF loader result shape inspected for `KHR_materials_variants`. */
export interface GltfResultLike {
  readonly scene: Object3D
  readonly parser?: {
    readonly json?: {
      readonly extensions?: {
        readonly KHR_materials_variants?: {
          readonly variants?: readonly { readonly name?: string }[]
        }
      }
    }
    readonly getDependency?: (type: string, index: number) => Promise<unknown>
  }
}

/**
 * Inspect a loaded glTF result for `KHR_materials_variants` extension metadata.
 * Returns `null` when the asset does not declare any variants.
 */
export async function extractGltfMaterialVariants(gltf: GltfResultLike): Promise<GltfMaterialVariants | null> {
  const ext = gltf.parser?.json?.extensions?.KHR_materials_variants
  const rawVariants = ext?.variants
  if (!Array.isArray(rawVariants) || rawVariants.length === 0) return null

  const names = rawVariants.map((v, i) => (typeof v?.name === 'string' && v.name.length > 0 ? v.name : `variant_${i}`))
  const mappingsByVariant = new Map<string, Map<string, number>>()
  for (const name of names) mappingsByVariant.set(name, new Map())

  const usedMaterialIndices = new Set<number>()
  gltf.scene.traverse((obj) => {
    const mesh = obj as Mesh
    if (!mesh.isMesh) return
    const ud = mesh.userData as {
      readonly gltfExtensions?: {
        readonly KHR_materials_variants?: {
          readonly mappings?: readonly { readonly material?: number; readonly variants?: readonly number[] }[]
        }
      }
    }
    const mappings = ud.gltfExtensions?.KHR_materials_variants?.mappings
    if (!Array.isArray(mappings)) return
    for (const m of mappings) {
      if (typeof m.material !== 'number' || !Array.isArray(m.variants)) continue
      usedMaterialIndices.add(m.material)
      for (const vi of m.variants) {
        const vName = names[vi]
        if (!vName) continue
        mappingsByVariant.get(vName)?.set(mesh.name || '*', m.material)
      }
    }
  })

  const materials: Material[] = []
  if (gltf.parser?.getDependency) {
    for (const matIdx of usedMaterialIndices) {
      try {
        const resolved = (await gltf.parser.getDependency('material', matIdx)) as Material | undefined
        if (resolved) materials[matIdx] = resolved
      } catch {
        // Ignore unavailable optional variant material dependencies.
      }
    }
  }

  return { names, mappingsByVariant, materials }
}

/**
 * Resolve a variant name to its per-instance modulation, falling back to neutral `[1, 1, 1]`
 * when unknown or `'default'`.
 */
export function resolveArchitecturalVariant(variant?: string): ArchitecturalVariantModulation | null {
  if (!variant || variant === 'default') return null
  const key = variant.trim().toLowerCase()
  return ARCHITECTURAL_VARIANTS[key] ?? null
}

/**
 * Apply an architectural material variant onto a placement array via per-instance `tintR/G/B` and `wear`
 * metadata (zero material branching). Returns the original array reference when `variant` is absent/default.
 */
export function applyVariantToPlacements(
  placements: readonly SynthesisPlacement[],
  variant?: string
): readonly SynthesisPlacement[] {
  const mod = resolveArchitecturalVariant(variant)
  if (!mod || placements.length === 0) return placements

  const [tr, tg, tb] = mod.tint
  const wearOffset = mod.wearOffset
  return placements.map((p) => {
    const meta = p.meta ?? {}
    const baseR = typeof meta.tintR === 'number' ? meta.tintR : 1
    const baseG = typeof meta.tintG === 'number' ? meta.tintG : 1
    const baseB = typeof meta.tintB === 'number' ? meta.tintB : 1
    const baseWear = typeof meta.wear === 'number' ? meta.wear : 0
    return {
      ...p,
      meta: {
        ...meta,
        tintR: Math.round(baseR * tr * 1000) / 1000,
        tintG: Math.round(baseG * tg * 1000) / 1000,
        tintB: Math.round(baseB * tb * 1000) / 1000,
        wear: Math.round(Math.max(0, Math.min(1, baseWear + wearOffset)) * 1000) / 1000,
        variant: variant ?? 'default'
      }
    }
  })
}
