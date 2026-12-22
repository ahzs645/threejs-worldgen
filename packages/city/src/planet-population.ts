import { cellArea, cellToChildren, cellToLatLng, getRes0Cells, UNITS } from 'h3-js'
import {
  ClampToEdgeWrapping,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  RGBAFormat,
  RepeatWrapping,
  SRGBColorSpace
} from 'three/webgpu'
import { clamp, createSample, hash01, lerp, mulberry32, seedOf, smoothstep, type World } from 'threejs-biomes'

/** Settlement hierarchy tier on a spherical planet. */
export type PlanetSettlementTier = 'metropolis' | 'city' | 'town' | 'village'

/** A settled place on a planetary sphere, sized to realistic angular orbital scale. */
export interface PlanetSettlement {
  /** Unique numeric identifier within the generated population. */
  id: number
  /** Settlement hierarchy tier. */
  tier: PlanetSettlementTier
  /** Latitude in degrees (`−90…+90`). */
  lat: number
  /** Longitude in degrees (`−180…+180`). */
  lon: number
  /** Simulated population. */
  population: number
  /** Angular urban footprint radius in radians (`~0.0005…0.0075`). */
  radiusRad: number
  /** Relative night-light emission strength (`0.2…1.8`). */
  intensity: number
}

/** A land-only transport/settlement corridor connecting nearby cities. */
export interface PlanetCorridor {
  /** Waypoints as `[latDeg, lonDeg]` ordered along land. */
  points: [number, number][]
  /** Emission strength of corridor highway lighting. */
  intensity: number
}

/** Output of {@link generatePlanetPopulation}. */
export interface PlanetPopulationResult {
  /** Placed settlements ordered from largest to smallest. */
  settlements: PlanetSettlement[]
  /** Land-only corridors linking nearby settlements. */
  corridors: PlanetCorridor[]
  /** Sum of settlement populations. */
  totalPopulation: number
}

/** Options for {@link generatePlanetPopulation}. */
export interface PlanetPopulationOptions {
  /** Seed (defaults to `world.options.seed`). */
  seed?: number | string
  /** Multiplier on settlement count (`0…2`, default `1`). */
  density?: number
  /** Upper bound on placed settlements (default `420`). */
  maxSettlements?: number
  /** Enable inter-city highway corridors (default `true`). */
  corridors?: boolean
  /** H3 aperture resolution scanned globally (`1` or `2`, default `2`). */
  resolution?: number
}

const DEG = Math.PI / 180

function latLonToDir(latDeg: number, lonDeg: number): [number, number, number] {
  const lat = latDeg * DEG
  const lon = lonDeg * DEG
  const cl = Math.cos(lat)
  return [cl * Math.sin(lon), Math.sin(lat), cl * Math.cos(lon)]
}

function dirToLatLon(x: number, y: number, z: number): [number, number] {
  const l = Math.hypot(x, y, z) || 1
  const nx = x / l
  const ny = clamp(y / l, -1, 1)
  const nz = z / l
  return [Math.asin(ny) / DEG, Math.atan2(nx, nz) / DEG]
}

function greatCircleAngle(a: [number, number, number], b: [number, number, number]): number {
  const d = clamp(a[0] * b[0] + a[1] * b[1] + a[2] * b[2], -1, 1)
  return Math.acos(d)
}

function wrapLonDeg(lon: number): number {
  let w = ((((lon + 180) % 360) + 360) % 360) - 180
  if (w === -180 && lon > 0) w = 180
  return w
}

interface ScoredCandidate {
  lat: number
  lon: number
  dir: [number, number, number]
  score: number
  coastal: number
  areaKm2: number
}

interface PlanetPopContext {
  readonly world: World
  readonly R: number
  readonly sea: number
  readonly seed: number
  readonly maxSettlements: number
  readonly buildCorridors: boolean
  readonly maxElevation: number
  readonly scale: number
  readonly density: number
  readonly rng: () => number
  readonly sample: ReturnType<typeof createSample>
  readonly candidates: ScoredCandidate[]
  readonly res: number
  readonly roots: readonly string[]
}

function createPlanetPopContext(world: World, options: PlanetPopulationOptions): PlanetPopContext {
  const seed = seedOf(options.seed ?? world.options.seed)
  const rng = mulberry32(seed + 9173)
  const density = clamp(options.density ?? 1, 0.05, 3)
  const maxSettlements = Math.max(12, Math.round((options.maxSettlements ?? 750) * density))
  const buildCorridors = options.corridors ?? true
  const res = options.resolution === 1 ? 1 : 2

  const R = Math.max(100, world.options.radius)
  const sea = world.options.seaLevel
  const scale = R / 60_000
  const maxElevation = sea + 1600 * scale
  const sample = createSample()
  const candidates: ScoredCandidate[] = []
  const roots = getRes0Cells()

  return {
    world,
    R,
    sea,
    seed,
    maxSettlements,
    buildCorridors,
    maxElevation,
    scale,
    density,
    rng,
    sample,
    candidates,
    res,
    roots
  }
}

function scanPlanetRootCell(ctx: PlanetPopContext, root: string): void {
  const { world, R, sea, maxElevation, scale, rng, sample, candidates, res } = ctx
  const cells = cellToChildren(root, res)
  for (const cell of cells) {
    const [lat, lon] = cellToLatLng(cell)
    const dir = latLonToDir(lat, lon)
    world.sampleAt(dir[0] * R, dir[1] * R, dir[2] * R, sample)
    if (sample.elevation <= sea + 0.5) continue
    if (sample.temperature < -6) continue
    if (sample.elevation > maxElevation || sample.mountain > 0.65) continue

    // Deserts stay nearly uninhabited unless situated on a coast or river oasis.
    const aridPenalty = smoothstep(0.08, 0.28, sample.moisture + sample.valley * 0.4 + sample.river * 0.5)
    if (aridPenalty < 0.08) continue

    const thermal = Math.exp(-(((sample.temperature - 16) / 13) ** 2))
    const moisture = smoothstep(0.08, 0.34, sample.moisture) * smoothstep(1.0, 0.78, sample.moisture)
    const coastal =
      smoothstep(0.22, 0.0, sample.continentalness) * smoothstep(260 * scale, 5 * scale, sample.elevation - sea)
    const valley = sample.valley * 0.85 + sample.river * 0.55
    const lowland = smoothstep(950 * scale, 15 * scale, sample.elevation - sea)
    const flatBonus = 0.4 + 0.6 * sample.erosion
    const regionalFactor = 0.55 + 0.9 * rng()

    const habitability =
      (thermal * (0.45 + 0.55 * moisture) * lowland * flatBonus * aridPenalty + coastal * 0.85 + valley * 0.75) *
      regionalFactor

    if (habitability < 0.2) continue
    candidates.push({
      lat,
      lon: wrapLonDeg(lon),
      dir,
      score: habitability,
      coastal,
      areaKm2: cellArea(cell, UNITS.km2)
    })
  }
}

function finishPlanetPopulation(ctx: PlanetPopContext): PlanetPopulationResult {
  const { world, R, sea, seed, maxSettlements, buildCorridors, maxElevation, scale, density, rng, sample, candidates } =
    ctx
  candidates.sort((a, b) => b.score - a.score)

  const settlements: PlanetSettlement[] = []
  const dirs: [number, number, number][] = []
  let nextId = 1

  const canPlace = (dir: [number, number, number], minSep: number): boolean => {
    for (let i = 0; i < dirs.length; i++) {
      if (greatCircleAngle(dir, dirs[i]) < minSep) return false
    }
    return true
  }

  const metroCap = Math.max(6, Math.min(36, Math.round(22 * density)))
  const cityCap = Math.max(18, Math.min(140, Math.round(85 * density)))
  const townCap = Math.max(48, Math.min(280, Math.round(210 * density)))

  // Tier 1: Metropolises (well separated globally, preferring coastal harbors & river deltas).
  for (const c of candidates) {
    if (settlements.length >= metroCap || settlements.length >= maxSettlements) break
    if (!canPlace(c.dir, 0.18)) continue
    const pop = Math.round(1_400_000 * (0.7 + c.score * 0.5 + 0.4 * c.coastal) * (0.85 + 0.3 * rng()))
    settlements.push({
      id: nextId++,
      tier: 'metropolis',
      lat: c.lat,
      lon: c.lon,
      population: pop,
      radiusRad: 0.0029 + 0.0016 * clamp(c.score * 0.6, 0, 1) * rng(),
      intensity: 1.35 + 0.5 * rng()
    })
    dirs.push(c.dir)
  }

  // Tier 2: Regional cities.
  for (const c of candidates) {
    if (settlements.length >= metroCap + cityCap || settlements.length >= maxSettlements) break
    if (!canPlace(c.dir, 0.072)) continue
    const pop = Math.round(280_000 * (0.6 + c.score * 0.55) * (0.75 + 0.5 * rng()))
    settlements.push({
      id: nextId++,
      tier: 'city',
      lat: c.lat,
      lon: c.lon,
      population: pop,
      radiusRad: 0.0016 + 0.0012 * rng(),
      intensity: 0.95 + 0.38 * rng()
    })
    dirs.push(c.dir)
  }

  // Satellite suburbs/towns & villages around metropolises and cities (strictly verified on dry land).
  const hubs = [...settlements]
  for (const hub of hubs) {
    if (settlements.length >= maxSettlements) break
    const subCount = hub.tier === 'metropolis' ? 4 + Math.floor(rng() * 4) : 2 + Math.floor(rng() * 3)
    const hubDir = latLonToDir(hub.lat, hub.lon)
    for (let k = 0; k < subCount && settlements.length < maxSettlements; k++) {
      const ang = (k / subCount) * Math.PI * 2 + (rng() - 0.5) * 0.9
      const distRad = (hub.tier === 'metropolis' ? 0.011 : 0.008) + rng() * 0.028
      const cosLat = Math.max(0.2, Math.cos(hub.lat * DEG))
      const dLat = (Math.sin(ang) * distRad) / DEG
      const dLon = (Math.cos(ang) * distRad) / (DEG * cosLat)
      const sLat = clamp(hub.lat + dLat, -86, 86)
      const sLon = wrapLonDeg(hub.lon + dLon)
      const sDir = latLonToDir(sLat, sLon)
      world.sampleAt(sDir[0] * R, sDir[1] * R, sDir[2] * R, sample)
      if (sample.elevation <= sea + 0.5 || sample.temperature < -6 || sample.elevation > maxElevation) continue
      if (greatCircleAngle(hubDir, sDir) < hub.radiusRad * 1.4) continue
      const isTown = k < 2 && hub.tier === 'metropolis'
      settlements.push({
        id: nextId++,
        tier: isTown ? 'town' : 'village',
        lat: sLat,
        lon: sLon,
        population: isTown ? Math.round(35_000 + rng() * 45_000) : Math.round(4000 + rng() * 14_000),
        radiusRad: isTown ? 0.0012 + 0.0007 * rng() : 0.00055 + 0.0004 * rng(),
        intensity: isTown ? 0.65 + 0.25 * rng() : 0.35 + 0.25 * rng()
      })
      dirs.push(sDir)
    }
  }

  // Tier 3 & 4: Independent market towns & rural villages across remaining habitable cells.
  for (const c of candidates) {
    if (settlements.length >= maxSettlements) break
    if (!canPlace(c.dir, 0.036)) continue
    const isTown = settlements.length < metroCap + cityCap + townCap
    settlements.push({
      id: nextId++,
      tier: isTown ? 'town' : 'village',
      lat: c.lat,
      lon: c.lon,
      population: isTown ? Math.round(25_000 + rng() * 60_000) : Math.round(3000 + rng() * 16_000),
      radiusRad: isTown ? 0.001 + 0.0008 * rng() : 0.0005 + 0.00045 * rng(),
      intensity: isTown ? 0.55 + 0.25 * rng() : 0.28 + 0.22 * rng()
    })
    dirs.push(c.dir)
  }

  // Land-only highway corridors connecting nearby major hubs (verified along every intermediate sample).
  const corridors: PlanetCorridor[] = []
  if (buildCorridors) {
    const major = settlements.filter((s) => s.tier === 'metropolis' || s.tier === 'city' || s.tier === 'town')
    const majorDirs = major.map((s) => latLonToDir(s.lat, s.lon))
    const maxLinksPerNode = 3
    const linkCounts = new Uint8Array(major.length)
    const edges = new Set<string>()
    const steps = 16

    for (let i = 0; i < major.length; i++) {
      if (linkCounts[i] >= maxLinksPerNode) continue
      const ranked: { j: number; angle: number }[] = []
      for (let j = 0; j < major.length; j++) {
        if (i === j || linkCounts[j] >= maxLinksPerNode) continue
        const angle = greatCircleAngle(majorDirs[i], majorDirs[j])
        if (angle > 0.01 && angle < 0.22) ranked.push({ j, angle })
      }
      ranked.sort((a, b) => a.angle - b.angle)

      for (const { j } of ranked) {
        if (linkCounts[i] >= maxLinksPerNode) break
        const key = i < j ? `${i}-${j}` : `${j}-${i}`
        if (edges.has(key)) continue
        const da = majorDirs[i]
        const db = majorDirs[j]
        const waypoints: [number, number][] = []
        let allLand = true
        for (let st = 0; st <= steps; st++) {
          const t = st / steps
          // Slight natural highway bend perpendicular to chord seeded deterministically.
          const bend = Math.sin(t * Math.PI) * (hash01(i, j, 1, seed) - 0.5) * 0.04
          const mx = lerp(da[0], db[0], t)
          const my = lerp(da[1], db[1], t)
          const mz = lerp(da[2], db[2], t)
          const cx = da[1] * db[2] - da[2] * db[1]
          const cy = da[2] * db[0] - da[0] * db[2]
          const cz = da[0] * db[1] - da[1] * db[0]
          const px = mx + cx * bend
          const py = my + cy * bend
          const pz = mz + cz * bend
          const plen = Math.hypot(px, py, pz) || 1
          const ux = (px / plen) * R
          const uy = (py / plen) * R
          const uz = (pz / plen) * R
          world.sampleAt(ux, uy, uz, sample)
          if (sample.elevation <= sea + 0.35 || sample.elevation > sea + 1850 * scale) {
            allLand = false
            break
          }
          waypoints.push(dirToLatLon(px, py, pz))
        }
        if (allLand) {
          edges.add(key)
          linkCounts[i]++
          linkCounts[j]++
          corridors.push({
            points: waypoints,
            intensity: major[i].tier === 'metropolis' || major[j].tier === 'metropolis' ? 0.42 : 0.26
          })
        }
      }
    }
  }

  let totalPopulation = 0
  for (const s of settlements) totalPopulation += s.population

  return { settlements, corridors, totalPopulation }
}

/**
 * Places a central-place hierarchy of settlements and land-only transport corridors across the dry,
 * habitable landmasses of a spherical {@link World}. Uses global H3 cells (`getRes0Cells` -> children)
 * to sample coastal harbors, river valleys, temperature, and terrain slope fairly around the globe, and
 * assigns orbital-scale angular footprints so city lights appear realistic rather than oversized blobs.
 */
export function generatePlanetPopulation(world: World, options: PlanetPopulationOptions = {}): PlanetPopulationResult {
  const ctx = createPlanetPopContext(world, options)
  for (const root of ctx.roots) {
    scanPlanetRootCell(ctx, root)
  }
  return finishPlanetPopulation(ctx)
}

/**
 * Asynchronous time-sliced variant of {@link generatePlanetPopulation} yielding every `budgetMs` (`12 ms`)
 * so the browser event loop stays responsive while scoring global H3 settlement cells.
 */
export async function generatePlanetPopulationAsync(
  world: World,
  options: PlanetPopulationOptions & { budgetMs?: number; onProgress?: (fraction: number, detail: string) => void } = {}
): Promise<PlanetPopulationResult> {
  const ctx = createPlanetPopContext(world, options)
  const budgetMs = Math.max(4, options.budgetMs ?? 12)
  const total = Math.max(1, ctx.roots.length)
  let sliceStart = performance.now()
  for (let i = 0; i < ctx.roots.length; i++) {
    scanPlanetRootCell(ctx, ctx.roots[i])
    if (performance.now() - sliceStart >= budgetMs && i + 1 < ctx.roots.length) {
      options.onProgress?.(((i + 1) / total) * 0.85, `Placing planetary cities (${i + 1}/${total})…`)
      if (typeof setTimeout === 'function') await new Promise<void>((resolve) => setTimeout(resolve, 0))
      sliceStart = performance.now()
    }
  }
  options.onProgress?.(0.9, 'Connecting planetary corridors…')
  if (typeof setTimeout === 'function') await new Promise<void>((resolve) => setTimeout(resolve, 0))
  const res = finishPlanetPopulation(ctx)
  options.onProgress?.(1, 'Planetary population ready…')
  return res
}

/** Options for {@link renderPlanetNightLights}. */
export interface PlanetNightLightRenderOptions {
  /** Equirectangular texture width (default `2048`). */
  width?: number
  /** Equirectangular texture height (default `1024`). */
  height?: number
}

/**
 * Renders generated settlements and land corridors into an equirectangular RGBA night-lights texture
 * (`flipY = false`, matching `bakePlanetMaps`). To-scale urban cores shine warm golden-white while
 * suburban streets and highway filaments glow sodium-amber.
 */
export function renderPlanetNightLights(
  population: PlanetPopulationResult,
  options: PlanetNightLightRenderOptions = {}
): Uint8ClampedArray<ArrayBuffer> {
  const width = Math.max(32, Math.round(options.width ?? 2048))
  const height = Math.max(16, Math.round(options.height ?? 1024))
  const out = new Uint8ClampedArray(width * height * 4)
  const buf = new Float32Array(width * height * 3)

  const pxPerRadLat = height / Math.PI
  const pxPerRadLon = width / (2 * Math.PI)

  const addGlow = (px: number, py: number, r: number, g: number, b: number) => {
    const ix = ((px % width) + width) % width
    if (py < 0 || py >= height) return
    const p = (py * width + ix) * 3
    buf[p] += r
    buf[p + 1] += g
    buf[p + 2] += b
  }

  // Paint faint beaded rural towns along land-only corridors (subtle pearls, never solid glowing bars).
  for (let ci = 0; ci < population.corridors.length; ci++) {
    const corridor = population.corridors[ci]
    const pts = corridor.points
    for (let k = 0; k < pts.length - 1; k++) {
      const [lat0, lon0] = pts[k]
      const [lat1, lon1] = pts[k + 1]
      const u0 = (lon0 / 360 + 0.5) * width
      const v0 = (lat0 / 180 + 0.5) * height
      const dLon = ((lon1 - lon0 + 540) % 360) - 180
      const du = (dLon / 360) * width
      const dv = ((lat1 - lat0) / 180) * height
      const segPx = Math.max(1, Math.ceil(Math.hypot(du, dv) * 1.2))
      for (let s = 0; s <= segPx; s++) {
        const t = s / segPx
        const rawWave = 0.5 + 0.5 * Math.sin((k * 13 + t * segPx + ci * 3) * 1.15)
        const pearl = rawWave ** 5
        if (pearl < 0.08) continue
        const jx = (hash01(ci, k, s, 401) - 0.5) * 1.4
        const jy = (hash01(ci, k, s, 402) - 0.5) * 1.4
        const ix = Math.floor(u0 + du * t + jx)
        const iy = clamp(Math.floor(v0 + dv * t + jy), 0, height - 1)
        const amp = corridor.intensity * pearl * 0.14
        addGlow(ix, iy, amp * 1.0, amp * 0.58, amp * 0.2)
      }
    }
  }

  // Paint settlements in proper metric spherical footprint with urban core + suburban grid texture.
  for (const s of population.settlements) {
    const cx = (s.lon / 360 + 0.5) * width
    const cy = (s.lat / 180 + 0.5) * height
    const cosLat = Math.max(0.18, Math.cos(s.lat * DEG))
    const rx = Math.max(1.1, (s.radiusRad * pxPerRadLon) / cosLat)
    const ry = Math.max(1.1, s.radiusRad * pxPerRadLat)
    const haloScale = s.tier === 'metropolis' ? 2.2 : s.tier === 'city' ? 1.9 : 1.5
    const maxRx = Math.ceil(rx * haloScale)
    const maxRy = Math.ceil(ry * haloScale)

    const yMin = Math.max(0, Math.floor(cy - maxRy))
    const yMax = Math.min(height - 1, Math.ceil(cy + maxRy))
    const xStart = Math.floor(cx - maxRx)
    const xEnd = Math.ceil(cx + maxRx)

    for (let j = yMin; j <= yMax; j++) {
      const dy = (j + 0.5 - cy) / ry
      for (let i = xStart; i <= xEnd; i++) {
        const dx = (i + 0.5 - cx) / rx
        const r = Math.hypot(dx, dy)
        if (r > haloScale) continue
        // Break city disk along radial arterial roads + seeded pixel sparkle so it reads as street grids.
        const theta = Math.atan2(dy, dx)
        const spoke = 0.65 + 0.35 * Math.cos(theta * (s.tier === 'metropolis' ? 5 : 3) + s.id)
        const grit = 0.55 + 0.45 * hash01(i, j, s.id, 977)
        const core = Math.exp(-r * r * 3.4)
        const halo = Math.exp(-r * 2.1) * 0.42 * spoke
        const lum = s.intensity * (core * (0.75 + 0.25 * grit) + halo * grit)

        // Core glows hot golden-white; outskirts glow deep sodium amber.
        const warmth = clamp(core * 1.4, 0, 1)
        const cr = lum * 1.0
        const cg = lum * lerp(0.56, 0.86, warmth)
        const cb = lum * lerp(0.16, 0.58, warmth)
        addGlow(i, j, cr, cg, cb)
      }
    }
  }

  for (let p = 0; p < width * height; p++) {
    const q = p * 3
    const o = p * 4
    // Soft exponential filmic shoulder preserves bright city centers without clipping saturated amber.
    const tr = 1 - Math.exp(-buf[q] * 1.55)
    const tg = 1 - Math.exp(-buf[q + 1] * 1.55)
    const tb = 1 - Math.exp(-buf[q + 2] * 1.55)
    out[o] = clamp(Math.round(tr * 255), 0, 255)
    out[o + 1] = clamp(Math.round(tg * 255), 0, 255)
    out[o + 2] = clamp(Math.round(tb * 255), 0, 255)
    out[o + 3] = 255
  }

  return out
}

/**
 * Wraps rendered equirectangular planet night-light bytes into a mipmapped `DataTexture`.
 */
export function createPlanetNightLightsTexture(
  data: Uint8ClampedArray<ArrayBuffer>,
  width = 2048,
  height = 1024
): DataTexture {
  const tex = new DataTexture(data, width, height, RGBAFormat)
  tex.colorSpace = SRGBColorSpace
  tex.wrapS = RepeatWrapping
  tex.wrapT = ClampToEdgeWrapping
  tex.minFilter = LinearMipmapLinearFilter
  tex.magFilter = LinearFilter
  tex.generateMipmaps = true
  tex.flipY = false
  tex.needsUpdate = true
  return tex
}
