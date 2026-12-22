/**
 * Transferable typed-array Web Worker protocol and async solver client with automatic synchronous
 * fallback for Node, tests, and environments without `Worker`.
 *
 * Zero three.js imports.
 */
import type { SynthesisStatus, Vec3 } from '../core/base.ts'
import type { ConfigSetManifest } from './configset.ts'
import {
  VolumeDetailSession,
  compileConfigSet,
  type DetailSolution,
  type DetailSolveOptions,
  type DetailSolveStats
} from './detail-wfc.ts'
import type { MultiBlockPlacement } from './multiblock.ts'
import { VolumeGrid, type VolumeBounds } from './volume-grid.ts'

/** Serializable subset of {@link DetailSolveOptions} safe to post across a Web Worker boundary. */
export type SerializableDetailSolveOptions = Omit<DetailSolveOptions, 'regionRules'> & {
  /** Region rules stripped of non-cloneable function predicates. */
  readonly regionRules?: readonly Omit<NonNullable<DetailSolveOptions['regionRules']>[number], 'predicate'>[]
}

/** Worker message requesting a full or incremental volume solve using transferable typed arrays. */
export interface VolumeWorkerRequest {
  /** Monotonic request identifier. */
  readonly id: number
  /** `'full'` runs a complete solve; `'incremental'` updates `dirtySpotBounds` using previous buffers. */
  readonly kind: 'full' | 'incremental'
  /** Volume-point grid dimensions `[nx, ny, nz]`. */
  readonly dims: Vec3
  /** Volume-point occupancy bytes (`Uint8Array`, transferable). */
  readonly points: Uint8Array
  /** ConfigSet manifest (required on first request or whenever configSet changes). */
  readonly configSet?: ConfigSetManifest
  /** Plain-JSON solve options. */
  readonly options?: SerializableDetailSolveOptions
  /** Required when `kind === 'incremental'`: inclusive dirty spot bounds. */
  readonly dirtySpotBounds?: VolumeBounds
  /** Optional previous solved buffers for stateless incremental worker calls. */
  readonly previousSpotBytes?: Uint8Array
  readonly previousSubtypes?: Int16Array
  readonly previousTransforms?: Uint8Array
  readonly previousReserved?: Uint8Array
  readonly previousMultiBlocks?: readonly MultiBlockPlacement[]
}

/** Worker response carrying transferable solved typed arrays. */
export interface VolumeWorkerResponse {
  /** Matching request identifier. */
  readonly id: number
  /** Solve outcome. */
  readonly status: SynthesisStatus
  /** Spot grid dimensions `[sx, sy, sz]`. */
  readonly spotDims: Vec3
  /** Solved spot configuration bytes (`Uint8Array`, transferable). */
  readonly spotBytes: Uint8Array
  /** Solved subtype global indices (`Int16Array`, transferable). */
  readonly subtypeIndices: Int16Array
  /** Solved world D4 transform IDs (`Uint8Array`, transferable). */
  readonly transformIds: Uint8Array
  /** Multi-block reservation mask (`Uint8Array`, transferable). */
  readonly reservedSpots: Uint8Array
  /** Stamped multi-block placements. */
  readonly multiBlockPlacements: readonly MultiBlockPlacement[]
  /** Solve timing and counters. */
  readonly stats: DetailSolveStats
  /** Error message when an unexpected exception occurred. */
  readonly error?: string
}

/** Minimal Web Worker contract accepted by {@link VolumeSolverClient} (satisfied by browser `Worker` and test mocks). */
export interface WorkerLike {
  onmessage: ((event: { readonly data: VolumeWorkerResponse }) => void) | null
  onerror: ((event: unknown) => void) | null
  postMessage(message: VolumeWorkerRequest, transfer?: Transferable[]): void
  terminate(): void
}

/** Persistent per-worker session state so incremental updates avoid recompiling the configSet. */
export interface VolumeWorkerState {
  configSet: ConfigSetManifest | null
  session: VolumeDetailSession | null
}

/** Create fresh mutable worker state for {@link executeVolumeWorkerRequest}. */
export function createVolumeWorkerState(): VolumeWorkerState {
  return { configSet: null, session: null }
}

/** Strip non-cloneable fields (like predicate functions) from {@link DetailSolveOptions}. */
export function toSerializableDetailOptions(options?: DetailSolveOptions): SerializableDetailSolveOptions {
  if (!options) return {}
  const { regionRules, ...rest } = options
  if (!regionRules) return rest
  return {
    ...rest,
    regionRules: regionRules.map(({ predicate: _predicate, ...plainRule }) => plainRule)
  }
}

/**
 * Execute a {@link VolumeWorkerRequest} synchronously, returning both the {@link VolumeWorkerResponse}
 * and the list of `Transferable` buffers for zero-copy `postMessage`.
 */
export function executeVolumeWorkerRequest(
  req: VolumeWorkerRequest,
  state: VolumeWorkerState
): { readonly response: VolumeWorkerResponse; readonly transfer: Transferable[] } {
  if (req.configSet) {
    state.configSet = req.configSet
  }
  const configSet = state.configSet
  if (!configSet) {
    const empty = new Uint8Array(0)
    return {
      response: {
        id: req.id,
        status: 'contradiction',
        spotDims: [0, 0, 0],
        spotBytes: empty,
        subtypeIndices: new Int16Array(0),
        transformIds: new Uint8Array(0),
        reservedSpots: new Uint8Array(0),
        multiBlockPlacements: [],
        stats: {
          elapsedMs: 0,
          steps: 0,
          backtracks: 0,
          restarts: 0,
          preCollapsedSpots: 0,
          wfcSpots: 0,
          activeChunks: 0,
          multiBlocksPlaced: 0,
          localMarginUsed: 0
        },
        error: 'No configSet provided to volume worker.'
      },
      transfer: []
    }
  }

  const compiled = compileConfigSet(configSet)
  const dimsChanged =
    !state.session ||
    state.session.grid.dims[0] !== req.dims[0] ||
    state.session.grid.dims[1] !== req.dims[1] ||
    state.session.grid.dims[2] !== req.dims[2] ||
    state.session.compiled !== compiled

  let solution: DetailSolution
  if (req.kind === 'incremental' && req.dirtySpotBounds && !dimsChanged && state.session && state.session.solution) {
    const session = state.session
    session.grid.data.set(req.points)
    // Mark only the volume points touching dirtySpotBounds as dirty so ConfigurationLayer stays incremental.
    session.grid.clearDirty()
    const b = req.dirtySpotBounds
    const pMinX = Math.max(0, b.min[0])
    const pMinY = Math.max(0, b.min[1])
    const pMinZ = Math.max(0, b.min[2])
    const pMaxX = Math.min(req.dims[0] - 1, b.max[0] + 1)
    const pMaxY = Math.min(req.dims[1] - 1, b.max[1] + 1)
    const pMaxZ = Math.min(req.dims[2] - 1, b.max[2] + 1)
    // Re-sync the local configuration spots inside dirtySpotBounds directly.
    for (let y = b.min[1]; y <= b.max[1]; y++) {
      for (let z = b.min[2]; z <= b.max[2]; z++) {
        for (let x = b.min[0]; x <= b.max[0]; x++) {
          if (session.configLayer.inBounds(x, y, z)) {
            session.configLayer.spots[session.configLayer.index(x, y, z)] = session.configLayer.computeSpotByte(x, y, z)
          }
        }
      }
    }
    void pMinX
    void pMinY
    void pMinZ
    void pMaxX
    void pMaxY
    void pMaxZ
    if (req.options) session.setOptions(req.options)
    solution = session.solveIncremental(req.dirtySpotBounds).solution
  } else if (
    req.kind === 'incremental' &&
    req.dirtySpotBounds &&
    req.previousSpotBytes &&
    req.previousSubtypes &&
    req.previousTransforms &&
    req.previousReserved
  ) {
    const grid = new VolumeGrid(req.dims, new Uint8Array(req.points))
    const session = new VolumeDetailSession(grid, compiled, req.options)
    session.adoptSolution({
      spotDims: session.configLayer.spotDims,
      spotBytes: req.previousSpotBytes,
      subtypeIndices: req.previousSubtypes,
      transformIds: req.previousTransforms,
      reservedSpots: req.previousReserved,
      multiBlockPlacements: req.previousMultiBlocks ?? [],
      status: 'solved',
      stats: {
        elapsedMs: 0,
        steps: 0,
        backtracks: 0,
        restarts: 0,
        preCollapsedSpots: 0,
        wfcSpots: 0,
        activeChunks: 0,
        multiBlocksPlaced: req.previousMultiBlocks?.length ?? 0,
        localMarginUsed: 0
      }
    })
    const b = req.dirtySpotBounds
    for (let y = b.min[1]; y <= b.max[1]; y++) {
      for (let z = b.min[2]; z <= b.max[2]; z++) {
        for (let x = b.min[0]; x <= b.max[0]; x++) {
          if (session.configLayer.inBounds(x, y, z)) {
            session.configLayer.spots[session.configLayer.index(x, y, z)] = session.configLayer.computeSpotByte(x, y, z)
          }
        }
      }
    }
    solution = session.solveIncremental(req.dirtySpotBounds).solution
    state.session = session
  } else {
    const grid = new VolumeGrid(req.dims, new Uint8Array(req.points))
    const session = new VolumeDetailSession(grid, compiled, req.options)
    solution = session.solveFull()
    state.session = session
  }

  // Clone into dedicated transferable buffers so worker's internal session buffers remain intact.
  const spotBytes = new Uint8Array(solution.spotBytes)
  const subtypeIndices = new Int16Array(solution.subtypeIndices)
  const transformIds = new Uint8Array(solution.transformIds)
  const reservedSpots = new Uint8Array(solution.reservedSpots)

  const response: VolumeWorkerResponse = {
    id: req.id,
    status: solution.status,
    spotDims: solution.spotDims,
    spotBytes,
    subtypeIndices,
    transformIds,
    reservedSpots,
    multiBlockPlacements: solution.multiBlockPlacements,
    stats: solution.stats
  }

  return {
    response,
    transfer: [spotBytes.buffer, subtypeIndices.buffer, transformIds.buffer, reservedSpots.buffer]
  }
}

/** Convert a {@link VolumeWorkerResponse} back into a {@link DetailSolution}. */
export function workerResponseToSolution(res: VolumeWorkerResponse): DetailSolution {
  return {
    spotDims: res.spotDims,
    spotBytes: res.spotBytes,
    subtypeIndices: res.subtypeIndices,
    transformIds: res.transformIds,
    reservedSpots: res.reservedSpots,
    multiBlockPlacements: res.multiBlockPlacements,
    status: res.status,
    stats: res.stats
  }
}

/** Options for {@link VolumeSolverClient}. */
export interface VolumeSolverClientOptions {
  /** Optional Web Worker factory or instance; when omitted in browsers with `Worker`, uses sync unless `createWorker` is provided. */
  readonly createWorker?: () => WorkerLike
  /** Explicit pre-created worker instance. */
  readonly worker?: WorkerLike
  /** Force synchronous fallback even when a worker is available (default `false`). */
  readonly forceSync?: boolean
}

/**
 * Async volume detail solver client that dispatches solves over a Web Worker using transferable
 * typed arrays when available, and seamlessly falls back to synchronous in-process execution in
 * Node, tests, or environments without Web Workers.
 */
export class VolumeSolverClient {
  private worker: WorkerLike | null = null
  private readonly syncState: VolumeWorkerState = createVolumeWorkerState()
  private nextId = 1
  private lastSentConfigSet: ConfigSetManifest | null = null
  private pending = new Map<number, { resolve: (sol: DetailSolution) => void; reject: (err: unknown) => void }>()
  private isDisposed = false

  /** Create a solver client using `options.worker` / `options.createWorker`, or sync fallback if absent/unsupported. */
  constructor(options: VolumeSolverClientOptions = {}) {
    if (!options.forceSync) {
      if (options.worker) {
        this.attachWorker(options.worker)
      } else if (options.createWorker && typeof Worker !== 'undefined') {
        try {
          this.attachWorker(options.createWorker())
        } catch {
          this.worker = null
        }
      }
    }
  }

  /** Whether this client is actively dispatching to a Web Worker (`false` means sync fallback). */
  get usesWorker(): boolean {
    return this.worker !== null
  }

  /** Whether {@link dispose} has been called. */
  get disposed(): boolean {
    return this.isDisposed
  }

  private attachWorker(worker: WorkerLike): void {
    this.worker = worker
    worker.onmessage = (event) => {
      const res = event.data
      const entry = this.pending.get(res.id)
      if (!entry) return
      this.pending.delete(res.id)
      if (res.error) {
        entry.reject(new Error(res.error))
      } else {
        entry.resolve(workerResponseToSolution(res))
      }
    }
    worker.onerror = (err) => {
      for (const entry of this.pending.values()) {
        entry.reject(err instanceof Error ? err : new Error(String(err)))
      }
      this.pending.clear()
    }
  }

  /** Run a full solve asynchronously (via Worker if active, or synchronous fallback). */
  async solve(grid: VolumeGrid, configSet: ConfigSetManifest, options?: DetailSolveOptions): Promise<DetailSolution> {
    if (this.isDisposed) throw new Error('VolumeSolverClient has been disposed.')
    const id = this.nextId++
    const pointsCopy = new Uint8Array(grid.data)
    const sendConfig = this.lastSentConfigSet !== configSet ? configSet : undefined
    this.lastSentConfigSet = configSet

    const req: VolumeWorkerRequest = {
      id,
      kind: 'full',
      dims: grid.dims,
      points: pointsCopy,
      configSet: sendConfig,
      options: toSerializableDetailOptions(options)
    }

    if (!this.worker) {
      const { response } = executeVolumeWorkerRequest(req, this.syncState)
      return workerResponseToSolution(response)
    }

    return new Promise<DetailSolution>((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.worker!.postMessage(req, [pointsCopy.buffer])
    })
  }

  /** Run an incremental local re-solve asynchronously (via Worker if active, or synchronous fallback). */
  async solveIncremental(
    grid: VolumeGrid,
    configSet: ConfigSetManifest,
    dirtySpotBounds: VolumeBounds,
    options?: DetailSolveOptions
  ): Promise<DetailSolution> {
    if (this.isDisposed) throw new Error('VolumeSolverClient has been disposed.')
    const id = this.nextId++
    const pointsCopy = new Uint8Array(grid.data)
    const sendConfig = this.lastSentConfigSet !== configSet ? configSet : undefined
    this.lastSentConfigSet = configSet

    const req: VolumeWorkerRequest = {
      id,
      kind: 'incremental',
      dims: grid.dims,
      points: pointsCopy,
      configSet: sendConfig,
      options: toSerializableDetailOptions(options),
      dirtySpotBounds
    }

    if (!this.worker) {
      const { response } = executeVolumeWorkerRequest(req, this.syncState)
      return workerResponseToSolution(response)
    }

    return new Promise<DetailSolution>((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.worker!.postMessage(req, [pointsCopy.buffer])
    })
  }

  /** Synchronous convenience wrapper (always executes in-process; ideal for Node & deterministic tests). */
  solveSync(grid: VolumeGrid, configSet: ConfigSetManifest, options?: DetailSolveOptions): DetailSolution {
    const id = this.nextId++
    const req: VolumeWorkerRequest = {
      id,
      kind: 'full',
      dims: grid.dims,
      points: new Uint8Array(grid.data),
      configSet,
      options: toSerializableDetailOptions(options)
    }
    const { response } = executeVolumeWorkerRequest(req, this.syncState)
    return workerResponseToSolution(response)
  }

  /** Terminate any owned Web Worker and reject in-flight requests (idempotent). */
  dispose(): void {
    if (this.isDisposed) return
    this.isDisposed = true
    if (this.worker) {
      this.worker.onmessage = null
      this.worker.onerror = null
      this.worker.terminate()
      this.worker = null
    }
    for (const entry of this.pending.values()) {
      entry.reject(new Error('VolumeSolverClient disposed while request was pending.'))
    }
    this.pending.clear()
  }
}
