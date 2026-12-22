/**
 * Web Worker entry for the shared world worker pool with settlement networks: serves `threejs-biomes`' jobs (terrain
 * chunks, cover tiles, planet map bands) and `threejs-city`'s (network regions, land use), and rebuilds a page's
 * `SettlementLandUse` for cover jobs. Use it in place of `threejs-biomes/worker`, e.g.
 * with Vite:
 *
 * ```ts
 * import WorldWorker from 'threejs-city/worker?worker'
 * const pool = new WorldWorkers({ createWorker: () => new WorldWorker() })
 * ```
 *
 * @module threejs-city/worker
 */
import { biomesJobs, serveJobs, setLandUseFactory, type JobPort } from 'threejs-biomes'
import { landUseFactory } from './land-use.ts'
import { cityJobs } from './network-jobs.ts'

setLandUseFactory(landUseFactory)
serveJobs({ ...biomesJobs, ...cityJobs }, self as unknown as JobPort)
