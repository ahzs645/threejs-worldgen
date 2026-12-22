import { jobKind, sharedWorld, type JobHandler, type World } from 'threejs-biomes'
import type { PropPlacement } from 'threejs-props'
import { creekWater, linkCrossings, type Crossing } from './crossings.ts'
import { corridorPylons, corridorRibbons, type CorridorDrawOptions, type CorridorRibbons } from './network-draw.ts'
import {
  buildLandUseArea,
  FARMLAND_JOB,
  farmlandGeometry,
  LAND_USE_JOB,
  type FarmlandJob,
  type LandUseJob
} from './land-use.ts'
import { networkFor, type RegionNetwork } from './network-regions.ts'
import { seedOf, type PopulationInput } from './population-model.ts'

/** Request of {@link NETWORK_JOB}: one region or trunk tile of the settlement network. */
export interface NetworkJob {
  /** Key the world is shared under (`pool.share(key, { options, version })`, see `SharedWorld`). */
  world: string
  /** Population settings (seed, densities, network). */
  population: PopulationInput
  /** `'local'` region or `'trunk'` tile. */
  level: 'local' | 'trunk'
  /** H3 cell of the region or tile. */
  region: string
  /** Also build ribbons, crossings and pylons for the links this region draws (each link is drawn by its `from` end's). */
  draw?: CorridorDrawOptions
}

/** Result of {@link NETWORK_JOB}: the region, plus its ribbons (buffers transferred), crossings and pylons when asked. */
export interface NetworkJobResult extends RegionNetwork {
  /** Ribbons of the links this region draws (with their crossings' bridges, culverts and embankments). */
  ribbons?: CorridorRibbons
  /** Where the links this region draws cross creeks: fords, culverts and bridges, link by link, in order along each. */
  crossings?: Crossing[]
  /** Pylons of the power lines this region draws. */
  pylons?: PropPlacement[]
}

/** Builds one region or trunk tile of the settlement network in a worker (`NetworkRegions`). */
export const NETWORK_JOB = jobKind<NetworkJob, NetworkJobResult>('city.network')

/** Builds a {@link NetworkJob} (what the worker runs; also usable on the main thread). */
export function runNetworkJob(world: World, job: NetworkJob): NetworkJobResult {
  const engine = networkFor(world, job.population)
  const region = job.level === 'local' ? engine.region(job.region) : engine.trunk(job.region)
  if (!job.draw) return region
  const own = new Set(region.settlements.map((s) => s.cell))
  const drawn = region.links.filter((l) => own.has(l.from))
  const frame = engine.grid.frame
  const draw = job.draw
  // Each link's crossings just before it is drawn: both read the same creek tiles, still cached.
  const crossings: Crossing[] = []
  const ribbons = corridorRibbons(
    drawn,
    frame,
    draw,
    (l) => {
      const c = l.type === 'powerline' ? [] : linkCrossings(l, world, frame, draw.surface[l.type], draw.crossings)
      crossings.push(...c)
      return c
    },
    world.options.creeks.enabled ? (x, z) => creekWater(world, frame, x, z) : undefined
  )
  return {
    ...region,
    ribbons,
    crossings,
    pylons: corridorPylons(drawn, world, frame, seedOf(engine.options.seed), draw)
  }
}

/**
 * The handlers `threejs-city/worker` serves on top of `threejs-biomes`' (spread them into your own worker's, and call
 * `setLandUseFactory(landUseFactory)` there so world jobs can rebuild a `SettlementLandUse`).
 */
export const cityJobs: Record<string, JobHandler> = {
  [NETWORK_JOB]: (job: NetworkJob, shared) => {
    const result = runNetworkJob(sharedWorld(shared, job.world), job)
    const r = result.ribbons
    const transfer = r ? [r.position.buffer, r.normal.buffer, r.uv.buffer, r.kind.buffer, r.index.buffer] : []
    return { result, transfer }
  },
  [LAND_USE_JOB]: ({ world, data, x, z }: LandUseJob, shared) => {
    const area = buildLandUseArea(networkFor(sharedWorld(shared, world), data.population), data, x, z)
    return { result: area, transfer: [area.segments.buffer, area.kinds.buffer, area.farms.buffer] }
  },
  [FARMLAND_JOB]: ({ world, x, z, size, look }: FarmlandJob, shared) => {
    const mesh = farmlandGeometry(sharedWorld(shared, world), x * size, z * size, size, look)
    return { result: mesh, transfer: [...Object.values(mesh.attributes).map((a) => a.buffer), mesh.index.buffer] }
  }
}
