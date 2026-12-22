import { buildChunk, type ChunkData, type ChunkKey, type ChunkSettings } from './chunk.ts'
import { buildCoverTile, COVER_JOB, landUseFrom, type CoverJob } from './cover.ts'
import { buildCreekTile, CREEK_JOB, creekTileBuffers, type CreekJob } from './creeks.ts'
import { bakePlanetMapRows, PLANET_ROWS_JOB, type PlanetRowsJob } from './planet-maps.ts'
import { World } from './world.ts'
import { jobKind, type JobHandler } from './world-workers.ts'

/** What chunk, cover and creek jobs read their world from: share it with `pool.share(key, { options, version })`. */
export interface SharedWorld {
  options: World['options']
  version: number
  /** `world.landUse.data`: the worker rebuilds the land use from it (see `setLandUseFactory`). */
  landUse?: unknown
}

/** Request of {@link CHUNK_JOB}: one terrain chunk of the world shared under `world`. */
export interface ChunkJob {
  world: string
  key: ChunkKey
  settings: ChunkSettings
}

/** Result of {@link CHUNK_JOB}: the chunk, with `index` replaced by whether it is flipped (both sides cache indices). */
export type ChunkJobResult = Omit<ChunkData, 'index'> & { index: boolean }

/** Builds one terrain chunk in a worker (`buildChunk`); its buffers come back transferred. */
export const CHUNK_JOB = jobKind<ChunkJob, ChunkJobResult>('biomes.chunk')

// One World per shared settings object; replacing or deleting the share lets the old one be collected.
const worlds = new WeakMap<object, World>()

/** The world shared under `key` (see {@link SharedWorld}), one `World` per shared settings object. For job handlers. */
export function sharedWorld(shared: ReadonlyMap<string, unknown>, key: string): World {
  const s = shared.get(key) as SharedWorld | undefined
  if (!s) throw new Error(`threejs-biomes: no world shared under '${key}'`)
  let world = worlds.get(s)
  if (!world) {
    world = new World(s.options)
    world.version = s.version
    if (s.landUse !== undefined) world.landUse = landUseFrom(world, s.landUse)
    worlds.set(s, world)
  }
  return world
}

/** The handlers `threejs-biomes/worker` serves; spread them into your own worker's `serveJobs` to add more kinds. */
export const biomesJobs: Record<string, JobHandler> = {
  [CHUNK_JOB]: ({ world, key, settings }: ChunkJob, shared) => {
    const data = buildChunk(sharedWorld(shared, world), key, settings)
    // chunkIndex(n, false) starts with triangle (0, n, 1); the flipped version with (0, 1, n).
    const result: ChunkJobResult = { ...data, index: data.index[1] < data.index[2] }
    const transfer = [
      data.positions,
      data.morph,
      data.normals,
      data.colors,
      data.climate,
      data.biomeColors,
      data.floor,
      data.canopy
    ]
    return { result, transfer: transfer.map((a) => a.buffer) }
  },
  [COVER_JOB]: ({ world, level, x, z }: CoverJob, shared) => {
    const cover = buildCoverTile(sharedWorld(shared, world), level, x, z)
    return { result: cover, transfer: [cover.buffer] }
  },
  [CREEK_JOB]: ({ world, x, z }: CreekJob, shared) => {
    const tile = buildCreekTile(sharedWorld(shared, world), x, z)
    return { result: tile, transfer: creekTileBuffers(tile) }
  },
  [PLANET_ROWS_JOB]: ({ options, width, height, rows }: PlanetRowsJob) => {
    const out = bakePlanetMapRows(new World(options), { width, height }, rows[0], rows[1])
    return { result: out, transfer: [out.albedo.buffer, out.surfaceMask.buffer] }
  }
}
