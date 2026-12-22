/**
 * Shared synthesis base abstractions designed for both tile-based 3D Wave Function Collapse
 * and future grid-free generators (such as Merrell's example-based graph grammars).
 *
 * Zero three.js imports: all types here are pure data and math primitives.
 */
import { createRng, hashSeed, type SeededRng } from './rng.ts'

/** Readonly 3-component vector `[x, y, z]` in right-handed three.js / glTF metres (+Y up). */
export type Vec3 = readonly [number, number, number]

/**
 * Classification of a reusable mesh primitive in an {@link AssetCatalog}.
 * Grid WFC uses `'tile'`; grid-free graph grammars can also register edge, face, corner and prop details.
 */
export type AssetKind = 'tile' | 'edge-detail' | 'face-detail' | 'corner-detail' | 'prop'

/** Axis-aligned bounding box in an asset's local space (metres). */
export interface AssetBounds {
  /** Minimum corner `[x, y, z]`. */
  readonly min: Vec3
  /** Maximum corner `[x, y, z]`. */
  readonly max: Vec3
}

/**
 * Shared base descriptor for any loadable or procedural primitive asset.
 * Both WFC tile definitions (`TileDefinition`) and graph-grammar decorative primitives extend this shape.
 */
export interface PrimitiveAsset {
  /** Unique identifier within its catalog or tileset. */
  readonly id: string
  /** Relative GLB/glTF asset path, or `null` for an empty/non-rendered primitive (such as `air`). */
  readonly mesh: string | null
  /** Relative sampling weight (positive finite number, defaults to `1.0`). */
  readonly weight?: number
  /** Free-form semantic tags used by solver constraints and decorators. */
  readonly tags?: readonly string[]
  /** Optional role hint for downstream renderers and graph-grammar edge/face decorators. */
  readonly kind?: AssetKind
  /** Optional local-space bounding box (metres). */
  readonly bounds?: AssetBounds
}

/**
 * Generic collection of primitive assets that the three.js {@link AssetLibrary} loader and instanced
 * renderer can consume regardless of whether placements came from a grid or a graph grammar.
 */
export interface AssetCatalog<TAsset extends PrimitiveAsset = PrimitiveAsset> {
  /** Human-readable catalog name. */
  readonly name: string
  /** Schema version integer. */
  readonly version: number
  /** Ordered list of primitive assets in this catalog. */
  readonly assets: readonly TAsset[]
}

/** Outcome of a procedural synthesis run. */
export type SynthesisStatus = 'solved' | 'contradiction' | 'budget-exceeded'

/** Execution telemetry returned alongside every {@link SynthesisResult}. */
export interface SynthesisStats {
  /** Wall-clock solve duration in milliseconds. */
  readonly elapsedMs: number
  /** Number of collapse / derivation steps executed. */
  readonly steps: number
  /** Number of chronological backtracks or rejected derivation steps. */
  readonly backtracks: number
  /** Number of full restarts performed before terminating. */
  readonly restarts: number
  /** Seed that produced the final attempt. */
  readonly seed: number
}

/**
 * Generator-agnostic 3D placement emitted by any synthesis algorithm.
 * Grid WFC emits orthogonal cell centers with quarter-turn Y rotations;
 * graph grammars emit continuous positions, arbitrary edge/face orientations and optional edge-fit scaling.
 */
export interface SynthesisPlacement {
  /** Identifier of the {@link PrimitiveAsset} to instance. */
  readonly assetId: string
  /** World-space translation `[x, y, z]` in metres. */
  readonly position: Vec3
  /** World-space Euler XYZ rotation `[rx, ry, rz]` in radians. */
  readonly rotation: Vec3
  /** Optional non-uniform scale `[sx, sy, sz]` (defaults to `[1, 1, 1]`). */
  readonly scale?: Vec3
  /** Optional tags propagated from the asset or generator context. */
  readonly tags?: readonly string[]
  /** Optional structured metadata (e.g. cell indices or graph edge/face IDs). */
  readonly meta?: Readonly<Record<string, number | string>>
}

/**
 * Unified result envelope returned by every {@link SynthesisGenerator}.
 * `placements` feeds the shared instanced three.js renderer directly; `payload` carries the
 * generator-specific representation (e.g. `WFCGridResult` or a derived half-edge graph).
 */
export interface SynthesisResult<TPayload = unknown> {
  /** Whether synthesis succeeded, hit an unrecoverable contradiction, or exhausted its budget. */
  readonly status: SynthesisStatus
  /** Base seed passed into the solve call. */
  readonly seed: number
  /** Timing and search counters. */
  readonly stats: SynthesisStats
  /** Render-ready placements in world coordinates (empty primitives such as `air` omitted by default). */
  readonly placements: readonly SynthesisPlacement[]
  /** Generator-specific structured output. */
  readonly payload: TPayload
}

/**
 * Pluggable constraint interface shared across generators.
 * Each generator exposes its own typed `TContext` (grid domain mutator for WFC, graph/loop validator for grammars).
 */
export interface SynthesisConstraint<TContext> {
  /** Descriptive constraint name for diagnostics. */
  readonly name: string
  /** Apply the constraint to `context`; return `false` if it immediately produces a contradiction. */
  apply(context: TContext): boolean
}

/** Base parametric options common to every synthesis generator. Plain JSON. */
export interface BaseSynthesisOptions {
  /** Deterministic seed controlling all random decisions. */
  seed: number
  /** Maximum collapse / derivation steps (`0` lets the generator compute a size-proportional default). */
  maxSteps: number
  /** Maximum number of full attempt restarts on contradiction or rejection. */
  maxRestarts: number
}

/**
 * Common contract implemented by every synchronous synthesis generator in this package
 * (`WaveFunctionCollapseSolver` and future `GraphGrammarGenerator`).
 */
export interface SynthesisGenerator<TOptions extends BaseSynthesisOptions, TPayload> {
  /** Current effective options snapshot. */
  readonly options: Readonly<TOptions>
  /** Merge a partial set of options into the current configuration. */
  set(partial: Partial<TOptions>): this
  /** Reset options to defaults overlaid with `options`. */
  reset(options?: Partial<TOptions>): this
  /** Execute synthesis with optional one-shot overrides and return a {@link SynthesisResult}. */
  solve(override?: Partial<TOptions>): SynthesisResult<TPayload>
}

/**
 * Abstract base class providing parametric option management (`set` / `reset`), deterministic attempt
 * seed derivation and wall-clock timing for concrete synthesis generators.
 */
export abstract class BaseSynthesisGenerator<TOptions extends BaseSynthesisOptions, TPayload>
  implements SynthesisGenerator<TOptions, TPayload>
{
  private readonly defaultOptions: TOptions
  private currentOptions: TOptions

  /** Initialize the generator with its immutable default options and optional initial overrides. */
  constructor(defaults: TOptions, initial?: Partial<TOptions>) {
    this.defaultOptions = { ...defaults }
    this.currentOptions = initial ? { ...defaults, ...initial } : { ...defaults }
  }

  /** Current effective options (readonly view). */
  get options(): Readonly<TOptions> {
    return this.currentOptions
  }

  /** Merge a partial update into the generator's options. */
  set(partial: Partial<TOptions>): this {
    this.currentOptions = { ...this.currentOptions, ...partial }
    return this
  }

  /** Reset options back to defaults, optionally applying `options` on top. */
  reset(options?: Partial<TOptions>): this {
    this.currentOptions = options ? { ...this.defaultOptions, ...options } : { ...this.defaultOptions }
    return this
  }

  /** Derive a deterministic PRNG for a given base seed and attempt index. */
  protected createAttemptRng(
    seed: number,
    attempt: number
  ): {
    /** Seeded PRNG for this attempt. */
    readonly rng: SeededRng
    /** Concrete 32-bit seed used to initialize `rng`. */
    readonly attemptSeed: number
  } {
    const attemptSeed = attempt === 0 ? seed | 0 : hashSeed(seed, attempt, 0x517cc1b7)
    return { rng: createRng(attemptSeed), attemptSeed }
  }

  /** High-resolution monotonic timestamp in milliseconds. */
  protected nowMs(): number {
    return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()
  }

  /** Execute synthesis using current options merged with optional one-shot overrides. */
  solve(override?: Partial<TOptions>): SynthesisResult<TPayload> {
    const effective = override ? ({ ...this.currentOptions, ...override } as TOptions) : this.currentOptions
    return this.execute(effective)
  }

  /** Concrete generator implementation invoked by {@link solve}. */
  protected abstract execute(options: TOptions): SynthesisResult<TPayload>
}
