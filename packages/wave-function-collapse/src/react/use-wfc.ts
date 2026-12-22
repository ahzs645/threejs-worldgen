/**
 * `useWFC(volume, configSet, options)` hook:
 * - Dispatches full and incremental solves via {@link VolumeSolverClient} (Web Worker when available,
 *   seamless deterministic synchronous fallback in Node/SSR/tests).
 * - Commits solved placements and chunks inside React `startTransition` so pointer & camera controls
 *   remain responsive during prop changes.
 * - StrictMode-safe: creates and disposes its owned `VolumeSolverClient` in a single `useEffect`.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react'
import type { SynthesisPlacement, SynthesisStatus } from '../core/base.ts'
import type { ConfigSetManifest } from '../volume/configset.ts'
import {
  buildVolumeChunks,
  compileConfigSet,
  detailSolutionToPlacements,
  type DetailSolution,
  type DetailSolveOptions,
  type DetailSolveStats,
  type VolumeChunk
} from '../volume/detail-wfc.ts'
import type { VolumeGrid } from '../volume/volume-grid.ts'
import { VolumeSolverClient, type WorkerLike } from '../volume/worker-protocol.ts'
import { pickMaterialVariantForSeed } from '../three/assets.ts'
import type { ConfigSetResource } from './config-set.ts'
import { applyVariantToPlacements } from './variants.ts'
import type { VolumeController } from './volume.ts'

/** Lifecycle + solver status returned by {@link useWFC}. */
export type WFCStatus = 'idle' | 'solving' | SynthesisStatus | 'error'

/** Options for {@link useWFC}. */
export interface UseWFCOptions extends DetailSolveOptions {
  /** Dispatch solves to a Web Worker when available in browser environments (default `true`). */
  readonly worker?: boolean
  /** Custom worker factory passed to {@link VolumeSolverClient}. */
  readonly createWorker?: () => WorkerLike
  /** Caller-owned {@link VolumeSolverClient} (not disposed by the hook). */
  readonly client?: VolumeSolverClient
  /** Explicit revision counter when passing a raw `VolumeGrid` mutated imperatively. */
  readonly version?: number
  /** Architectural material variant (`KHR_materials_variants` or built-in tone) applied via per-instance attributes. */
  readonly variant?: string
  /** Set `false` to pause automatic solving (default `true`). */
  readonly enabled?: boolean
}

/** Return value of {@link useWFC}. */
export interface UseWFCResult {
  /** Render-ready instanced placements (deterministic per seed and props). */
  readonly placements: readonly SynthesisPlacement[]
  /** Spatial chunks (`16×8×16` spots by default) matching {@link placements}. */
  readonly chunks: readonly VolumeChunk[]
  /** Latest solved {@link DetailSolution}, or `null` before the first solve finishes. */
  readonly solution: DetailSolution | null
  /** Current status (`'idle' | 'solving' | 'solved' | 'contradiction' | 'exhausted' | 'error'`). */
  readonly status: WFCStatus
  /** Normalized progress `0..1` (`0` idle, `0..1` while solving, `1` when complete). */
  readonly progress: number
  /** Latest solve telemetry, or `null` before the first solve finishes. */
  readonly stats: DetailSolveStats | null
  /** Whether a React transition commit is pending. */
  readonly isPending: boolean
  /** Error instance when `status === 'error'`. */
  readonly error: Error | null
  /** Imperatively run a fresh solve (exposed by `<WFCBuilding ref>`). */
  readonly solve: (overrideOptions?: Partial<DetailSolveOptions>) => Promise<DetailSolution | null>
}

function isVolumeController(v: VolumeGrid | VolumeController): v is VolumeController {
  return 'grid' in v && 'version' in v && typeof v.toggle === 'function'
}

function isConfigSetResource(c: ConfigSetManifest | ConfigSetResource): c is ConfigSetResource {
  return 'manifest' in c && 'library' in c
}

function createDefaultVolumeWorker(): WorkerLike {
  return new Worker(new URL('../volume/volume-worker.ts', import.meta.url), {
    type: 'module'
  }) as unknown as WorkerLike
}

interface WFCState {
  readonly placements: readonly SynthesisPlacement[]
  readonly chunks: readonly VolumeChunk[]
  readonly solution: DetailSolution | null
  readonly status: WFCStatus
  readonly progress: number
  readonly stats: DetailSolveStats | null
  readonly error: Error | null
}

const EMPTY_STATE: WFCState = {
  placements: [],
  chunks: [],
  solution: null,
  status: 'idle',
  progress: 0,
  stats: null,
  error: null
}

/**
 * Solve a `VolumeGrid` (or {@link VolumeController}) against a `ConfigSetManifest` (or {@link ConfigSetResource})
 * using the dual-grid configuration → multi-block → detail WFC pipeline.
 *
 * Uses {@link VolumeSolverClient} (worker when available, sync fallback in Node/tests) and wraps state commits
 * in `startTransition` for smooth interaction.
 */
export function useWFC(
  volume: VolumeGrid | VolumeController | null | undefined,
  configSet: ConfigSetManifest | ConfigSetResource | null | undefined,
  options: UseWFCOptions = {}
): UseWFCResult {
  const {
    worker: useWorker = true,
    createWorker,
    client: externalClient,
    version: explicitVersion,
    variant,
    enabled = true,
    ...detailOptions
  } = options

  const controller = volume && isVolumeController(volume) ? volume : null
  const grid = volume ? (isVolumeController(volume) ? volume.grid : volume) : null
  const manifest = configSet ? (isConfigSetResource(configSet) ? configSet.manifest : configSet) : null
  const compiled = useMemo(
    () => (configSet ? (isConfigSetResource(configSet) ? configSet.compiled : compileConfigSet(configSet)) : null),
    [configSet]
  )

  // Inherit seed / origin / centerFootprint from VolumeController unless explicitly overridden in options.
  const mergedOptions = useMemo<DetailSolveOptions>(
    () => ({
      seed: detailOptions.seed ?? controller?.seed ?? 1,
      origin: detailOptions.origin ?? controller?.origin,
      centerFootprint: detailOptions.centerFootprint ?? controller?.centerFootprint,
      enforceGroundTag: detailOptions.enforceGroundTag,
      levelRules: detailOptions.levelRules,
      regionRules: detailOptions.regionRules,
      enableMultiBlocks: detailOptions.enableMultiBlocks,
      multiBlockGlobalMinSpacing: detailOptions.multiBlockGlobalMinSpacing,
      chunkSize: detailOptions.chunkSize,
      maxBacktracks: detailOptions.maxBacktracks,
      maxRestarts: detailOptions.maxRestarts,
      includeInstanceAttributes: detailOptions.includeInstanceAttributes,
      litWindowRatio: detailOptions.litWindowRatio
    }),
    [
      detailOptions.seed,
      detailOptions.origin?.[0],
      detailOptions.origin?.[1],
      detailOptions.origin?.[2],
      detailOptions.centerFootprint,
      detailOptions.enforceGroundTag,
      detailOptions.levelRules,
      detailOptions.regionRules,
      detailOptions.enableMultiBlocks,
      detailOptions.multiBlockGlobalMinSpacing,
      detailOptions.chunkSize?.[0],
      detailOptions.chunkSize?.[1],
      detailOptions.chunkSize?.[2],
      detailOptions.maxBacktracks,
      detailOptions.maxRestarts,
      detailOptions.includeInstanceAttributes,
      detailOptions.litWindowRatio,
      controller?.seed,
      controller?.origin[0],
      controller?.origin[1],
      controller?.origin[2],
      controller?.centerFootprint
    ]
  )

  const optionsKey = useMemo(() => {
    const { regionRules, ...serializable } = mergedOptions
    return JSON.stringify({
      ...serializable,
      regionRules: regionRules?.map(({ predicate, ...rest }) => ({ ...rest, hasPredicate: Boolean(predicate) }))
    })
  }, [mergedOptions])

  const volumeVersion = explicitVersion ?? controller?.version ?? 0
  const [isPending, startTransition] = useTransition()
  const [state, setState] = useState<WFCState>(EMPTY_STATE)

  // StrictMode-safe owned VolumeSolverClient lifecycle (created & disposed in one effect).
  const createWorkerRef = useRef(createWorker)
  createWorkerRef.current = createWorker
  const [activeClient, setActiveClient] = useState<VolumeSolverClient | null>(null)
  useEffect(() => {
    if (externalClient) {
      setActiveClient(externalClient)
      return () => setActiveClient(null)
    }
    const owned = new VolumeSolverClient({
      forceSync: !useWorker,
      createWorker: useWorker ? (createWorkerRef.current ?? createDefaultVolumeWorker) : undefined
    })
    setActiveClient(owned)
    return () => {
      owned.dispose()
      setActiveClient(null)
    }
  }, [externalClient, useWorker])

  const requestIdRef = useRef(0)
  const lastFullSolveKeyRef = useRef<string>('')
  const hasSolvedOnceRef = useRef(false)

  const runSolve = useCallback(
    async (override?: Partial<DetailSolveOptions>, allowIncremental = false): Promise<DetailSolution | null> => {
      if (!grid || !manifest || !compiled || !activeClient || activeClient.disposed) {
        return null
      }
      const reqId = ++requestIdRef.current
      const solveOpts = override ? { ...mergedOptions, ...override } : mergedOptions
      const fullSolveKey = `${grid.dims.join(',')}::${optionsKey}`
      const dirtySpotBounds = allowIncremental ? (controller?.lastDirtySpotBounds ?? null) : null
      const canIncremental =
        allowIncremental &&
        dirtySpotBounds !== null &&
        hasSolvedOnceRef.current &&
        lastFullSolveKeyRef.current === fullSolveKey &&
        !override

      setState((prev) => ({
        ...prev,
        status: 'solving',
        progress: prev.solution ? 0.5 : 0.15,
        error: null
      }))

      try {
        const solution = canIncremental
          ? await activeClient.solveIncremental(grid, manifest, dirtySpotBounds, solveOpts)
          : await activeClient.solve(grid, manifest, solveOpts)

        if (reqId !== requestIdRef.current) return null

        hasSolvedOnceRef.current = true
        lastFullSolveKeyRef.current = fullSolveKey

        const libVariants = configSet && isConfigSetResource(configSet) ? configSet.library.materialVariants : []
        const resolvedVariant =
          variant === 'auto'
            ? libVariants.length > 0
              ? pickMaterialVariantForSeed(solveOpts.seed ?? 1, libVariants)
              : 'default'
            : variant
        const hasNativeGltfVariant = Boolean(resolvedVariant && libVariants.includes(resolvedVariant))

        const tagNativeVariant = (list: readonly SynthesisPlacement[]): readonly SynthesisPlacement[] =>
          resolvedVariant ? list.map((p) => ({ ...p, meta: { ...(p.meta ?? {}), variant: resolvedVariant } })) : list

        const rawChunks = buildVolumeChunks(solution, compiled, solveOpts)
        const chunks: VolumeChunk[] = !resolvedVariant
          ? rawChunks
          : hasNativeGltfVariant
            ? rawChunks.map((c) => ({ ...c, placements: tagNativeVariant(c.placements) }))
            : rawChunks.map((c) => ({ ...c, placements: applyVariantToPlacements(c.placements, resolvedVariant) }))
        const rawPlacements = detailSolutionToPlacements(solution, compiled, solveOpts)
        const placements = !resolvedVariant
          ? rawPlacements
          : hasNativeGltfVariant
            ? tagNativeVariant(rawPlacements)
            : applyVariantToPlacements(rawPlacements, resolvedVariant)

        startTransition(() => {
          setState({
            placements,
            chunks,
            solution,
            status: solution.status,
            progress: 1,
            stats: solution.stats,
            error: null
          })
        })
        return solution
      } catch (err) {
        if (reqId !== requestIdRef.current) return null
        const error = err instanceof Error ? err : new Error(String(err))
        startTransition(() => {
          setState((prev) => ({
            ...prev,
            status: 'error',
            progress: 0,
            error
          }))
        })
        return null
      }
    },
    [grid, manifest, compiled, activeClient, mergedOptions, optionsKey, controller, variant]
  )

  // Trigger solve whenever inputs, version, or client change.
  useEffect(() => {
    if (!enabled || !grid || !manifest || !compiled || !activeClient) {
      if (!grid || !manifest) {
        startTransition(() => setState(EMPTY_STATE))
      }
      return
    }
    void runSolve(undefined, true)
    return () => {
      // Invalidate any in-flight promise from this effect pass (StrictMode / rapid edits).
      requestIdRef.current++
    }
  }, [enabled, grid, manifest, compiled, activeClient, volumeVersion, optionsKey, variant, runSolve])

  const solve = useCallback(
    (overrideOptions?: Partial<DetailSolveOptions>) => runSolve(overrideOptions, false),
    [runSolve]
  )

  return {
    placements: state.placements,
    chunks: state.chunks,
    solution: state.solution,
    status: state.status,
    progress: state.progress,
    stats: state.stats,
    isPending,
    error: state.error,
    solve
  }
}
