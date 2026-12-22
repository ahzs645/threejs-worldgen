/**
 * Distant forest as terrain shading (T4 of the forest tier ladder): a camera-centred clipmap of the cover field, one
 * texture layer per cover lattice level, that the terrain material reads to draw canopy where tree instances end.
 *
 * Each level is a torus of `size`² lattice points: point (gx, gz) lives in texel (gx mod size, gz mod size), so when
 * the camera moves only the lattice tiles that enter the window are written (64² texels each), and the ones that
 * leave are cleared on the GPU. Tiles come from {@link CoverLattice}, built on the shared worker pool.
 *
 * @module
 */
import {
  DataArrayTexture,
  DataTexture,
  LinearFilter,
  RepeatWrapping,
  RGFormat,
  UnsignedByteType,
  Vector3,
  type Renderer
} from 'three/webgpu'
import { COVER_CELLS, coverSpacing, CoverLattice } from './cover.ts'
import type { World } from './world.ts'
import type { WorldWorkers } from './world-workers.ts'

/** Distant canopy settings (`WorldTerrain` option `canopy`). */
export interface CanopyOptions {
  /**
   * Draw distant forest from the cover field. The clipmap needs a worker pool (cover tiles build there); without one
   * only the planet maps' baked cover (`WorldTerrain.setPlanetMaps`) draws it.
   */
  enabled: boolean
  /**
   * Cover lattice level of each clipmap level, fine to coarse (1 = 32 m, 3 = 128 m, 5 = 512 m points). Fixed at
   * creation; always three.
   */
  levels: [number, number, number]
  /** Lattice points per side of each level, a multiple of 64 (each level reaches about 0.4 × size points out). Fixed at creation. */
  size: number
  /** Distance where canopy starts to replace the ground, metres: where tree instances start to thin out. */
  start: number
  /** Distance where the canopy is complete, metres: where the last tree instances end. */
  end: number
  /** Relief of the canopy's bumps (crowns and stand edges) as a multiple of the canopy's height. */
  relief: number
  /** Canopy height for the relief, metres. */
  height: number
  /** Albedo of the forest floor under full cover, as a multiple of the ground's, at every distance. */
  floor: number
  /** Most cover data written per frame, KB (64 lattice points squared are 8 KB). */
  uploadKB: number
  /**
   * Camera altitude where the planet maps' baked cover starts to replace the clipmap's, metres (with planet maps;
   * they also take over past the clipmap's reach at any altitude).
   */
  mapStart: number
  /** Camera altitude where only the planet maps' cover is left, metres. */
  mapEnd: number
}

/** Default {@link CanopyOptions}: canopy from 0.6 to 1.4 km (where WebGL2 impostors end; see common 109). */
export const DEFAULT_CANOPY: CanopyOptions = {
  enabled: true,
  levels: [1, 3, 5],
  size: 512,
  start: 600,
  end: 1400,
  relief: 1.1,
  height: 18,
  floor: 0.82,
  uploadKB: 64,
  mapStart: 10_000,
  mapEnd: 30_000
}

/**
 * First tile `[tx, tz]` of a window of `tiles`² tiles around local (x, z). The camera sits within half a tile of the
 * window's centre; with `prev` (the window it had) the window only moves once the camera is `slack` tiles further out,
 * so a camera hovering at a tile edge does not rewrite a row of tiles every frame.
 */
export function canopyWindow(
  x: number,
  z: number,
  tileSize: number,
  tiles: number,
  prev?: readonly [number, number] | null,
  slack = 0.25
): [number, number] {
  const axis = (v: number, p: number | undefined) => {
    const u = v / tileSize - tiles / 2
    if (p !== undefined && Math.abs(u - p) <= 0.5 + slack) return p
    return Math.round(u)
  }
  return [axis(x, prev?.[0]), axis(z, prev?.[1])]
}

/** Tiles of the window starting at `start` that the window at `prev` did not hold: the ones to write. */
export function enteringTiles(
  start: readonly [number, number],
  tiles: number,
  prev?: readonly [number, number] | null
): [number, number][] {
  const out: [number, number][] = []
  for (let tz = start[1]; tz < start[1] + tiles; tz++)
    for (let tx = start[0]; tx < start[0] + tiles; tx++) {
      const held = prev && tx >= prev[0] && tx < prev[0] + tiles && tz >= prev[1] && tz < prev[1] + tiles
      if (!held) out.push([tx, tz])
    }
  return out
}

/** Texel origin of tile (tx, tz) in a torus of `tiles` tiles per side. */
export function canopySlot(tx: number, tz: number, tiles: number): [number, number] {
  return [(((tx % tiles) + tiles) % tiles) * COVER_CELLS, (((tz % tiles) + tiles) % tiles) * COVER_CELLS]
}

interface Level {
  lattice: CoverLattice
  start: [number, number] | null
  /** Tile key written into each slot (`tiles²`, row-major), or null when the slot reads as unknown. */
  written: (string | null)[]
  /** Every slot holds its window tile: nothing to do until the window moves. */
  complete: boolean
}

/** Bytes of one written tile: 64² RG8 texels. */
const TILE_BYTES = COVER_CELLS * COVER_CELLS * 2

/**
 * The cover clipmap behind the terrain's canopy shading. `WorldTerrain` drives it (`canopy` option); use it directly
 * only for a terrain material of your own.
 */
export class CanopyCover {
  /** One layer per level, `size`² texels of RG8: R = cover, G = 1 where the tile is written (0 = not yet known). */
  readonly texture: DataArrayTexture
  /** Lattice level per clipmap level. */
  readonly levels: readonly number[]
  /** Lattice points per side of each level. */
  readonly size: number
  /** Bytes uploaded by the last {@link CanopyCover.upload}. */
  uploaded = 0
  private readonly tiles: number
  private readonly state: Level[]
  private readonly staging: DataTexture
  private readonly blank: DataTexture
  private readonly at = new Vector3()
  private cam: [number, number] = [0, 0]
  private ready = false

  constructor(world: World, pool: WorldWorkers, levels: readonly number[], size: number) {
    this.levels = levels
    this.size = Math.max(COVER_CELLS, Math.round(size / COVER_CELLS) * COVER_CELLS)
    this.tiles = this.size / COVER_CELLS
    const n = this.size
    this.texture = new DataArrayTexture(new Uint8Array(n * n * 2 * levels.length), n, n, levels.length)
    setup(this.texture)
    this.texture.wrapS = this.texture.wrapT = RepeatWrapping
    this.staging = new DataTexture(new Uint8Array(TILE_BYTES), COVER_CELLS, COVER_CELLS)
    this.blank = new DataTexture(new Uint8Array(TILE_BYTES), COVER_CELLS, COVER_CELLS)
    setup(this.staging)
    setup(this.blank)
    this.state = levels.map((level) => ({
      lattice: new CoverLattice({ world, pool, level, sampled: false }),
      start: null,
      written: new Array(this.tiles * this.tiles).fill(null),
      complete: false
    }))
  }

  /** Lattice spacing of clipmap level `k`, metres. */
  spacing(k: number): number {
    return coverSpacing(this.levels[k])
  }

  /** Outer edge of level `k`'s reach around the camera, in lattice cells (the shader fades it out before this). */
  reach(): number {
    // The camera is at most 0.5 + slack tiles off the window's centre; bilinear reads need the next point too.
    return this.size / 2 - 0.75 * COVER_CELLS - 2
  }

  /** Re-centres every level's window on local (x, z) and asks for the tiles of any window that moved. */
  follow(x: number, z: number): void {
    this.cam = [x, z]
    for (const s of this.state) {
      const ts = s.lattice.tileSize
      const start = canopyWindow(x, z, ts, this.tiles, s.start)
      if (s.start && start[0] === s.start[0] && start[1] === s.start[1]) continue
      s.start = start
      s.complete = false
      const half = (this.tiles / 2) * ts
      // The window's corners are within half a diagonal of its centre; `request` drops everything farther out.
      void s.lattice
        .request((start[0] + this.tiles / 2) * ts, (start[1] + this.tiles / 2) * ts, half * Math.SQRT2)
        .catch((err) => console.warn('threejs-biomes: a canopy cover tile failed to build.', err))
    }
  }

  /**
   * Writes tiles that have arrived into their slots, nearest the camera first, until `budgetBytes` are uploaded, and
   * clears slots whose tile left the window (a GPU copy, no upload). Returns the bytes uploaded.
   */
  upload(renderer: Renderer, budgetBytes: number): number {
    let bytes = 0
    if (!this.ready) {
      renderer.initTexture(this.texture)
      this.ready = true
    }
    const t = this.tiles
    for (let k = 0; k < this.state.length; k++) {
      const s = this.state[k]
      if (!s.start || s.complete) continue
      const ts = s.lattice.tileSize
      const order: [number, number, number][] = []
      for (let tz = s.start[1]; tz < s.start[1] + t; tz++)
        for (let tx = s.start[0]; tx < s.start[0] + t; tx++) {
          const d = Math.hypot((tx + 0.5) * ts - this.cam[0], (tz + 0.5) * ts - this.cam[1])
          order.push([d, tx, tz])
        }
      order.sort((a, b) => a[0] - b[0])
      let complete = true
      for (const [, tx, tz] of order) {
        const [sx, sz] = canopySlot(tx, tz, t)
        const slot = (sz / COVER_CELLS) * t + sx / COVER_CELLS
        const key = `${tx},${tz}`
        if (s.written[slot] === key) continue
        const tile = s.lattice.tile(tx, tz)
        if (tile && bytes + TILE_BYTES <= budgetBytes) {
          this.fill(tile)
          renderer.copyTextureToTexture(this.staging, this.texture, null, this.at.set(sx, sz, k))
          s.written[slot] = key
          bytes += TILE_BYTES
        } else {
          complete = false
          if (s.written[slot] !== null) {
            renderer.copyTextureToTexture(this.blank, this.texture, null, this.at.set(sx, sz, k))
            s.written[slot] = null
          }
        }
      }
      s.complete = complete
    }
    this.uploaded = bytes
    return bytes
  }

  /** Frees the textures and the lattices' tiles. */
  dispose(): void {
    for (const s of this.state) s.lattice.dispose()
    this.texture.dispose()
    this.staging.dispose()
    this.blank.dispose()
  }

  // Packs a lattice tile's first 64 × 64 points (the 65th row and column belong to the next tile) as RG8.
  private fill(tile: Float32Array) {
    const data = this.staging.image.data as Uint8Array
    const n = COVER_CELLS + 1
    for (let j = 0; j < COVER_CELLS; j++)
      for (let i = 0; i < COVER_CELLS; i++) {
        const o = (j * COVER_CELLS + i) * 2
        data[o] = Math.round(Math.min(1, Math.max(0, tile[j * n + i])) * 255)
        data[o + 1] = 255
      }
    this.staging.needsUpdate = true
  }
}

function setup(t: DataTexture | DataArrayTexture) {
  t.format = RGFormat
  t.type = UnsignedByteType
  t.minFilter = LinearFilter
  t.magFilter = LinearFilter
  t.generateMipmaps = false
  t.flipY = false
  t.unpackAlignment = 1
  t.needsUpdate = true
}
