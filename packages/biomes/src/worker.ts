/**
 * Web Worker entry for the shared world worker pool: serves terrain chunk builds, cover lattice tiles, creek tiles and planet map bands. Create it with
 * your bundler's worker syntax, make one `WorldWorkers` pool per page and pass it to every system, e.g. with Vite:
 *
 * ```ts
 * import TerrainWorker from 'threejs-biomes/worker?worker'
 * const pool = new WorldWorkers({ createWorker: () => new TerrainWorker() })
 * const terrain = await WorldTerrain.create({ world, camera, scene, pool })
 * ```
 *
 * @module threejs-biomes/worker
 */
import { biomesJobs } from './worker-jobs.ts'
import { serveJobs, type JobPort } from './world-workers.ts'

serveJobs(biomesJobs, self as unknown as JobPort)
