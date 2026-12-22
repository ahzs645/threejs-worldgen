import type { Group, Vector3 } from 'three/webgpu'
import { slopeAt, type HeightFn } from 'threejs-heightfield'
import { hash2, mulberry32, valueNoise } from './random.ts'
import { BILLBOARD_DENSITY_RATIO, type GrassSettings } from './grass-settings.ts'
import type { TileGeometry, TileGeometryStore } from './grass-geometry.ts'
import type { Retirement } from './retirement.ts'

export interface CellCache {
  rand: () => number
  clumpX: Float32Array
  clumpZ: Float32Array
  clumpH: Float32Array
  /** Candidates drawn so far (some are rejected: off-terrain / too steep). */
  candidates: number
  /** Accepted blades, in candidate order. */
  count: number
  offsets: Float32Array
  params: Float32Array
  patches: Float32Array
  colors: Float32Array
}

export interface Tile {
  ix: number
  iz: number
  /** Blade candidates currently built per cell. */
  built: Int32Array
  segments: number
  /** Generated blades per cell, kept so LOD changes are a copy instead of a regeneration. */
  cells: (CellCache | undefined)[]
  /** The tile's mesh, buffers and bounds; the geometry store owns everything it holds. */
  geometry: TileGeometry
  seen: number
  dist: number
  /** Frames spent stale (0 while live); releases a stale tile whose area is legitimately empty. */
  staleFor: number
  /** Camera position (tile local) at which `built` & `segments` were verified up to date. */
  lastCamX: number
  lastCamY: number
  lastCamZ: number
  /** Height/slope/density/colour grid of a build the frame budget interrupted, reused when it resumes. */
  field?: TileField
}

export interface TileStreamContext {
  object: Group
  settings: () => GrassSettings
  billboard: () => boolean
  height: () => HeightFn
  densityAt: (dist: number) => number
  geometry: TileGeometryStore
  retirement: Retirement
}

/** Cells are built with this many times the blades they currently need. */
const HEADROOM = 1.3

/** How long a stale tile may wait for a replacement that legitimately has no blades.
 *  Without this bound, resizing over ground that has no grass (off the terrain, above `maxSlope`,
 *  or painted empty) would pin the old grid alive forever. `lifecycle.test.ts` covers it. */
const STALE_MAX_FRAMES = 60

/** Rebuild when a cell needs more than it holds, holds far more than it needs, or detail changed.
 *  Headroom on the way up and slack on the way down stop tiles rebuilding as the camera wanders. */
function needsRebuild(tile: Tile, needs: Int32Array, segments: number) {
  if (tile.segments !== segments || tile.built.length !== needs.length) return true
  for (let c = 0; c < needs.length; c++) {
    const built = tile.built[c]
    const need = needs[c]
    if (need > built || built > need * 2.5 + 8) return true
  }
  return false
}

/** Grid cells per tile side are never finer than this (metres): blades interpolate the ground between samples. */
const GRID_MIN_STEP = 1

/** Below this many new candidates a tile samples the terrain per blade; above it, once per grid corner. */
const GRID_MIN_CANDIDATES = 48

/** Blade candidates generated between frame-budget checks. */
const DEADLINE_STRIDE = 32

/** Grid corners per side for `candidates` new blades: about one terrain sample per 3 blades, at most one per metre. */
export function fieldGridSize(size: number, candidates: number) {
  return Math.max(4, Math.min(Math.ceil(size / GRID_MIN_STEP), Math.ceil(Math.sqrt(candidates / 3))))
}

/** {@link TileField.flags} bits. */
const HEIGHT_OK = 1
const DENSITY_OK = 2
const COLOR_OK = 4
const EMPTY = 8
const KNOWN = 16

function bilerpCorner(
  arr: ArrayLike<number>,
  stride: number,
  cols: number,
  i0: number,
  j0: number,
  tx: number,
  tz: number,
  ch = 0
): number {
  const idx00 = (j0 * cols + i0) * stride + ch
  const idx10 = idx00 + stride
  const idx01 = idx00 + cols * stride
  const idx11 = idx01 + stride
  const a = arr[idx00] + (arr[idx10] - arr[idx00]) * tx
  const b = arr[idx01] + (arr[idx11] - arr[idx01]) * tx
  return a + (b - a) * tz
}

/**
 * Per-tile terrain cache: blades interpolate height, slope, density and colour from a grid instead of querying
 * the terrain per blade (a demo's terrain callback can run a whole noise stack). Corners are sampled lazily, the
 * first time a blade lands in a grid cell, so building it costs nothing up front, empty cells cost nothing at all
 * and an interrupted build resumes without resampling. Only cells that touch a hole in the terrain (NaN) or a
 * density/colour edge fall back to exact queries.
 */
export class TileField {
  readonly size: number
  readonly g: number
  readonly invStep: number
  private readonly step: number
  /** Heights carry a one-corner halo for slopes: (g + 3)² entries, corner (cx, cz) at (cx + 1, cz + 1). */
  readonly hCols: number
  readonly cCols: number
  readonly heights: Float64Array
  readonly slopes: Float32Array
  readonly densities: Float32Array | null
  readonly colors: Float32Array | null
  /** Terrain samples taken so far (tests use it to check per-blade queries are gone). */
  samples = 0
  private readonly hDone: Uint8Array
  private readonly sDone: Uint8Array
  private readonly hasColor: Uint8Array
  private readonly cellFlags: Uint8Array
  private readonly ox: number
  private readonly oz: number
  private readonly s: GrassSettings
  private readonly height: HeightFn

  constructor(ox: number, oz: number, s: GrassSettings, height: HeightFn, candidates: number) {
    this.ox = ox
    this.oz = oz
    this.s = s
    this.height = height
    this.size = s.tileSize
    this.g = fieldGridSize(this.size, candidates)
    this.step = this.size / this.g
    this.invStep = this.g / this.size
    this.hCols = this.g + 3
    this.cCols = this.g + 1
    this.heights = new Float64Array(this.hCols * this.hCols)
    this.hDone = new Uint8Array(this.hCols * this.hCols)
    const corners = this.cCols * this.cCols
    this.slopes = new Float32Array(corners)
    this.sDone = new Uint8Array(corners)
    this.densities = s.densityFn ? new Float32Array(corners) : null
    this.colors = s.sampleColor ? new Float32Array(corners * 3) : null
    this.hasColor = new Uint8Array(s.sampleColor ? corners : 0)
    this.cellFlags = new Uint8Array(this.g * this.g)
  }

  /** Height at halo index (hx, hz); an interior corner also takes its density and colour (same point, so a
   *  terrain callback that memoises its last sample pays once). */
  private h(hx: number, hz: number): number {
    const k = hz * this.hCols + hx
    if (this.hDone[k]) return this.heights[k]
    this.hDone[k] = 1
    this.samples++
    const wx = this.ox + (hx - 1) * this.step
    const wz = this.oz + (hz - 1) * this.step
    const h = this.height(wx, wz)
    this.heights[k] = h
    const cx = hx - 1
    const cz = hz - 1
    if (cx < 0 || cz < 0 || cx >= this.cCols || cz >= this.cCols) return h
    const c = cz * this.cCols + cx
    if (h !== h) {
      if (this.densities) this.densities[c] = -1
      return h
    }
    const { densityFn, sampleColor } = this.s
    let d = 1
    if (this.densities && densityFn) d = this.densities[c] = densityFn(wx, wz)
    if (this.colors && sampleColor && d > 0) {
      const col = sampleColor(wx, wz)
      this.colors[c * 3] = Number.isFinite(col[0]) ? col[0] : 1
      this.colors[c * 3 + 1] = Number.isFinite(col[1]) ? col[1] : 1
      this.colors[c * 3 + 2] = Number.isFinite(col[2]) ? col[2] : 1
      this.hasColor[c] = 1
    }
    return h
  }

  /** Slope at corner (cx, cz) by central differences over one grid step; NaN next to a hole. */
  private slope(cx: number, cz: number): number {
    const c = cz * this.cCols + cx
    if (this.sDone[c]) return this.slopes[c]
    this.sDone[c] = 1
    const hx = cx + 1
    const hz = cz + 1
    const k = 0.5 * this.invStep
    const dx = (this.h(hx + 1, hz) - this.h(hx - 1, hz)) * k
    const dz = (this.h(hx, hz + 1) - this.h(hx, hz - 1)) * k
    this.slopes[c] = Math.hypot(dx, dz)
    return this.slopes[c]
  }

  /** What grid cell (i, j) can interpolate: HEIGHT_OK | DENSITY_OK | COLOR_OK, or EMPTY (skip every blade). */
  flags(i: number, j: number): number {
    const f = this.cellFlags[j * this.g + i]
    if (f) return f
    const h00 = this.h(i + 1, j + 1)
    const h10 = this.h(i + 2, j + 1)
    const h01 = this.h(i + 1, j + 2)
    const h11 = this.h(i + 2, j + 2)
    let flag = KNOWN
    // ponytail: a cell whose four corners are all holes (or all zero density) is skipped, so a strip narrower
    // than one grid step can lose its blades; check the neighbouring corners if that shows.
    if (h00 !== h00 && h10 !== h10 && h01 !== h01 && h11 !== h11) flag |= EMPTY
    else if (h00 === h00 && h10 === h10 && h01 === h01 && h11 === h11) {
      // ponytail: height and slope are bilinear even on rough ground (error ~ step² × curvature / 8, step ≤ 1 m
      // near the camera); add a curvature fallback if blades visibly float on sharp ridges.
      const slopesOk =
        !Number.isFinite(this.s.maxSlope) ||
        (this.slope(i, j) === this.slope(i, j) &&
          this.slope(i + 1, j) === this.slope(i + 1, j) &&
          this.slope(i, j + 1) === this.slope(i, j + 1) &&
          this.slope(i + 1, j + 1) === this.slope(i + 1, j + 1))
      if (slopesOk) flag |= HEIGHT_OK
    }
    const c00 = j * this.cCols + i
    const c10 = c00 + 1
    const c01 = c00 + this.cCols
    const c11 = c01 + 1
    const dens = this.densities
    if (dens && !(flag & EMPTY)) {
      const d00 = dens[c00]
      const d10 = dens[c10]
      const d01 = dens[c01]
      const d11 = dens[c11]
      if (d00 <= 0 && d10 <= 0 && d01 <= 0 && d11 <= 0) flag |= EMPTY
      else if (d00 > 0 && d10 > 0 && d01 > 0 && d11 > 0) {
        if (Math.max(d00, d10, d01, d11) - Math.min(d00, d10, d01, d11) <= 0.25) flag |= DENSITY_OK
      }
    }
    const cols = this.colors
    const has = this.hasColor
    if (cols && !(flag & EMPTY) && has[c00] && has[c10] && has[c01] && has[c11]) {
      let maxDiff = 0
      for (let ch = 0; ch < 3; ch++) {
        const v00 = cols[c00 * 3 + ch]
        const v10 = cols[c10 * 3 + ch]
        const v01 = cols[c01 * 3 + ch]
        const v11 = cols[c11 * 3 + ch]
        maxDiff = Math.max(maxDiff, Math.max(v00, v10, v01, v11) - Math.min(v00, v10, v01, v11))
      }
      if (maxDiff <= 0.03) flag |= COLOR_OK
    }
    this.cellFlags[j * this.g + i] = flag
    return flag
  }

  heightAt(gi: number, gj: number, tx: number, tz: number) {
    return bilerpCorner(this.heights, 1, this.hCols, gi + 1, gj + 1, tx, tz)
  }
  slopeAt(gi: number, gj: number, tx: number, tz: number) {
    return bilerpCorner(this.slopes, 1, this.cCols, gi, gj, tx, tz)
  }
  /** Only for cells flagged DENSITY_OK (so `densities` exists). */
  density(gi: number, gj: number, tx: number, tz: number) {
    return bilerpCorner(this.densities ?? [], 1, this.cCols, gi, gj, tx, tz)
  }
  /** Only for cells flagged COLOR_OK (so `colors` exists). */
  color(gi: number, gj: number, tx: number, tz: number, ch: number) {
    return bilerpCorner(this.colors ?? [], 3, this.cCols, gi, gj, tx, tz, ch)
  }
}

/**
 * Streams the tile grid around the camera: creates/retires tiles, generates their cells' blades and
 * hands each rebuilt tile to the geometry store for upload.
 */
export class TileStream {
  /** Live tiles, keyed by grid coords. */
  readonly tiles = new Map<string, Tile>()
  /** Tiles from the previous grid, kept on screen until the new grid covers their area. */
  staleTiles: Tile[] = []
  private frame = 0
  private needScratch = new Int32Array(0)
  /** Ground height at each unbuilt tile's centre: sampling the terrain is costly and those tiles are revisited every frame. */
  private centreY = new Map<string, number>()
  private readonly ctx: TileStreamContext

  constructor(ctx: TileStreamContext) {
    this.ctx = ctx
  }

  /**
   * Re-centres the grid on `cam`, retires tiles that left the view and rebuilds what needs it,
   * nearest first, until `budget` ms are spent.
   */
  update(cam: Vector3, budget: number): { tiles: number; instances: number; pending: number } {
    const s = this.ctx.settings()
    const frame = ++this.frame
    const ts = s.tileSize
    const r = Math.ceil(s.maxDistance / ts)
    const ci = Math.floor(cam.x / ts)
    const cj = Math.floor(cam.z / ts)
    const nCells = this.cellsPerSide * this.cellsPerSide
    const pending: { tile: Tile; dist: number; needs: Int32Array; segments: number }[] = []

    for (let i = ci - r; i <= ci + r; i++) {
      for (let j = cj - r; j <= cj + r; j++) {
        const dx = Math.max(i * ts - cam.x, 0, cam.x - (i + 1) * ts)
        const dz = Math.max(j * ts - cam.z, 0, cam.z - (j + 1) * ts)
        const key = `${i},${j}`
        let tile = this.tiles.get(key)
        const dy = this.heightGap(tile, i, j, key, cam)
        const dist = Math.hypot(dx, dz, dy)
        // A kept tile gets a little slack: its blade bounds can put it slightly farther than the ground sample that
        // created it, and without the margin it would be dropped and recreated every other frame at the edge.
        if (dist >= (tile ? s.maxDistance + s.tileSize * 0.25 : s.maxDistance)) continue
        if (!tile) {
          tile = this.createTile(i, j)
          this.tiles.set(key, tile)
        }
        tile.seen = frame
        tile.dist = dist
        const segments = this.segmentsAt(dist)
        if (
          tile.built.length === nCells &&
          tile.segments === segments &&
          Number.isFinite(tile.lastCamX) &&
          Math.hypot(cam.x - tile.lastCamX, cam.y - tile.lastCamY, cam.z - tile.lastCamZ) < 0.25
        ) {
          continue
        }
        const needs = this.cellNeeds(tile, cam, dy)
        if (needsRebuild(tile, needs, segments)) {
          tile.lastCamX = NaN
          pending.push({ tile, dist, needs: needs.slice(), segments })
        } else {
          tile.lastCamX = cam.x
          tile.lastCamY = cam.y
          tile.lastCamZ = cam.z
        }
      }
    }

    for (const [key, tile] of this.tiles) {
      if (tile.seen !== frame) {
        // Remember its blades' height: a tile whose centre is a hole (water, a channel) would otherwise come back
        // level with any camera next frame and be rebuilt, over and over (grass 29).
        if (tile.geometry.minY <= tile.geometry.maxY) this.centreY.set(key, tile.geometry.minY)
        this.removeTile(tile)
        this.tiles.delete(key)
      }
    }
    this.retireStaleTiles()
    this.ctx.retirement.flush()

    pending.sort((a, b) => a.dist - b.dist)
    const start = performance.now()
    const deadline = Number.isFinite(budget) ? start + Math.max(0, budget) : Infinity
    let builtCount = 0
    for (const p of pending) {
      const done = this.buildTile(p.tile, p.needs, p.segments, deadline)
      if (done) {
        builtCount++
        p.tile.lastCamX = cam.x
        p.tile.lastCamY = cam.y
        p.tile.lastCamZ = cam.z
      }
      if (performance.now() - start > budget) break
    }

    let instances = 0
    for (const tile of this.tiles.values()) {
      instances += this.ctx.geometry.count(tile.geometry)
      this.ctx.geometry.applyShadow(tile.geometry, tile.dist)
    }
    return { tiles: this.tiles.size, instances, pending: Math.max(0, pending.length - builtCount) }
  }

  /** Keeps the old blades visible until each tile is rebuilt (layout changed, grid unchanged). */
  resetCells(): void {
    this.centreY.clear()
    for (const tile of this.tiles.values()) {
      tile.field = undefined
      tile.cells = []
      tile.built = new Int32Array(0)
      tile.lastCamX = NaN
      tile.lastCamZ = NaN
    }
  }

  /** Moves the current grid aside so it keeps rendering until the new grid covers its area. */
  retireForResize(): void {
    this.centreY.clear()
    for (const tile of this.tiles.values()) this.staleTiles.push(tile)
    this.tiles.clear()
  }

  /** Pushes the current material and per-tile settings to every live (and stale) tile. */
  applySettings(): void {
    for (const tile of this.tiles.values()) {
      tile.lastCamX = NaN
      tile.lastCamZ = NaN
      this.ctx.geometry.applyTileSettings(tile.geometry, tile.dist)
    }
    for (const tile of this.staleTiles) this.ctx.geometry.applyTileSettings(tile.geometry, tile.dist)
  }

  /** Removes and frees every tile, live or stale. */
  clear(): void {
    this.centreY.clear()
    for (const tile of this.tiles.values()) this.removeTile(tile)
    this.tiles.clear()
    for (const tile of this.staleTiles) this.removeTile(tile)
    this.staleTiles.length = 0
  }

  /** Tiles are split into ~5 m cells, each holding only as many blades as its own distance needs.
   *  Without this, the tiles around the camera would carry full density across their whole area. */
  get cellsPerSide() {
    return Math.max(1, Math.round(this.ctx.settings().tileSize / 5))
  }

  /** Full-density blade candidates per cell. */
  get cellFull() {
    const s = this.ctx.settings()
    const cs = s.tileSize / this.cellsPerSide
    return Math.ceil(s.density * cs * cs * (this.ctx.billboard() ? BILLBOARD_DENSITY_RATIO : 1))
  }

  /**
   * The camera's height above (or below) a tile's blades: the vertical term of every LOD distance, as corn does,
   * so a camera high above the field doesn't get full density below it. Built tiles use their blade bounds;
   * others sample the ground at the tile centre (0 where there is none).
   */
  private heightGap(tile: Tile | undefined, i: number, j: number, key: string, cam: Vector3) {
    const s = this.ctx.settings()
    const g = tile && tile.geometry.minY <= tile.geometry.maxY ? tile.geometry : undefined
    let low = g?.minY
    if (low === undefined) {
      low = this.centreY.get(key)
      if (low === undefined) {
        // ponytail: unbounded until clear(); evict at 16k entries, a camera has to travel far to fill it.
        if (this.centreY.size > 16384) this.centreY.clear()
        low = this.ctx.height()((i + 0.5) * s.tileSize, (j + 0.5) * s.tileSize)
        this.centreY.set(key, low)
      }
    }
    if (low !== low) return 0
    const high = (g ? g.maxY : low) + s.bladeHeight
    return Math.max(cam.y - high, 0, low - cam.y)
  }

  /** Blade candidates each cell of a tile needs for the current camera position (`dy`: {@link heightGap}). */
  private cellNeeds(tile: Tile, cam: Vector3, dy: number) {
    const s = this.ctx.settings()
    const n = this.cellsPerSide
    const cs = s.tileSize / n
    const full = this.cellFull
    if (this.needScratch.length !== n * n) this.needScratch = new Int32Array(n * n)
    const needs = this.needScratch
    for (let b = 0; b < n; b++) {
      for (let a = 0; a < n; a++) {
        const x0 = tile.ix * s.tileSize + a * cs
        const z0 = tile.iz * s.tileSize + b * cs
        const dist = Math.hypot(Math.max(x0 - cam.x, 0, cam.x - x0 - cs), Math.max(z0 - cam.z, 0, cam.z - z0 - cs), dy)
        needs[b * n + a] = dist >= s.maxDistance ? 0 : Math.ceil(full * Math.min(1, this.ctx.densityAt(dist)))
      }
    }
    return needs
  }

  private segmentsAt(dist: number) {
    const lods = this.ctx.settings().lods
    let lod = 0
    while (lod < 3 && dist >= lods[lod + 1].distance) lod++
    return lods[lod].segments
  }

  private createTile(ix: number, iz: number): Tile {
    const geometry = this.ctx.geometry.create(ix, iz, this.ctx.settings().tileSize)
    return {
      ix,
      iz,
      built: new Int32Array(0),
      segments: 0,
      cells: [],
      geometry,
      seen: 0,
      dist: 0,
      staleFor: 0,
      lastCamX: NaN,
      lastCamY: NaN,
      lastCamZ: NaN
    }
  }

  private buildTile(tile: Tile, needs: Int32Array, segments: number, deadline = Infinity): boolean {
    const s = this.ctx.settings()
    const cs = s.tileSize / this.cellsPerSide
    const full = this.cellFull
    // Build with headroom so a camera creeping closer doesn't trigger a rebuild every frame.
    const counts = needs.map((need) => (need ? Math.min(full, Math.ceil(need * HEADROOM)) : 0))
    const prevBuilt = tile.built.length === counts.length ? tile.built : new Int32Array(counts.length)
    const nextBuilt = prevBuilt.slice()

    let newCandidates = 0
    for (let c = 0; c < counts.length; c++) {
      const count = counts[c]
      if (!count) continue
      const existing = tile.cells[c]?.candidates ?? 0
      if (count > existing) newCandidates += count - existing
    }
    // An interrupted build resumes with the grid it already paid for.
    const fieldGrid =
      tile.field ??
      (newCandidates >= GRID_MIN_CANDIDATES
        ? new TileField(tile.ix * s.tileSize, tile.iz * s.tileSize, s, this.ctx.height(), newCandidates)
        : null)

    let didWork = false
    let interrupted = false
    let builtUpTo = counts.length - 1

    // Ensure each cell has generated enough candidates; the frame deadline is checked inside generation too,
    // so one dense cell can't overrun it.
    for (let c = 0; c < counts.length; c++) {
      const count = counts[c]
      if (!count) {
        nextBuilt[c] = 0
        continue
      }
      const cell = (tile.cells[c] ??= this.createCell(tile, c, cs))
      if (cell.candidates < count) {
        if (didWork && performance.now() >= deadline) {
          interrupted = true
          builtUpTo = c - 1
          break
        }
        this.generate(tile, cell, c, cs, full, count, fieldGrid, deadline)
        didWork = true
      }
      nextBuilt[c] = Math.min(count, cell.candidates)
      if (cell.candidates < count) {
        interrupted = true
        builtUpTo = c
        break
      }
    }
    tile.field = interrupted && fieldGrid ? fieldGrid : undefined

    const take = new Int32Array(counts.length)
    for (let c = 0; c < counts.length; c++) {
      const count = counts[c]
      if (!count) continue
      const cell = tile.cells[c]
      if (!cell) continue
      const limit = !interrupted || c <= builtUpTo ? count : Math.min(count, cell.candidates)
      let k = cell.count
      while (k > 0 && cell.params[(k - 1) * 4 + 2] * full > limit) k--
      take[c] = k
    }

    this.ctx.geometry.write(tile.geometry, tile.cells, take, segments, this.ctx.billboard())
    tile.built = nextBuilt
    tile.segments = segments
    this.ctx.geometry.applyTileSettings(tile.geometry, tile.dist)
    return !interrupted
  }

  createCell(tile: Pick<Tile, 'ix' | 'iz'>, c: number, cs: number): CellCache {
    const s = this.ctx.settings()
    const n = this.cellsPerSide
    const a = c % n
    const b = Math.floor(c / n)
    // Each cell has its own random streams keyed by global cell coords. Blades are drawn in a fixed
    // order with a fixed number of draws, so fewer blades is always an exact prefix of more blades:
    // LOD changes only add/remove blades, never reshuffle them.
    const cellSeed = hash2(tile.ix * n + a, tile.iz * n + b)
    const clumpRand = mulberry32(cellSeed ^ 0x9e3779b9)
    const clumps = Math.max(1, Math.ceil((cs * cs) / (s.clumpSize * s.clumpSize)))
    const cell: CellCache = {
      rand: mulberry32(cellSeed),
      clumpX: new Float32Array(clumps),
      clumpZ: new Float32Array(clumps),
      clumpH: new Float32Array(clumps),
      candidates: 0,
      count: 0,
      offsets: new Float32Array(0),
      params: new Float32Array(0),
      patches: new Float32Array(0),
      colors: new Float32Array(0)
    }
    for (let k = 0; k < clumps; k++) {
      cell.clumpX[k] = a * cs + clumpRand() * cs
      cell.clumpZ[k] = b * cs + clumpRand() * cs
      cell.clumpH[k] = clumpRand()
    }
    return cell
  }

  /** Continues a cell's blade stream until `upTo` candidates have been drawn. */
  generate(
    tile: Pick<Tile, 'ix' | 'iz'>,
    cell: CellCache,
    c: number,
    cs: number,
    full: number,
    upTo: number,
    fieldGrid: TileField | null = null,
    deadline = Infinity
  ) {
    const s = this.ctx.settings()
    const height = this.ctx.height()
    const n = this.cellsPerSide
    const cx = (c % n) * cs
    const cz = Math.floor(c / n) * cs
    const ox = tile.ix * s.tileSize
    const oz = tile.iz * s.tileSize
    const clumping = this.ctx.billboard() ? 0 : s.clumping // a billboard already is a tuft
    const checkSlope = Number.isFinite(s.maxSlope)
    const checkMinAlt = Number.isFinite(s.minAltitude)
    const checkMaxAlt = Number.isFinite(s.maxAltitude)
    const clampHeight = Number.isFinite(s.maxBladeHeight) && s.bladeHeight > 0
    const maxScale = clampHeight ? Math.max(0, s.maxBladeHeight) / s.bladeHeight : Infinity
    const densityFn = s.densityFn
    const sampleColor = s.sampleColor
    const { rand, clumpX, clumpZ, clumpH } = cell
    const clumps = clumpX.length

    const grow = upTo - cell.candidates
    if (cell.offsets.length < (cell.count + grow) * 4) {
      const cap = Math.max(cell.count + grow, cell.count * 2)
      const resize = (arr: Float32Array, stride: number) => {
        const next = new Float32Array(cap * stride)
        next.set(arr.subarray(0, cell.count * stride))
        return next
      }
      cell.offsets = resize(cell.offsets, 4)
      cell.params = resize(cell.params, 4)
      cell.patches = resize(cell.patches, 3)
      cell.colors = resize(cell.colors, 3)
    }
    const { offsets, params, patches, colors } = cell

    const first = cell.candidates
    let i = first
    for (; i < upTo; i++) {
      if (i > first && (i - first) % DEADLINE_STRIDE === 0 && performance.now() >= deadline) break
      let lx = cx + rand() * cs
      let lz = cz + rand() * cs
      let yaw = rand() * Math.PI * 2
      let hr = rand()
      const ws = 1 + (rand() * 2 - 1) * s.widthVariation
      const seed = rand()
      const k = Math.floor(rand() * clumps)
      const angle = rand() * Math.PI * 2
      const radius = Math.sqrt(rand()) * s.clumpSize * 0.5
      // Tufts: blades gather around clump centres, face outwards (so they droop outwards) and share
      // a clump-level height.
      if (rand() < clumping) {
        lx = clumpX[k] + Math.sin(angle) * radius
        lz = clumpZ[k] + Math.cos(angle) * radius
        yaw = angle + (yaw / Math.PI - 1) * 0.5
        hr = clumpH[k] * 0.65 + hr * 0.35
      }
      const wx = ox + lx
      const wz = oz + lz

      let flag = 0
      let gi = 0
      let gj = 0
      let tx = 0
      let tz = 0
      if (fieldGrid && lx >= 0 && lx < fieldGrid.size && lz >= 0 && lz < fieldGrid.size) {
        const fx = lx * fieldGrid.invStep
        const fz = lz * fieldGrid.invStep
        gi = Math.min(fieldGrid.g - 1, Math.floor(fx))
        gj = Math.min(fieldGrid.g - 1, Math.floor(fz))
        tx = fx - gi
        tz = fz - gj
        flag = fieldGrid.flags(gi, gj)
        if (flag & EMPTY) continue
      }

      if (densityFn) {
        const d = flag & DENSITY_OK ? fieldGrid!.density(gi, gj, tx, tz) : densityFn(wx, wz)
        if (!(d > 0)) continue
        if (d < 1 && hash2((seed * 4294967296) | 0, i) / 4294967296 >= d) continue
      }

      let y: number
      if (flag & HEIGHT_OK) {
        y = fieldGrid!.heightAt(gi, gj, tx, tz)
      } else {
        y = height(wx, wz)
      }
      if (y !== y) continue
      if (checkMinAlt && y < s.minAltitude) continue
      if (checkMaxAlt && y > s.maxAltitude) continue
      if (checkSlope) {
        const slope = flag & HEIGHT_OK ? fieldGrid!.slopeAt(gi, gj, tx, tz) : slopeAt(height, wx, wz)
        if (slope > s.maxSlope) continue
      }
      const o = cell.count * 4
      offsets[o] = lx
      offsets[o + 1] = y
      offsets[o + 2] = lz
      offsets[o + 3] = yaw
      const rawScale = 1 + (hr * 2 - 1) * s.heightVariation
      params[o] = clampHeight ? Math.min(rawScale, maxScale) : rawScale
      params[o + 1] = ws
      params[o + 2] = (i + 0.5) / full
      params[o + 3] = seed
      const p = cell.count * 3
      patches[p] = valueNoise(wx * 0.05, wz * 0.05) * 0.7 // light/dark patches
      patches[p + 1] = valueNoise(wx * 0.018 + 31.7, wz * 0.018 - 12.3) * 0.7 // dry patches
      // Flow field: a slowly meandering lean direction, so the field looks brushed into swirls
      // rather than combed in one direction.
      patches[p + 2] = valueNoise(wx * 0.07 - 5.1, wz * 0.07 + 9.4) + valueNoise(wx * 0.19 + 2.3, wz * 0.19 - 7.7) * 0.4
      if (sampleColor) {
        if (flag & COLOR_OK) {
          colors[p] = fieldGrid!.color(gi, gj, tx, tz, 0)
          colors[p + 1] = fieldGrid!.color(gi, gj, tx, tz, 1)
          colors[p + 2] = fieldGrid!.color(gi, gj, tx, tz, 2)
        } else {
          const col = sampleColor(wx, wz)
          colors[p] = Number.isFinite(col[0]) ? col[0] : 1
          colors[p + 1] = Number.isFinite(col[1]) ? col[1] : 1
          colors[p + 2] = Number.isFinite(col[2]) ? col[2] : 1
        }
      } else {
        colors[p] = 1
        colors[p + 1] = 1
        colors[p + 2] = 1
      }
      cell.count++
    }
    cell.candidates = i
  }

  /** Drops a stale tile once every new tile overlapping its area has been built (or it left the view). */
  private retireStaleTiles() {
    if (!this.staleTiles.length) return
    const ts = this.ctx.settings().tileSize
    const keep: Tile[] = []
    for (const stale of this.staleTiles) {
      const x0 = stale.ix * stale.geometry.size
      const x1 = x0 + stale.geometry.size
      const z0 = stale.iz * stale.geometry.size
      const z1 = z0 + stale.geometry.size
      let overlaps = false
      let ready = true
      let shown = false
      for (const tile of this.tiles.values()) {
        const nx0 = tile.ix * ts
        const nx1 = nx0 + ts
        const nz0 = tile.iz * ts
        const nz1 = nz0 + ts
        if (x0 < nx1 && nx0 < x1 && z0 < nz1 && nz0 < z1) {
          overlaps = true
          // Not yet built: its blades are still coming.
          if (tile.built.length === 0) {
            ready = false
            break
          }
          if (this.ctx.geometry.count(tile.geometry) > 0) shown = true
        }
      }
      stale.staleFor++
      // A built replacement with no instances may be thinning blades out or may cover ground that has
      // no grass at all; wait a bounded number of frames for blades, then let the empty grid stand
      // instead of pinning this tile forever.
      const covered = ready && shown
      if (overlaps && !covered && stale.staleFor <= STALE_MAX_FRAMES) keep.push(stale)
      else this.removeTile(stale)
    }
    this.staleTiles = keep
  }

  private removeTile(tile: Tile) {
    this.ctx.geometry.remove(tile.geometry)
  }
}
