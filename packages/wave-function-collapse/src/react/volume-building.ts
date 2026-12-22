/**
 * `<VolumeBuilding>` — React Three Fiber dual-grid volume building renderer:
 * - Connects `<Volume>` (or explicit `volume`) + `<ConfigSet>` (or synthetic StrictMode-safe fallback)
 *   + `useWFC` (worker solves with `startTransition`).
 * - Renders placements via StrictMode-safe `VolumeInstancedView` (`InstancedMesh` per `(asset, material)`).
 * - Maps R3F `onPointerDown` / `onPointerOver` / `onPointerMove` / `onClick` `instanceId` back to
 *   dual-grid `spot` and occupancy `point` (`<WFCBuilding onPointPick={(p) => volume.toggle(p)} />`).
 * - Highlights hovered instances purely via the per-instance `aTint` `InstancedBufferAttribute` (zero material swaps).
 * - Optional `animateCollapse` spring scale-in reveal in `useFrame` driven by solve order (off by default).
 * - Exposes `{ solve, volume, stats, view, placements, colliders }` via `ref`.
 */
import { createElement, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react'
import { useFrame } from '@react-three/fiber'
import { InstancedMesh, Matrix4, Quaternion, Vector3, type BufferAttribute, type Mesh } from 'three/webgpu'
import type { SynthesisPlacement, Vec3 } from '../core/base.ts'
import type { InstancedSynthesisOptions } from '../three/instancing.ts'
import { buildGreedyColliders, type VolumeColliderBox } from '../volume/colliders.ts'
import { DEFAULT_SPOT_SIZE, createSyntheticConfigSet, type ConfigSetManifest } from '../volume/configset.ts'
import { compileConfigSet, type DetailSolution, type DetailSolveOptions } from '../volume/detail-wfc.ts'
import { VolumeInstancedView } from '../volume/rendering.ts'
import { createSyntheticConfigSetAssetLibrary } from '../volume/synthetic-meshes.ts'
import type { VolumeGrid } from '../volume/volume-grid.ts'
import { useOptionalConfigSet, type ConfigSetResource } from './config-set.ts'
import {
  DEFAULT_HOVER_TINT_MULTIPLIER,
  InstanceHoverHighlighter,
  resolveVolumePick,
  type VolumePickInfo,
  type VolumePickMode,
  type VolumePickSpace,
  type VolumePointerLikeEvent
} from './picking.ts'
import { useWFC, type UseWFCOptions, type WFCStatus } from './use-wfc.ts'
import { ARCHITECTURAL_VARIANTS } from './variants.ts'
import { useOptionalVolume, type VolumeController } from './volume.ts'

/** Tuning parameters for the optional `animateCollapse` Townscaper-style spring reveal. */
export interface AnimateCollapseOptions {
  /** Maximum stagger wave span in seconds across all placements (default `0.75`). */
  readonly waveDuration?: number
  /** Spring stiffness `k` (default `220`). */
  readonly stiffness?: number
  /** Spring damping `c` (default `18`, slight pleasant overshoot). */
  readonly damping?: number
}

/** Combined synthesis + rendering telemetry exposed on `ref.current.stats`. */
export interface VolumeBuildingStats {
  readonly status: WFCStatus
  readonly progress: number
  readonly elapsedMs: number
  readonly steps: number
  readonly backtracks: number
  readonly restarts: number
  readonly preCollapsedSpots: number
  readonly wfcSpots: number
  readonly activeChunks: number
  readonly multiBlocksPlaced: number
  readonly drawCalls: number
  readonly instances: number
  readonly chunks: number
  readonly occupiedPoints: number
  readonly colliders: number
}

/** Imperative devtools handle exposed via `<WFCBuilding ref={...} />` / `<VolumeBuilding ref={...} />` / `<Building ref={...} />`. */
export interface VolumeBuildingHandle {
  /** Imperatively trigger a fresh solve (optionally overriding seed/rules). */
  readonly solve: (overrideOptions?: Partial<DetailSolveOptions>) => Promise<DetailSolution | null>
  /** Active {@link VolumeController} (when bound to a `<Volume>` or passed a controller). */
  readonly volume: VolumeController | null
  /** Live synthesis and rendering telemetry snapshot. */
  readonly stats: VolumeBuildingStats
  /** Underlying {@link VolumeInstancedView} (or `null` before mount / after unmount). */
  readonly view: VolumeInstancedView | null
  /** Latest solved placements. */
  readonly placements: readonly SynthesisPlacement[]
  /** Latest greedy-merged box colliders. */
  readonly colliders: readonly VolumeColliderBox[]
}

/** Props for `<VolumeBuilding>` (and `<WFCBuilding>` in dual-grid volume mode). */
export interface VolumeBuildingProps extends UseWFCOptions, Partial<InstancedSynthesisOptions> {
  /** Receives `{ solve, volume, stats, view, placements, colliders }`. */
  readonly ref?: Ref<VolumeBuildingHandle | null>
  /** Optional explicit volume (`VolumeController` or `VolumeGrid`); inherits enclosing `<Volume>` when omitted. */
  readonly volume?: VolumeGrid | VolumeController | null
  /** Optional explicit configSet; inherits enclosing `<ConfigSet>` (or creates a StrictMode-safe synthetic fallback) when omitted. */
  readonly configSet?: ConfigSetManifest | ConfigSetResource | null
  /** Spot pitch override when passing a raw `VolumeGrid` outside `<Volume>`. */
  readonly cell?: Vec3
  /** How clicking maps a face hit to `point` (`'auto'` = add / Shift+click remove, `'add'`, `'remove'`, `'spot'`). */
  readonly pickMode?: VolumePickMode
  /** Fired on click (non-drag) with the resolved volume point `[x, y, z]` and full {@link VolumePickInfo}. */
  readonly onPointPick?: (point: Vec3, info: VolumePickInfo) => void
  /** Fired when pointer hovers over / leaves a volume point. */
  readonly onPointHover?: (point: Vec3 | null, info: VolumePickInfo | null) => void
  /** Native-style pointer down carrying mapped `{ spot, point, placement, instanceId }`. */
  readonly onPointerDown?: (info: VolumePickInfo) => void
  /** Native-style pointer over carrying mapped `{ spot, point, placement, instanceId }`. */
  readonly onPointerOver?: (info: VolumePickInfo) => void
  /** Native-style pointer move carrying mapped `{ spot, point, placement, instanceId }`. */
  readonly onPointerMove?: (info: VolumePickInfo) => void
  /** Fired when pointer leaves the building meshes. */
  readonly onPointerOut?: () => void
  /** Enable per-instance `aTint` hover highlight (default `true` whenever hover/pick handlers are attached, or explicit boolean). */
  readonly hoverHighlight?: boolean | Vec3
  /** Optional progressive scale-in spring reveal driven by solve order in `useFrame` (default `false`). */
  readonly animateCollapse?: boolean | AnimateCollapseOptions
  /** Callback fired whenever solver `status` or `progress` changes (handy for `<Html>` / leva status readouts). */
  readonly onStatusChange?: (status: WFCStatus, progress: number, stats: VolumeBuildingStats) => void
}

interface InstancedSpringState {
  readonly kind: 'instanced'
  readonly mesh: InstancedMesh
  readonly count: number
  readonly positions: Float32Array
  readonly quaternions: Float32Array
  readonly scales: Float32Array
  readonly delays: Float32Array
  readonly springPos: Float32Array
  readonly springVel: Float32Array
}

interface MergedSpringState {
  readonly kind: 'merged'
  readonly mesh: Mesh
  readonly posAttr: BufferAttribute
  readonly restPositions: Float32Array
  readonly vertStarts: Uint32Array
  readonly pivots: Float32Array
  readonly count: number
  readonly delays: Float32Array
  readonly springPos: Float32Array
  readonly springVel: Float32Array
}

type MeshSpringState = InstancedSpringState | MergedSpringState

interface CollapseAnimationState {
  elapsed: number
  readonly stiffness: number
  readonly damping: number
  readonly meshes: MeshSpringState[]
}

const _animMat = new Matrix4()
const _animPos = new Vector3()
const _animQuat = new Quaternion()
const _animScale = new Vector3()

function buildCollapseAnimation(
  view: VolumeInstancedView,
  opts: boolean | AnimateCollapseOptions
): CollapseAnimationState | null {
  if (!opts) return null
  const cfg = typeof opts === 'object' ? opts : {}
  const waveDuration = Math.max(0.05, cfg.waveDuration ?? 0.75)
  const stiffness = cfg.stiffness ?? 220
  const damping = cfg.damping ?? 18

  const meshes = view.meshes
  if (meshes.length === 0) return null

  // Compute min/max solve-order rank across all placements (bottom-up by floor + XZ sweep).
  let minRank = Number.POSITIVE_INFINITY
  let maxRank = Number.NEGATIVE_INFINITY
  const rawRanks: Float32Array[] = []

  for (let mi = 0; mi < meshes.length; mi++) {
    const mesh = meshes[mi]
    const meta = view.getBatchMeta(mesh)
    const count = meta ? meta.placements.length : mesh instanceof InstancedMesh ? mesh.count : 0
    const ranks = new Float32Array(count)
    for (let i = 0; i < count; i++) {
      const p = meta ? meta.placements[i] : view.getPlacementForInstance(mesh, i)
      const sy = typeof p?.meta?.spotY === 'number' ? p.meta.spotY : (p?.position[1] ?? 0)
      const sx = typeof p?.meta?.spotX === 'number' ? p.meta.spotX : (p?.position[0] ?? 0)
      const sz = typeof p?.meta?.spotZ === 'number' ? p.meta.spotZ : (p?.position[2] ?? 0)
      const rank = sy * 16 + sx * 0.65 + sz * 0.45
      ranks[i] = rank
      if (rank < minRank) minRank = rank
      if (rank > maxRank) maxRank = rank
    }
    rawRanks.push(ranks)
  }

  const rankSpan = Math.max(1e-4, maxRank - minRank)
  const meshStates: MeshSpringState[] = []

  for (let mi = 0; mi < meshes.length; mi++) {
    const mesh = meshes[mi]
    const meta = view.getBatchMeta(mesh)
    const ranks = rawRanks[mi]

    if (meta) {
      const posAttr = mesh.geometry.getAttribute('position') as BufferAttribute | undefined
      if (!posAttr || !(posAttr.array instanceof Float32Array)) continue
      const count = meta.placements.length
      const restPositions = new Float32Array(posAttr.array)
      const pivots = new Float32Array(count * 3)
      const delays = new Float32Array(count)
      const springPos = new Float32Array(count)
      const springVel = new Float32Array(count)
      const liveArr = posAttr.array

      for (let i = 0; i < count; i++) {
        const p = meta.placements[i]
        const px = p.position[0]
        const py = p.position[1]
        const pz = p.position[2]
        const o3 = i * 3
        pivots[o3] = px
        pivots[o3 + 1] = py
        pivots[o3 + 2] = pz
        delays[i] = ((ranks[i] - minRank) / rankSpan) * waveDuration
        springPos[i] = 0
        springVel[i] = 0

        const vStart = meta.vertStarts[i]
        const vEnd = meta.vertStarts[i + 1]
        for (let v = vStart; v < vEnd; v++) {
          const vo = v * 3
          liveArr[vo] = px + (restPositions[vo] - px) * 1e-4
          liveArr[vo + 1] = py + (restPositions[vo + 1] - py) * 1e-4
          liveArr[vo + 2] = pz + (restPositions[vo + 2] - pz) * 1e-4
        }
      }
      posAttr.needsUpdate = true
      meshStates.push({
        kind: 'merged',
        mesh,
        posAttr,
        restPositions,
        vertStarts: meta.vertStarts,
        pivots,
        count,
        delays,
        springPos,
        springVel
      })
    } else if (mesh instanceof InstancedMesh) {
      const count = mesh.count
      const positions = new Float32Array(count * 3)
      const quaternions = new Float32Array(count * 4)
      const scales = new Float32Array(count * 3)
      const delays = new Float32Array(count)
      const springPos = new Float32Array(count)
      const springVel = new Float32Array(count)

      for (let i = 0; i < count; i++) {
        mesh.getMatrixAt(i, _animMat)
        _animMat.decompose(_animPos, _animQuat, _animScale)
        const o3 = i * 3
        const o4 = i * 4
        positions[o3] = _animPos.x
        positions[o3 + 1] = _animPos.y
        positions[o3 + 2] = _animPos.z
        quaternions[o4] = _animQuat.x
        quaternions[o4 + 1] = _animQuat.y
        quaternions[o4 + 2] = _animQuat.z
        quaternions[o4 + 3] = _animQuat.w
        scales[o3] = _animScale.x
        scales[o3 + 1] = _animScale.y
        scales[o3 + 2] = _animScale.z
        delays[i] = ((ranks[i] - minRank) / rankSpan) * waveDuration
        springPos[i] = 0
        springVel[i] = 0

        _animScale.set(1e-4, 1e-4, 1e-4)
        _animMat.compose(_animPos, _animQuat, _animScale)
        mesh.setMatrixAt(i, _animMat)
      }
      mesh.instanceMatrix.needsUpdate = true
      meshStates.push({
        kind: 'instanced',
        mesh,
        count,
        positions,
        quaternions,
        scales,
        delays,
        springPos,
        springVel
      })
    }
  }

  return { elapsed: 0, stiffness, damping, meshes: meshStates }
}

function stepCollapseAnimation(state: CollapseAnimationState, delta: number): boolean {
  const dt = Math.min(Math.max(delta, 0), 0.05)
  if (dt <= 0) return true
  state.elapsed += dt
  const elapsed = state.elapsed
  const k = state.stiffness
  const c = state.damping

  let anyActive = false

  for (let mi = 0; mi < state.meshes.length; mi++) {
    const ms = state.meshes[mi]
    let meshDirty = false

    if (ms.kind === 'merged') {
      const liveArr = ms.posAttr.array as Float32Array
      const rest = ms.restPositions
      for (let i = 0; i < ms.count; i++) {
        const s = ms.springPos[i]
        const v = ms.springVel[i]
        if (s === 1 && v === 0) continue

        if (elapsed < ms.delays[i]) {
          anyActive = true
          continue
        }

        const acc = k * (1 - s) - c * v
        let nextV = v + acc * dt
        let nextS = Math.max(0, s + nextV * dt)

        if (Math.abs(1 - nextS) < 0.002 && Math.abs(nextV) < 0.002) {
          nextS = 1
          nextV = 0
        } else {
          anyActive = true
        }

        ms.springPos[i] = nextS
        ms.springVel[i] = nextV

        const o3 = i * 3
        const px = ms.pivots[o3]
        const py = ms.pivots[o3 + 1]
        const pz = ms.pivots[o3 + 2]
        const sScale = Math.max(1e-4, nextS)
        const vStart = ms.vertStarts[i]
        const vEnd = ms.vertStarts[i + 1]
        if (nextS === 1) {
          for (let vi = vStart; vi < vEnd; vi++) {
            const vo = vi * 3
            liveArr[vo] = rest[vo]
            liveArr[vo + 1] = rest[vo + 1]
            liveArr[vo + 2] = rest[vo + 2]
          }
        } else {
          for (let vi = vStart; vi < vEnd; vi++) {
            const vo = vi * 3
            liveArr[vo] = px + (rest[vo] - px) * sScale
            liveArr[vo + 1] = py + (rest[vo + 1] - py) * sScale
            liveArr[vo + 2] = pz + (rest[vo + 2] - pz) * sScale
          }
        }
        meshDirty = true
      }

      if (meshDirty) {
        ms.posAttr.needsUpdate = true
      }
    } else {
      for (let i = 0; i < ms.count; i++) {
        const s = ms.springPos[i]
        const v = ms.springVel[i]
        if (s === 1 && v === 0) continue

        if (elapsed < ms.delays[i]) {
          anyActive = true
          continue
        }

        const acc = k * (1 - s) - c * v
        let nextV = v + acc * dt
        let nextS = Math.max(0, s + nextV * dt)

        if (Math.abs(1 - nextS) < 0.002 && Math.abs(nextV) < 0.002) {
          nextS = 1
          nextV = 0
        } else {
          anyActive = true
        }

        ms.springPos[i] = nextS
        ms.springVel[i] = nextV

        const o3 = i * 3
        const o4 = i * 4
        _animPos.set(ms.positions[o3], ms.positions[o3 + 1], ms.positions[o3 + 2])
        _animQuat.set(ms.quaternions[o4], ms.quaternions[o4 + 1], ms.quaternions[o4 + 2], ms.quaternions[o4 + 3])
        const sScale = Math.max(1e-4, nextS)
        _animScale.set(ms.scales[o3] * sScale, ms.scales[o3 + 1] * sScale, ms.scales[o3 + 2] * sScale)
        _animMat.compose(_animPos, _animQuat, _animScale)
        ms.mesh.setMatrixAt(i, _animMat)
        meshDirty = true
      }

      if (meshDirty) {
        ms.mesh.instanceMatrix.needsUpdate = true
      }
    }
  }

  return anyActive
}

function isVolumeController(v: VolumeGrid | VolumeController): v is VolumeController {
  return 'grid' in v && 'version' in v && typeof v.toggle === 'function'
}

function isConfigSetResource(c: ConfigSetManifest | ConfigSetResource): c is ConfigSetResource {
  return 'manifest' in c && 'library' in c
}

/**
 * Dual-grid volume building R3F component with native instanced pointer picking,
 * per-instance `aTint` hover highlight (no material swaps), optional Townscaper-style
 * `animateCollapse`, worker solves via `useWFC`, and StrictMode-safe disposal.
 */
export function VolumeBuilding({
  ref,
  volume: explicitVolume,
  configSet: explicitConfigSet,
  cell: explicitCell,
  pickMode = 'auto',
  onPointPick,
  onPointHover,
  onPointerDown,
  onPointerOver,
  onPointerMove,
  onPointerOut,
  hoverHighlight,
  animateCollapse = false,
  onStatusChange,
  castShadow = true,
  receiveShadow = true,
  frustumCulled = true,
  ...wfcOptions
}: VolumeBuildingProps): React.JSX.Element | null {
  const ctxVolume = useOptionalVolume()
  const ctxConfigSet = useOptionalConfigSet()

  const resolvedVolume = explicitVolume === undefined ? ctxVolume : explicitVolume
  const controller = resolvedVolume && isVolumeController(resolvedVolume) ? resolvedVolume : null
  const grid = resolvedVolume ? (isVolumeController(resolvedVolume) ? resolvedVolume.grid : resolvedVolume) : null

  const cell: Vec3 = explicitCell ?? controller?.cell ?? ctxConfigSet?.manifest.cellSize ?? DEFAULT_SPOT_SIZE
  const origin: Vec3 = wfcOptions.origin ?? controller?.origin ?? [0, 0, 0]
  const centerFootprint = wfcOptions.centerFootprint ?? controller?.centerFootprint ?? true

  // StrictMode-safe fallback synthetic ConfigSet when neither `configSet` prop nor `<ConfigSet>` ancestor provides a library.
  const needsFallbackLibrary = !ctxConfigSet && (!explicitConfigSet || !isConfigSetResource(explicitConfigSet))
  const explicitManifestOnly = explicitConfigSet && !isConfigSetResource(explicitConfigSet) ? explicitConfigSet : null
  const [fallbackResource, setFallbackResource] = useState<ConfigSetResource | null>(null)
  const cellKey = `${cell[0]},${cell[1]},${cell[2]}`

  useEffect(() => {
    if (!needsFallbackLibrary) {
      setFallbackResource(null)
      return
    }
    const manifest = explicitManifestOnly ?? createSyntheticConfigSet(cell)
    const library = createSyntheticConfigSetAssetLibrary(manifest)
    setFallbackResource({
      manifest,
      compiled: compileConfigSet(manifest),
      library,
      src: null,
      isSynthetic: !explicitManifestOnly,
      variants: Object.keys(ARCHITECTURAL_VARIANTS),
      gltfVariants: null
    })
    return () => {
      library.dispose()
      setFallbackResource(null)
    }
  }, [needsFallbackLibrary, explicitManifestOnly, cellKey])

  const activeConfigSet: ConfigSetResource | null =
    explicitConfigSet && isConfigSetResource(explicitConfigSet) ? explicitConfigSet : (ctxConfigSet ?? fallbackResource)

  const wfc = useWFC(resolvedVolume, activeConfigSet, wfcOptions)

  // StrictMode-safe VolumeInstancedView lifecycle: create and dispose inside ONE effect.
  const [view, setView] = useState<VolumeInstancedView | null>(null)
  const highlighterRef = useRef<InstanceHoverHighlighter | null>(null)
  const animStateRef = useRef<CollapseAnimationState | null>(null)

  useEffect(() => {
    const v = new VolumeInstancedView({ castShadow, receiveShadow, frustumCulled })
    const hl = new InstanceHoverHighlighter()
    highlighterRef.current = hl
    setView(v)
    return () => {
      hl.clear()
      highlighterRef.current = null
      animStateRef.current = null
      v.dispose()
      setView(null)
    }
  }, [])

  useEffect(() => {
    view?.setRenderOptions({ castShadow, receiveShadow, frustumCulled })
  }, [view, castShadow, receiveShadow, frustumCulled])

  // Sync solved chunks into VolumeInstancedView and optionally arm collapse animation.
  const animateCollapseKey = JSON.stringify(animateCollapse)
  useEffect(() => {
    if (!view || !activeConfigSet || activeConfigSet.library.disposed) return
    highlighterRef.current?.clear()
    view.setChunks(wfc.chunks, activeConfigSet.library)
    animStateRef.current = buildCollapseAnimation(view, animateCollapse)
  }, [view, wfc.chunks, activeConfigSet, animateCollapseKey])

  useFrame((_, delta) => {
    const anim = animStateRef.current
    if (anim) {
      const stillRunning = stepCollapseAnimation(anim, delta)
      if (!stillRunning) animStateRef.current = null
    }
    view?.update()
  })

  const pickSpace = useMemo<VolumePickSpace | null>(
    () => (grid ? { dims: grid.dims, cell, origin, centerFootprint } : null),
    [grid, cellKey, origin[0], origin[1], origin[2], centerFootprint]
  )

  const hoverEnabled =
    hoverHighlight !== undefined
      ? hoverHighlight !== false
      : Boolean(onPointPick || onPointHover || onPointerOver || onPointerMove || onPointerDown)
  const hoverTint: Vec3 = Array.isArray(hoverHighlight) ? (hoverHighlight as Vec3) : DEFAULT_HOVER_TINT_MULTIPLIER

  const mapEvent = useCallback(
    (e: VolumePointerLikeEvent): VolumePickInfo | null => {
      if (!view || !pickSpace) return null
      return resolveVolumePick(view, e, pickSpace, pickMode)
    },
    [view, pickSpace, pickMode]
  )

  const handlePointerOver = useCallback(
    (e: VolumePointerLikeEvent) => {
      const info = mapEvent(e)
      if (!info) return
      e.stopPropagation?.()
      if (hoverEnabled && view) {
        highlighterRef.current?.highlight(view, e.object as Mesh, info.instanceId, hoverTint)
      }
      onPointerOver?.(info)
      onPointHover?.(info.point, info)
    },
    [mapEvent, hoverEnabled, view, hoverTint, onPointerOver, onPointHover]
  )

  const handlePointerMove = useCallback(
    (e: VolumePointerLikeEvent) => {
      const info = mapEvent(e)
      if (!info) return
      e.stopPropagation?.()
      if (hoverEnabled && view) {
        highlighterRef.current?.highlight(view, e.object as Mesh, info.instanceId, hoverTint)
      }
      onPointerMove?.(info)
      onPointHover?.(info.point, info)
    },
    [mapEvent, hoverEnabled, view, hoverTint, onPointerMove, onPointHover]
  )

  const handlePointerOut = useCallback(() => {
    highlighterRef.current?.clear()
    onPointerOut?.()
    onPointHover?.(null, null)
  }, [onPointerOut, onPointHover])

  const handlePointerDown = useCallback(
    (e: VolumePointerLikeEvent) => {
      const info = mapEvent(e)
      if (!info) return
      e.stopPropagation?.()
      onPointerDown?.(info)
    },
    [mapEvent, onPointerDown]
  )

  const handleClick = useCallback(
    (e: VolumePointerLikeEvent) => {
      if (typeof e.delta === 'number' && e.delta > 6) return
      const info = mapEvent(e)
      if (!info) return
      e.stopPropagation?.()
      onPointPick?.(info.point, info)
    },
    [mapEvent, onPointPick]
  )

  const colliders = useMemo<readonly VolumeColliderBox[]>(() => {
    if (!grid) return []
    return buildGreedyColliders(grid, { cellSize: cell, origin, centerFootprint })
  }, [grid, controller?.version, wfcOptions.version, cellKey, origin[0], origin[1], origin[2], centerFootprint])

  const stats = useMemo<VolumeBuildingStats>(
    () => ({
      status: wfc.status,
      progress: wfc.progress,
      elapsedMs: wfc.stats?.elapsedMs ?? 0,
      steps: wfc.stats?.steps ?? 0,
      backtracks: wfc.stats?.backtracks ?? 0,
      restarts: wfc.stats?.restarts ?? 0,
      preCollapsedSpots: wfc.stats?.preCollapsedSpots ?? 0,
      wfcSpots: wfc.stats?.wfcSpots ?? 0,
      activeChunks: wfc.stats?.activeChunks ?? 0,
      multiBlocksPlaced: wfc.stats?.multiBlocksPlaced ?? 0,
      get drawCalls() {
        return view?.drawCallCount ?? 0
      },
      get instances() {
        return view?.instanceCount ?? 0
      },
      get chunks() {
        return view?.chunkCount ?? wfc.chunks.length
      },
      get occupiedPoints() {
        return grid?.countOccupied() ?? 0
      },
      get colliders() {
        return colliders.length
      }
    }),
    [wfc.status, wfc.progress, wfc.stats, wfc.chunks.length, view, grid, colliders.length]
  )

  const onStatusChangeRef = useRef(onStatusChange)
  onStatusChangeRef.current = onStatusChange

  useEffect(() => {
    onStatusChangeRef.current?.(wfc.status, wfc.progress, stats)
  }, [wfc.status, wfc.progress, stats])

  useImperativeHandle(
    ref,
    () => ({
      solve: wfc.solve,
      volume: controller,
      stats,
      view,
      placements: wfc.placements,
      colliders
    }),
    [wfc.solve, controller, stats, view, wfc.placements, colliders]
  )

  if (!view) return null

  const needsEvents = Boolean(
    onPointPick || onPointHover || onPointerDown || onPointerOver || onPointerMove || onPointerOut || hoverHighlight
  )

  return createElement('primitive', {
    object: view.object,
    ...(needsEvents
      ? {
          onPointerOver: handlePointerOver,
          onPointerMove: handlePointerMove,
          onPointerOut: handlePointerOut,
          onPointerDown: handlePointerDown,
          onClick: handleClick
        }
      : {})
  })
}
