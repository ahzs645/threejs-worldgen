import type { HeightFn, VoxelOptions } from 'threejs-heightfield'
import {
  buildTileHeights,
  type DensityFn,
  groupSeed,
  type PlacementRules,
  placeTile,
  type RuleSpec
} from './placement.ts'

/** Builds a rule's function from its {@link RuleSpec} parameters and the values shared with this thread. */
export type ScatterRule<F> = (params: any, shared: ReadonlyMap<string, unknown>) => F

/**
 * Named rules that turn {@link RuleSpec}s into functions: layer densities and the terrain height. Give the same set to
 * `Scatter` (`rules`) and to the worker (`scatterJobs(rules)`), so both build the same tiles.
 */
export interface ScatterRules {
  density?: Record<string, ScatterRule<DensityFn>>
  height?: Record<string, ScatterRule<HeightFn>>
}

/** The function a rule spec names. */
export function resolveRule<F>(
  rules: Record<string, ScatterRule<F>> | undefined,
  spec: RuleSpec,
  shared: ReadonlyMap<string, unknown>
): F {
  const rule = rules?.[spec.rule]
  if (!rule) throw new Error(`threejs-scatter: no rule '${spec.rule}'`)
  return rule(spec.params, shared)
}

/** `layers` with every density rule spec replaced by its function. */
export function resolveDensities<L extends PlacementRules>(
  layers: readonly L[],
  rules: ScatterRules | null,
  shared: ReadonlyMap<string, unknown>
): L[] {
  return layers.map((l) =>
    typeof l.density === 'object' ? { ...l, density: resolveRule(rules?.density, l.density, shared) } : l
  )
}

/** Request of {@link SCATTER_TILE_JOB}: every pending layer group of one tile. */
export interface ScatterTileJob {
  x0: number
  z0: number
  size: number
  seed: number
  /** Terrain height rule (`ScatterRules.height`). */
  terrain: RuleSpec
  voxel: VoxelOptions
  /** Height lattice cells per side (0 = exact heights only) and its smoothness threshold (metres). */
  heightCells: number
  maxDeviation: number
  /** Layer groups by key, each with its placement rules (densities as numbers or rule specs). */
  groups: { key: string; layers: PlacementRules[] }[]
}

/** Builds one tile's layer groups in a worker: per group, per layer, its instances (`INSTANCE_STRIDE` floats each). */
export const SCATTER_TILE_JOB = 'scatter.tile'

/** What {@link SCATTER_TILE_JOB} computes, on any thread: the same instances `Scatter` would place itself. */
export function buildScatterTile(
  job: ScatterTileJob,
  rules: ScatterRules,
  shared: ReadonlyMap<string, unknown>
): Float32Array[][] {
  const height = resolveRule(rules.height, job.terrain, shared)
  const { x0, z0, size } = job
  // Fixed instances take the exact height: a tile of nothing else needs no lattice.
  const scattered = job.groups.some((g) => g.layers.some((l) => !l.instances))
  const heights =
    scattered && job.heightCells > 0 ? buildTileHeights(x0, z0, size, height, job.heightCells, job.maxDeviation) : null
  return job.groups.map((g) =>
    placeTile(
      resolveDensities(g.layers, rules, shared),
      x0,
      z0,
      size,
      groupSeed(job.seed, g.key),
      height,
      job.voxel,
      heights
    )
  )
}

/**
 * Job handlers for the world worker pool (`threejs-biomes` `serveJobs`): spread them into your worker's handlers,
 * e.g. `serveJobs({ ...biomesJobs, ...scatterJobs(rules) }, self)`.
 */
export function scatterJobs(rules: ScatterRules) {
  return {
    [SCATTER_TILE_JOB]: (job: ScatterTileJob, shared: ReadonlyMap<string, unknown>) => {
      const result = buildScatterTile(job, rules, shared)
      return { result, transfer: result.flat().map((a) => a.buffer as ArrayBuffer) }
    }
  }
}

/** What `Scatter` needs of a worker pool (`threejs-biomes` `WorldWorkers` fits). */
export interface ScatterPool {
  run(kind: string, request: ScatterTileJob, options: { key: string; priority: number }): Promise<Float32Array[][]>
  cancel(key: string): boolean
}
