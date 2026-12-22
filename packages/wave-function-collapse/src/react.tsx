/**
 * React Three Fiber entry point for `threejs-wave-function-collapse/react`:
 *
 * - Ticket 47 dual-grid volume building API: `<Volume>`, `<Fill>`, `<Carve>`, `<Footprint>`,
 *   `<ConfigSet>`, `<Building>`, `<VolumeBuilding>`, `<BuildingColliders>`, and hooks
 *   `useVolume`, `useWFC`, `useConfigSet` (+ `.preload`), and `useBuildingColliders`.
 * - Ticket 42 socket WFC & generator-agnostic API: `<WFCBuilding>` (supports both dual-grid
 *   volume mode with `onPointPick` and legacy socket `{ manifest, library } | { manifestUrl }`
 *   mode) and `<SynthesisView>`, plus everything from `threejs-wave-function-collapse`.
 *
 * `react`, `@react-three/fiber`, and `@react-three/rapier` are optional peer dependencies;
 * the core and three.js layers never import them.
 *
 * @module threejs-wave-function-collapse/react
 */
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { useFrame } from '@react-three/fiber'
import type { SynthesisPlacement } from './core/base.ts'
import type { TilesetManifest } from './core/contract.ts'
import type { AssetLibrary, LoadAssetLibraryOptions } from './three/assets.ts'
import { InstancedSynthesisView, type InstancedSynthesisOptions } from './three/instancing.ts'
import { WFCModel as WFCModelImpl, type WFCModelOptions } from './three/wfc-model.ts'
import { VolumeBuilding, type VolumeBuildingHandle, type VolumeBuildingProps } from './react/volume-building.ts'

export * from './index.ts'
export * from './react/index.ts'
/** Imperative {@link WFCModelImpl | WFCModel} class alias for React consumers. */
export { WFCModel as WFCModelImpl } from './three/wfc-model.ts'

/** Props for legacy socket-WFC `<WFCBuilding>`: supply `{ manifest, library }` or `{ manifestUrl }` plus {@link WFCModelOptions}. */
export interface WFCBuildingLegacyProps extends Partial<WFCModelOptions> {
  /** Receives the underlying imperative {@link WFCModelImpl} instance. */
  ref?: Ref<WFCModelImpl | null>
  /** Pre-loaded tileset manifest (pair with {@link library}). */
  manifest?: TilesetManifest
  /** Pre-loaded {@link AssetLibrary} matching {@link manifest}. */
  library?: AssetLibrary
  /** URL of a `tileset.json` manifest to load asynchronously via `WFCModel.create()`. */
  manifestUrl?: string
  /** Optional loader configuration used when loading from {@link manifestUrl}. */
  loaderOptions?: LoadAssetLibraryOptions
  /** Called once the underlying {@link WFCModelImpl} instance has mounted (or `null` on unmount). */
  onReady?: (model: WFCModelImpl | null) => void
}

/** Props for dual-grid volume `<WFCBuilding>`: inherits enclosing `<Volume>` and `<ConfigSet>`. */
export interface WFCBuildingVolumeProps extends VolumeBuildingProps {
  manifest?: undefined
  library?: undefined
  manifestUrl?: undefined
}

/** Union props accepted by `<WFCBuilding>` (either legacy socket-WFC mode or dual-grid volume mode). */
export type WFCBuildingProps = WFCBuildingLegacyProps | WFCBuildingVolumeProps

function LegacyWFCBuilding({
  ref,
  manifest,
  library,
  manifestUrl,
  loaderOptions,
  onReady,
  footprint,
  customConstraints,
  ...jsonOptions
}: WFCBuildingLegacyProps): React.JSX.Element | null {
  const [model, setModel] = useState<WFCModelImpl | null>(null)
  const latestOptionsRef = useRef({ ...jsonOptions, footprint, customConstraints })
  latestOptionsRef.current = { ...jsonOptions, footprint, customConstraints }
  const onReadyRef = useRef(onReady)
  onReadyRef.current = onReady
  const lastAppliedInstRef = useRef<WFCModelImpl | null>(null)
  const lastAppliedKeyRef = useRef<string | null>(null)
  const lastAppliedFootprintRef = useRef(footprint)
  const lastAppliedCustomRef = useRef(customConstraints)

  useEffect(() => {
    let cancelled = false
    let active: WFCModelImpl | null = null

    if (manifest && library) {
      active = new WFCModelImpl(manifest, library, latestOptionsRef.current, false)
      setModel(active)
      onReadyRef.current?.(active)
    } else if (manifestUrl) {
      void WFCModelImpl.create(manifestUrl, latestOptionsRef.current, loaderOptions).then((created) => {
        if (cancelled) {
          created.dispose()
          return
        }
        active = created
        setModel(created)
        onReadyRef.current?.(created)
      })
    }

    return () => {
      cancelled = true
      onReadyRef.current?.(null)
      active?.dispose()
      setModel(null)
    }
  }, [manifest, library, manifestUrl, loaderOptions])

  const optionsKey = JSON.stringify(jsonOptions)
  useEffect(() => {
    if (!model) return
    const nextKey = `${optionsKey}::fp=${Boolean(footprint)}::cc=${customConstraints?.length ?? 0}`
    if (lastAppliedInstRef.current !== model) {
      lastAppliedInstRef.current = model
      lastAppliedKeyRef.current = nextKey
      lastAppliedFootprintRef.current = footprint
      lastAppliedCustomRef.current = customConstraints
      return
    }
    if (
      lastAppliedKeyRef.current === nextKey &&
      footprint === lastAppliedFootprintRef.current &&
      customConstraints === lastAppliedCustomRef.current
    ) {
      return
    }
    lastAppliedKeyRef.current = nextKey
    lastAppliedFootprintRef.current = footprint
    lastAppliedCustomRef.current = customConstraints
    model.reset({ ...jsonOptions, footprint, customConstraints })
  }, [model, optionsKey, footprint, customConstraints])

  useImperativeHandle(ref, () => model!, [model])
  useFrame(() => model?.update())

  return model && <primitive object={model.object} />
}

/**
 * Declarative React Three Fiber WFC building component.
 *
 * - Inside `<Volume>` (or with `volume` / `onPointPick` / `animateCollapse`), renders the dual-grid
 *   volume pipeline with native pointer picking, per-instance hover highlight, worker solves, and
 *   `ref` exposing `{ solve, volume, stats }`.
 * - With `{ manifest, library }` or `{ manifestUrl }`, renders the socket-based {@link WFCModelImpl}.
 *
 * StrictMode-safe in both modes: each mount effect constructs and disposes its own GPU view.
 */
export function WFCBuilding(props: WFCBuildingLegacyProps): React.JSX.Element | null
export function WFCBuilding(props: WFCBuildingVolumeProps): React.JSX.Element | null
export function WFCBuilding(props: WFCBuildingProps): React.JSX.Element | null {
  if ('manifest' in props && props.manifest !== undefined) {
    return <LegacyWFCBuilding {...(props as WFCBuildingLegacyProps)} />
  }
  if ('manifestUrl' in props && props.manifestUrl !== undefined) {
    return <LegacyWFCBuilding {...(props as WFCBuildingLegacyProps)} />
  }
  return <VolumeBuilding {...(props as VolumeBuildingProps)} />
}

/** Props for `<SynthesisView>`: renders any generator's {@link SynthesisPlacement} list via {@link InstancedSynthesisView}. */
export interface SynthesisViewProps extends Partial<InstancedSynthesisOptions> {
  /** Receives the underlying {@link InstancedSynthesisView}. */
  ref?: Ref<InstancedSynthesisView | null>
  /** Render-ready placements from any {@link SynthesisGenerator} (WFC or future graph grammar). */
  placements: readonly SynthesisPlacement[]
  /** Asset library supplying geometry and materials for each placement's `assetId`. */
  library: AssetLibrary
}

/**
 * Generator-agnostic React Three Fiber component for rendering {@link SynthesisPlacement} arrays
 * with one `InstancedMesh` per `(assetId, material)`. Shared by WFC and future graph-grammar generators.
 */
export function SynthesisView({
  ref,
  placements,
  library,
  castShadow = true,
  receiveShadow = true,
  frustumCulled = true
}: SynthesisViewProps): React.JSX.Element | null {
  const [view, setView] = useState<InstancedSynthesisView | null>(null)

  useEffect(() => {
    const v = new InstancedSynthesisView({ castShadow, receiveShadow, frustumCulled })
    setView(v)
    return () => {
      v.dispose()
      setView(null)
    }
  }, [])

  useEffect(() => {
    view?.setRenderOptions({ castShadow, receiveShadow, frustumCulled })
  }, [view, castShadow, receiveShadow, frustumCulled])

  useEffect(() => {
    view?.setPlacements(placements, library)
  }, [view, placements, library])

  useImperativeHandle(ref, () => view!, [view])
  useFrame(() => view?.update())

  return view && <primitive object={view.object} />
}

export type { VolumeBuildingHandle }
