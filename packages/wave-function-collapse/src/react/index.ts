/**
 * Pure TypeScript barrel for ticket 47's R3F-native dual-grid volume building API.
 *
 * Re-exported by `packages/wave-function-collapse/src/react.tsx` and importable directly
 * from Node 24 tests under `--conditions=worldgen-source`.
 */
export {
  ARCHITECTURAL_VARIANTS,
  applyVariantToPlacements,
  extractGltfMaterialVariants,
  resolveArchitecturalVariant,
  type ArchitecturalVariantModulation,
  type GltfMaterialVariants,
  type GltfResultLike
} from './variants.ts'
export {
  ConfigSet,
  useConfigSet,
  useOptionalConfigSet,
  type ConfigSetLoadOptions,
  type ConfigSetProps,
  type ConfigSetResource,
  type UseConfigSetHook
} from './config-set.ts'
export {
  Carve,
  Fill,
  Footprint,
  Volume,
  computeVolumePointOrigin,
  useOptionalVolume,
  useVolume,
  volumePointToWorld,
  worldToVolumePoint,
  type CarveProps,
  type FillProps,
  type FloorsSpec,
  type FootprintProps,
  type VolumeBoxTuple,
  type VolumeController,
  type VolumeProps
} from './volume.ts'
export {
  useWFC,
  type UseWFCOptions,
  type UseWFCResult,
  type WFCStatus
} from './use-wfc.ts'
export {
  BuildingColliders,
  useBuildingColliders,
  type BuildingCollidersProps,
  type RapierCuboidColliderProps,
  type UseBuildingCollidersOptions
} from './colliders.ts'
export {
  DEFAULT_HOVER_TINT_MULTIPLIER,
  InstanceHoverHighlighter,
  resolveVolumePick,
  type VolumePickInfo,
  type VolumePickMode,
  type VolumePickSpace,
  type VolumePointerLikeEvent
} from './picking.ts'
export {
  VolumeBuilding,
  type AnimateCollapseOptions,
  type VolumeBuildingHandle,
  type VolumeBuildingProps,
  type VolumeBuildingStats
} from './volume-building.ts'
export {
  Building,
  buildMassingVolumeFromLot,
  type BuildingProps,
  type BuildingStyle
} from './building.ts'
