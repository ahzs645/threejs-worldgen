/**
 * {@link GraphGrammarGenerator}: grid-free procedural modeling generator implementing Paul Merrell's
 * example-based graph grammars on top of the package's shared {@link BaseSynthesisGenerator}
 * abstractions (seeded PRNG, weights, pluggable constraints, and `SynthesisPlacement[]` output).
 *
 * Pure TypeScript (zero three.js imports).
 */
import { BaseSynthesisGenerator, type SynthesisResult } from '../core/base.ts'
import { derivePlanarGraph } from './derivation.ts'
import { createArchitecturalExample } from './examples.ts'
import {
  DEFAULT_BUILDING_EXTRUSION_OPTIONS,
  DEFAULT_SYNTHETIC_DECORATION_CATALOG,
  extrudePlanarBuilding,
  graphResultToPlacements
} from './extrude.ts'
import { applyParallelMorph, solveContinuousPositions } from './geometry-solver.ts'
import { buildGraphGrammar } from './grammar-builder.ts'
import { subgraphToPlanarGraph } from './half-edge.ts'
import type {
  ArchitecturalExamplePreset,
  CompiledGraphGrammar,
  DerivationStep,
  EmbeddedPlanarGraph,
  GrammarBuildOptions,
  GraphGrammarOptions,
  GraphGrammarPayload,
  PlanarGraph
} from './types.ts'

/** Default plain-JSON options for {@link GraphGrammarGenerator}. */
export const DEFAULT_GRAPH_GRAMMAR_OPTIONS: GraphGrammarOptions = {
  seed: 1,
  maxSteps: 64,
  maxRestarts: 12,
  targetSteps: 8,
  maxVertices: 32,
  maxFaces: 16,
  minEdgeLength: 3.0,
  maxEdgeLength: 14.0,
  lengthVariation: 0.45,
  parallelMorph: 0,
  minClearance: 1.2,
  maxGeometrySamples: 48,
  curvedEdges: {
    mode: 'none',
    curvature: 0.16,
    segments: 6,
    directionBias: 1
  },
  extrusion: { ...DEFAULT_BUILDING_EXTRUSION_OPTIONS }
}

/**
 * Grid-free procedural synthesis generator based on Merrell's automatically extracted 2D planar
 * graph grammars. Extends {@link BaseSynthesisGenerator} so callers can treat tile-based WFC and
 * grid-free graph grammars uniformly through `solve()`, `set()`, `reset()`, and `placements`.
 */
export class GraphGrammarGenerator extends BaseSynthesisGenerator<GraphGrammarOptions, GraphGrammarPayload> {
  /** Compiled graph grammar extracted automatically from the example graph(s). */
  readonly grammar: CompiledGraphGrammar

  /**
   * Construct a generator from either a pre-compiled {@link CompiledGraphGrammar},
   * one or more example {@link PlanarGraph}s, or a built-in {@link ArchitecturalExamplePreset} name.
   */
  constructor(
    source: CompiledGraphGrammar | PlanarGraph | readonly PlanarGraph[] | ArchitecturalExamplePreset,
    options?: Partial<GraphGrammarOptions>,
    buildOptions?: GrammarBuildOptions
  ) {
    super(DEFAULT_GRAPH_GRAMMAR_OPTIONS, options)
    if (typeof source === 'string') {
      const example = createArchitecturalExample(source)
      this.grammar = buildGraphGrammar(example, buildOptions, source)
    } else if ('startRules' in source && 'primitives' in source) {
      this.grammar = source
    } else {
      this.grammar = buildGraphGrammar(source as PlanarGraph | readonly PlanarGraph[], buildOptions)
    }
  }

  /**
   * Continuously morph an already-solved {@link GraphGrammarPayload} along its null-space basis
   * vectors (parallel edge sliding) without re-deriving the topology, returning updated building
   * massing and `SynthesisPlacement[]` or `null` if the morph causes a self-intersection.
   */
  morph(
    payload: GraphGrammarPayload,
    modeWeights: readonly number[],
    seed = this.options.seed
  ): SynthesisResult<GraphGrammarPayload> | null {
    const startMs = this.nowMs()
    const opts = this.options
    const morphed = applyParallelMorph(payload.embedded, modeWeights, {
      minEdgeLength: opts.minEdgeLength,
      maxEdgeLength: opts.maxEdgeLength,
      minClearance: opts.minClearance,
      curvedEdges: opts.curvedEdges
    })
    if (!morphed) return null

    const building = extrudePlanarBuilding(morphed, seed, opts.extrusion)
    const catalog = opts.decorationCatalog ?? DEFAULT_SYNTHETIC_DECORATION_CATALOG
    const placements = graphResultToPlacements(building, seed, opts.extrusion, catalog)
    return {
      status: 'solved',
      seed,
      stats: {
        elapsedMs: this.nowMs() - startMs,
        steps: payload.derivation.length,
        backtracks: 0,
        restarts: 0,
        seed
      },
      placements,
      payload: {
        ...payload,
        embedded: morphed,
        building
      }
    }
  }

  protected execute(options: GraphGrammarOptions): SynthesisResult<GraphGrammarPayload> {
    const startMs = this.nowMs()
    const maxRestarts = Math.max(1, options.maxRestarts)
    const catalog = options.decorationCatalog ?? DEFAULT_SYNTHETIC_DECORATION_CATALOG

    let totalSteps = 0
    let totalBacktracks = 0
    let lastAttemptSeed = options.seed

    for (let attempt = 0; attempt < maxRestarts; attempt++) {
      const { rng, attemptSeed } = this.createAttemptRng(options.seed, attempt)
      lastAttemptSeed = attemptSeed

      // Gradually taper target steps on late retries so complex rules still converge cleanly.
      const stepScale = attempt < 4 ? 1 : attempt < 8 ? 0.65 : 0.35
      const targetSteps = Math.max(
        1,
        Math.min(
          options.maxSteps > 0 ? options.maxSteps : options.targetSteps,
          Math.round(options.targetSteps * stepScale)
        )
      )

      const derived = derivePlanarGraph(this.grammar, rng, {
        targetSteps,
        maxVertices: options.maxVertices,
        maxFaces: options.maxFaces,
        ruleWeights: options.ruleWeights,
        constraints: options.constraints
      })

      totalSteps += derived.steps.length
      totalBacktracks += derived.rejectedCandidates

      const embedded = solveContinuousPositions(derived.graph, rng, {
        minEdgeLength: options.minEdgeLength,
        maxEdgeLength: options.maxEdgeLength,
        lengthVariation: options.lengthVariation,
        parallelMorph: options.parallelMorph,
        minClearance: options.minClearance,
        maxGeometrySamples: options.maxGeometrySamples,
        curvedEdges: options.curvedEdges
      })

      if (embedded) {
        const building = extrudePlanarBuilding(embedded, attemptSeed, options.extrusion)
        const placements = graphResultToPlacements(building, attemptSeed, options.extrusion, catalog)
        return {
          status: 'solved',
          seed: options.seed,
          stats: {
            elapsedMs: this.nowMs() - startMs,
            steps: totalSteps,
            backtracks: totalBacktracks + Math.max(0, embedded.geometrySamples - 1),
            restarts: attempt,
            seed: attemptSeed
          },
          placements,
          payload: {
            embedded,
            derivation: derived.steps,
            building,
            grammarRuleCount: this.grammar.rules.length,
            primitiveCount: this.grammar.primitives.length
          }
        }
      }

      totalBacktracks += options.maxGeometrySamples
    }

    // Final deterministic fallback: embed the cleanest start axiom rule (guaranteed valid example).
    const fallbackRng = this.createAttemptRng(options.seed, maxRestarts).rng
    const fallbackStart = this.grammar.startRules[0]
    const fallbackGraph = subgraphToPlanarGraph(fallbackStart.rhs, this.grammar.faceStyles)
    const fallbackEmbedded: EmbeddedPlanarGraph | null = solveContinuousPositions(fallbackGraph, fallbackRng, {
      minEdgeLength: Math.min(options.minEdgeLength, 2.0),
      maxEdgeLength: Math.max(options.maxEdgeLength, 24.0),
      lengthVariation: 0.15,
      parallelMorph: 0,
      minClearance: Math.min(options.minClearance, 0.4),
      maxGeometrySamples: Math.max(32, options.maxGeometrySamples),
      curvedEdges: options.curvedEdges
    })

    if (fallbackEmbedded) {
      const building = extrudePlanarBuilding(fallbackEmbedded, lastAttemptSeed, options.extrusion)
      const placements = graphResultToPlacements(building, lastAttemptSeed, options.extrusion, catalog)
      const derivation: DerivationStep[] = [
        {
          stepIndex: 0,
          ruleId: fallbackStart.id,
          vertexCount: fallbackGraph.vertices.length,
          halfEdgeCount: fallbackGraph.halfEdges.length,
          boundedFaceCount: fallbackGraph.faces.filter((f) => !f.isExterior).length
        }
      ]
      return {
        status: 'solved',
        seed: options.seed,
        stats: {
          elapsedMs: this.nowMs() - startMs,
          steps: totalSteps + 1,
          backtracks: totalBacktracks,
          restarts: maxRestarts,
          seed: lastAttemptSeed
        },
        placements,
        payload: {
          embedded: fallbackEmbedded,
          derivation,
          building,
          grammarRuleCount: this.grammar.rules.length,
          primitiveCount: this.grammar.primitives.length
        }
      }
    }

    // Unembeddable constraints / degenerate input.
    return {
      status: 'contradiction',
      seed: options.seed,
      stats: {
        elapsedMs: this.nowMs() - startMs,
        steps: totalSteps,
        backtracks: totalBacktracks,
        restarts: maxRestarts,
        seed: lastAttemptSeed
      },
      placements: [],
      payload: {
        embedded: {
          graph: fallbackGraph,
          nullSpace: {
            edgeCount: 0,
            edges: [],
            dimension: 0,
            basis: [],
            baseLengths: new Float64Array(0),
            maxClosureResidual: Infinity
          },
          edgeLengths: new Float64Array(0),
          morphCoefficients: new Float64Array(0),
          edgeCurves: new Map(),
          geometrySamples: 0,
          bounds2D: [0, 0, 0, 0]
        },
        derivation: [],
        building: {
          volumes: [],
          facadeSegments: [],
          corners: [],
          floorHeight: options.extrusion.floorHeight,
          parapetHeight: options.extrusion.parapetHeight,
          plinthHeight: options.extrusion.plinthHeight
        },
        grammarRuleCount: this.grammar.rules.length,
        primitiveCount: this.grammar.primitives.length
      }
    }
  }
}
