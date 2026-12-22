/**
 * Pure TypeScript port of the Blender gradient-descent building generator (`scripts/blender/gd_building.py`).
 *
 * Zero DOM or Three.js dependencies. Given the same seed and inputs, produces the exact same cell
 * occupancy field, grounded solid mask, exterior eave/gable classification, module placements,
 * ridge-snapped landmark position, and rooftop clutter placements as the Blender 5.3 Geometry Nodes group.
 */

/** Available building footprint shapes (`Footprint` socket indices 0..4 in Blender). */
export const GD_FOOTPRINTS = ['rect', 'L', 'U', 'T', 'courtyard'] as const
export type GdFootprint = (typeof GD_FOOTPRINTS)[number]

/** Available roof styles (`Roof Style` socket indices 0..2 in Blender). */
export const GD_ROOF_STYLES = ['flat', 'gable', 'hip'] as const
export type GdRoofStyle = (typeof GD_ROOF_STYLES)[number]

/** All 12 building module slots matching `gd_building.py`'s `MODULE_SOCKETS`. */
export const GD_MODULE_SLOTS = [
  'ground',
  'garage',
  'entrance',
  'wall',
  'wall_alt',
  'feature',
  'attic',
  'corner',
  'cornice',
  'roof',
  'roof_corner',
  'landmark'
] as const
export type GdModuleSlot = (typeof GD_MODULE_SLOTS)[number]

/**
 * The 4 cardinal face directions in Blender grid coordinates `(dx, dy)`:
 * - `k = 0`: `(0, -1)` front (glTF `+Z`)
 * - `k = 1`: `(1, 0)` right (glTF `+X`)
 * - `k = 2`: `(0, 1)` back (glTF `-Z`)
 * - `k = 3`: `(-1, 0)` left (glTF `-X`)
 *
 * Rotating a front-facing module by `k * Math.PI / 2` around Blender `+Z` (Three.js `+Y`) aligns it with face `k`.
 */
export const GD_FACES: readonly (readonly [number, number])[] = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0]
] as const

/**
 * Per-building-type `wingDrop` random ranges `[min, max]` from `building_types.py` / `suburban_types.py`.
 * Types not listed here default to `[0, 0]`.
 */
export const GD_BUILDING_WING_RANGES: Readonly<Record<string, readonly [number, number]>> = {
  library: [0, 1],
  'office-tower': [2, 5],
  apartments: [0, 2],
  'town-hall': [1, 1],
  school: [0, 1],
  colonial: [0, 1]
}

/** Parametric options for the gradient-descent building generator (`GD Building` node inputs). */
export interface GdBuildingOptions {
  /** Deterministic seed for height noise, clutter placement, and seeded form selection. */
  seed: number
  /** Lot width in grid cells (`Size X`, 1..64). */
  sizeX: number
  /** Lot depth in grid cells (`Size Y`, 1..64). */
  sizeY: number
  /** Maximum height in storeys (`Size Z`, 1..64). */
  sizeZ: number
  /** Horizontal cell width in metres (`Cell Width`). */
  cellWidth: number
  /** Vertical storey height in metres (`Floor Height`). */
  floorHeight: number
  /** Relative roof deck height in floor-height units for rooftop clutter (`Roof Height`). */
  roofHeight: number
  /** Edge setback strength in `0..1` (`Setback`). Higher values taper upper floors inward. */
  setback: number
  /** 4D Perlin height-noise amplitude in `0..1` (`Height Noise`). */
  heightNoise: number
  /** Spatial wavelength of height noise in cells (`Noise Scale`). */
  noiseScale: number
  /** Base lot footprint mask (`Footprint`). */
  footprint: GdFootprint
  /** Storeys dropped on outer left/right wings (`Wing Drop`, `|fx - 0.5| > 0.26`). */
  wingDrop: number
  /** Roof style: `'flat'`, `'gable'`, or `'hip'` (`Roof Style`). */
  roofStyle: GdRoofStyle
  /** Roof slope rise per cell width (`Roof Pitch`). */
  roofPitch: number
  /** Maximum roof rise in floor-height units (`Roof Max Rise`); low values form mansard caps. */
  roofMaxRise: number
  /** Vertical thickness of the generated roof slab in metres (`Roof Thickness`). */
  roofThickness: number
  /** Projected gradient-descent iteration count (`Iterations`). */
  iterations: number
  /** Gradient-descent step size (`Step Size`). */
  stepSize: number
  /** Massing-target energy weight (`Target Weight`). */
  targetWeight: number
  /** 6-neighbour Laplacian smoothness energy weight (`Smoothness`). */
  smoothness: number
  /** Vertical overhang-support energy weight (`Support`). */
  support: number
  /** Annealed binarisation energy weight (`Binarize`). */
  binarize: number
  /** Fraction (`0..1`) of non-landmark flat roof cells receiving rooftop clutter (`Clutter Density`). */
  clutterDensity: number
  /** Number of clutter variants available to pick from (0 disables clutter placements). */
  clutterCount: number
  /** Horizontal eave overhang past the outer wall in metres (`Eave Overhang`). */
  eaveOverhang: number
  /** Horizontal rake overhang past gable walls in metres (`Rake Overhang`). */
  rakeOverhang: number
  /** Vertical eave heel lift above the top wall plate in metres (`Eave Lift`). */
  eaveLift: number
}

/** Partial input accepted by {@link resolveGdBuildingOptions} and {@link solveGdBuilding}. */
export type GdBuildingInput = Partial<GdBuildingOptions>

/** Default options matching the `GD Building` Blender node group defaults verbatim. */
export const DEFAULT_GD_BUILDING: Readonly<GdBuildingOptions> = {
  seed: 7,
  sizeX: 5,
  sizeY: 4,
  sizeZ: 4,
  cellWidth: 3.2,
  floorHeight: 3.2,
  roofHeight: 1.0,
  setback: 0.0,
  heightNoise: 0.0,
  noiseScale: 3.0,
  footprint: 'rect',
  wingDrop: 0,
  roofStyle: 'flat',
  roofPitch: 0.45,
  roofMaxRise: 1.5,
  roofThickness: 0.2,
  iterations: 30,
  stepSize: 0.1,
  targetWeight: 1.0,
  smoothness: 0.25,
  support: 1.0,
  binarize: 0.5,
  clutterDensity: 0.3,
  clutterCount: 4,
  eaveOverhang: 0.42,
  rakeOverhang: 0.3,
  eaveLift: 0.0
}

/** Resolve partial options against {@link DEFAULT_GD_BUILDING}, clamping counts to valid ranges. */
export function resolveGdBuildingOptions(input: GdBuildingInput = {}): GdBuildingOptions {
  const o: GdBuildingOptions = { ...DEFAULT_GD_BUILDING, ...input }
  o.seed = Math.round(o.seed)
  o.sizeX = Math.max(1, Math.min(64, Math.round(o.sizeX)))
  o.sizeY = Math.max(1, Math.min(64, Math.round(o.sizeY)))
  o.sizeZ = Math.max(1, Math.min(64, Math.round(o.sizeZ)))
  o.cellWidth = Math.max(0.1, o.cellWidth)
  o.floorHeight = Math.max(0.1, o.floorHeight)
  o.noiseScale = Math.max(0.5, o.noiseScale)
  o.iterations = Math.max(0, Math.round(o.iterations))
  o.clutterCount = Math.max(0, Math.round(o.clutterCount))
  return o
}

// ---- Blender 5.3 exact deterministic hash, 4D Perlin noise, and Python MT19937 -------------------------------

const rotl32 = (x: number, k: number): number => ((x << k) | (x >>> (32 - k))) >>> 0

/** Blender `BLI::noise::hash_uint2` (Jenkins lookup3). */
export function blenderHashUint2(kx: number, ky: number): number {
  let a = (0xdeadbeef + (2 << 2) + 13) >>> 0
  let b = a
  let c = a
  b = (b + (ky >>> 0)) >>> 0
  a = (a + (kx >>> 0)) >>> 0
  c = (c ^ b) >>> 0
  c = (c - rotl32(b, 14)) >>> 0
  a = (a ^ c) >>> 0
  a = (a - rotl32(c, 11)) >>> 0
  b = (b ^ a) >>> 0
  b = (b - rotl32(a, 25)) >>> 0
  c = (c ^ b) >>> 0
  c = (c - rotl32(b, 16)) >>> 0
  a = (a ^ c) >>> 0
  a = (a - rotl32(c, 4)) >>> 0
  b = (b ^ a) >>> 0
  b = (b - rotl32(a, 14)) >>> 0
  c = (c ^ b) >>> 0
  c = (c - rotl32(b, 24)) >>> 0
  return c
}

/** Blender `BLI::noise::hash_uint4` (Jenkins lookup3). */
export function blenderHashUint4(kx: number, ky: number, kz: number, kw: number): number {
  let a = (0xdeadbeef + (4 << 2) + 13) >>> 0
  let b = a
  let c = a
  a = (a + (kx >>> 0)) >>> 0
  b = (b + (ky >>> 0)) >>> 0
  c = (c + (kz >>> 0)) >>> 0

  a = (a - c) >>> 0
  a = (a ^ rotl32(c, 4)) >>> 0
  c = (c + b) >>> 0
  b = (b - a) >>> 0
  b = (b ^ rotl32(a, 6)) >>> 0
  a = (a + c) >>> 0
  c = (c - b) >>> 0
  c = (c ^ rotl32(b, 8)) >>> 0
  b = (b + a) >>> 0
  a = (a - c) >>> 0
  a = (a ^ rotl32(c, 16)) >>> 0
  c = (c + b) >>> 0
  b = (b - a) >>> 0
  b = (b ^ rotl32(a, 19)) >>> 0
  a = (a + c) >>> 0
  c = (c - b) >>> 0
  c = (c ^ rotl32(b, 4)) >>> 0
  b = (b + a) >>> 0

  a = (a + (kw >>> 0)) >>> 0

  c = (c ^ b) >>> 0
  c = (c - rotl32(b, 14)) >>> 0
  a = (a ^ c) >>> 0
  a = (a - rotl32(c, 11)) >>> 0
  b = (b ^ a) >>> 0
  b = (b - rotl32(a, 25)) >>> 0
  c = (c ^ b) >>> 0
  c = (c - rotl32(b, 16)) >>> 0
  a = (a ^ c) >>> 0
  a = (a - rotl32(c, 4)) >>> 0
  b = (b ^ a) >>> 0
  b = (b - rotl32(a, 14)) >>> 0
  c = (c ^ b) >>> 0
  c = (c - rotl32(b, 24)) >>> 0
  return c
}

const fade5 = (t: number): number => t * t * t * (t * (t * 6.0 - 15.0) + 10.0)

function grad4(hash: number, x: number, y: number, z: number, w: number): number {
  const h = hash & 31
  const u = h < 24 ? x : y
  const v = h < 16 ? y : z
  const s = h < 8 ? z : w
  return (h & 1 ? -u : u) + (h & 2 ? -v : v) + (h & 4 ? -s : s)
}

const lerp = (t: number, a: number, b: number): number => a + t * (b - a)

/**
 * Blender 5.3 `ShaderNodeTexNoise` (4D, `Scale=1.0`, `Detail=0.0`, `Factor` output).
 * Matches `BLI::noise::perlin_float(float4)` (`0.5 + 0.5 * 0.8344 * r`) to float32 precision (`< 1e-7`).
 */
export function blenderPerlin4D(x: number, y: number, z: number, w: number): number {
  const X = Math.floor(x) | 0
  const Y = Math.floor(y) | 0
  const Z = Math.floor(z) | 0
  const W = Math.floor(w) | 0
  const fx = x - X
  const fy = y - Y
  const fz = z - Z
  const fw = w - W
  const u = fade5(fx)
  const v = fade5(fy)
  const t = fade5(fz)
  const s = fade5(fw)

  const g = (dx: number, dy: number, dz: number, dw: number): number =>
    grad4(blenderHashUint4(X + dx, Y + dy, Z + dz, W + dw), fx - dx, fy - dy, fz - dz, fw - dw)

  const r = lerp(
    s,
    lerp(
      t,
      lerp(v, lerp(u, g(0, 0, 0, 0), g(1, 0, 0, 0)), lerp(u, g(0, 1, 0, 0), g(1, 1, 0, 0))),
      lerp(v, lerp(u, g(0, 0, 1, 0), g(1, 0, 1, 0)), lerp(u, g(0, 1, 1, 0), g(1, 1, 1, 0)))
    ),
    lerp(
      t,
      lerp(v, lerp(u, g(0, 0, 0, 1), g(1, 0, 0, 1)), lerp(u, g(0, 1, 0, 1), g(1, 1, 0, 1))),
      lerp(v, lerp(u, g(0, 0, 1, 1), g(1, 0, 1, 1)), lerp(u, g(0, 1, 1, 1), g(1, 1, 1, 1)))
    )
  )
  return 0.5 + 0.5 * (0.8344 * r)
}

/** Blender `FunctionNodeRandomValue` (`FLOAT`, range `[0, 1]`). */
export function blenderRandomFloat(id: number, seed: number): number {
  return blenderHashUint2(seed | 0, id | 0) / 0xffffffff
}

/** Blender `FunctionNodeRandomValue` (`INT`, inclusive range `[lo, hi]`). */
export function blenderRandomInt(id: number, seed: number, lo: number, hi: number): number {
  const span = Math.max(1, (hi | 0) - (lo | 0) + 1)
  return (lo | 0) + (blenderHashUint2(id | 0, seed | 0) % span)
}

/**
 * Minimal bit-exact port of CPython's `random.Random(int_seed)` (MT19937 `init_by_array` +
 * `choice` / `randint`), matching `gd_building.py`'s `random.Random(seed * 7919 + 13)` form picker.
 */
export class PythonRandom {
  private readonly mt = new Uint32Array(624)
  private index = 624

  constructor(seed: number) {
    // Convert non-negative integer seed into little-endian 32-bit key words, matching CPython's _randommodule.c.
    let n = BigInt(Math.abs(Math.trunc(seed)))
    const key: number[] = []
    if (n === 0n) {
      key.push(0)
    } else {
      while (n > 0n) {
        key.push(Number(n & 0xffffffffn))
        n >>= 32n
      }
    }
    this.initByArray(key)
  }

  private initGenrand(s: number): void {
    this.mt[0] = s >>> 0
    for (let i = 1; i < 624; i++) {
      const prev = this.mt[i - 1] ^ (this.mt[i - 1] >>> 30)
      this.mt[i] = (Math.imul(1812433253, prev) + i) >>> 0
    }
    this.index = 624
  }

  private initByArray(key: number[]): void {
    this.initGenrand(19650218)
    let i = 1
    let j = 0
    let k = Math.max(624, key.length)
    for (; k > 0; k--) {
      const prev = this.mt[i - 1] ^ (this.mt[i - 1] >>> 30)
      this.mt[i] = ((this.mt[i] ^ Math.imul(prev, 1664525)) + key[j] + j) >>> 0
      i++
      j++
      if (i >= 624) {
        this.mt[0] = this.mt[623]
        i = 1
      }
      if (j >= key.length) j = 0
    }
    for (k = 623; k > 0; k--) {
      const prev = this.mt[i - 1] ^ (this.mt[i - 1] >>> 30)
      this.mt[i] = ((this.mt[i] ^ Math.imul(prev, 1566083941)) - i) >>> 0
      i++
      if (i >= 624) {
        this.mt[0] = this.mt[623]
        i = 1
      }
    }
    this.mt[0] = 0x80000000
  }

  private nextUint32(): number {
    if (this.index >= 624) {
      for (let kk = 0; kk < 624; kk++) {
        const y = (this.mt[kk] & 0x80000000) | (this.mt[(kk + 1) % 624] & 0x7fffffff)
        this.mt[kk] = (this.mt[(kk + 397) % 624] ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0)) >>> 0
      }
      this.index = 0
    }
    let y = this.mt[this.index++]
    y ^= y >>> 11
    y ^= (y << 7) & 0x9d2c5680
    y ^= (y << 15) & 0xefc60000
    y ^= y >>> 18
    return y >>> 0
  }

  /** CPython `getrandbits(k)` for `1 <= k <= 32`. */
  getrandbits(k: number): number {
    if (k <= 0) return 0
    return this.nextUint32() >>> (32 - k)
  }

  /** CPython `_randbelow_with_getrandbits(n)` for `n >= 1` (consumes draws even when `n === 1`). */
  randbelow(n: number): number {
    if (n <= 0) return 0
    const k = 32 - Math.clz32(n)
    let r = this.getrandbits(k)
    while (r >= n) r = this.getrandbits(k)
    return r
  }

  /** CPython `choice(seq)`. */
  choice<T>(seq: readonly T[]): T {
    return seq[this.randbelow(seq.length)]
  }

  /** CPython `randint(a, b)` (inclusive). */
  randint(a: number, b: number): number {
    return a + this.randbelow(b - a + 1)
  }
}

/**
 * Derive seeded form parameters (`footprint`, `roofStyle`, `wingDrop`) for a building type,
 * matching `gd_building.py`'s `make_building` (`random.Random(seed * 7919 + 13)`).
 */
export function selectGdBuildingForm(
  seed: number,
  footprints: readonly GdFootprint[] = ['rect'],
  roofs: readonly GdRoofStyle[] = ['flat'],
  wingRange: readonly [number, number] = [0, 0]
): { footprint: GdFootprint; roofStyle: GdRoofStyle; wingDrop: number } {
  const rng = new PythonRandom(seed * 7919 + 13)
  const footprint = rng.choice<GdFootprint>(footprints.length > 0 ? footprints : ['rect'])
  const roofStyle = rng.choice<GdRoofStyle>(roofs.length > 0 ? roofs : ['flat'])
  const wingDrop = rng.randint(wingRange[0], wingRange[1])
  return { footprint, roofStyle, wingDrop }
}

// ---- Roof distance-field helpers (shared with gd-building-roof.ts) -------------------------------------------

/** One exterior eave segment on roof level `rz` in Blender XY metres (`(x1, y1)` -> `(x2, y2)`). */
export interface GdEaveSegment {
  x1: number
  y1: number
  x2: number
  y2: number
  rz: number
}

/**
 * Fractional split coordinate `s` in `(0, 0.5)` matching any `roofMaxRise` truncation line inside a unit cell
 * (`Tree.cap_split_s` in `gd_building.py`).
 */
export function capSplitS(pitch: number, maxRise: number): number {
  const capC = maxRise / Math.max(pitch, 1e-4)
  const capF = capC - Math.floor(capC)
  const sRaw = Math.abs(0.5 - capF)
  return sRaw > 0.015 && sRaw < 0.485 ? sRaw : 0.25
}

/**
 * Remap 5-point uniform coordinates `{-0.5, -0.25, 0, +0.25, +0.5}` -> `{-0.5, -sVal, 0, +sVal, +0.5}`
 * (`Tree.remap_5` in `gd_building.py`).
 */
export function remap5(vCoord: number, sVal: number): number {
  const av = Math.abs(vCoord)
  if (av > 0.1 && av < 0.4) {
    return (vCoord > 0.0 ? 1.0 : -1.0) * sVal
  }
  return vCoord
}

/**
 * Convert Chebyshev eave distance in metres (`rdM`) to roof rise in metres, capped by `roofMaxRise`
 * (`Tree.rise_from_rd` in `gd_building.py`).
 */
export function riseFromRoofDistance(
  rdM: number,
  cellWidth: number,
  floorHeight: number,
  roofPitch: number,
  roofMaxRise: number
): number {
  const dCells = rdM / Math.max(cellWidth, 1e-4)
  return Math.min(dCells * roofPitch, roofMaxRise) * floorHeight
}

/**
 * Exact L-infinity (Chebyshev) distance in metres from point `(px, py)` on roof level `rz` to the nearest
 * same-level exterior eave segment (`build_roof_dist_group` in `gd_building.py`).
 */
export function evaluateRoofDistance(
  px: number,
  py: number,
  rz: number,
  eaveSegments: readonly GdEaveSegment[]
): number {
  let rd = 1e6
  for (let i = 0; i < eaveSegments.length; i++) {
    const seg = eaveSegments[i]
    if (Math.abs(rz - seg.rz) >= 0.5) continue
    const minX = seg.x1 < seg.x2 ? seg.x1 : seg.x2
    const maxX = seg.x1 > seg.x2 ? seg.x1 : seg.x2
    const minY = seg.y1 < seg.y2 ? seg.y1 : seg.y2
    const maxY = seg.y1 > seg.y2 ? seg.y1 : seg.y2
    const dx = Math.max(Math.max(minX - px, px - maxX), 0.0)
    const dy = Math.max(Math.max(minY - py, py - maxY), 0.0)
    const dM = dx > dy ? dx : dy
    if (dM < rd) rd = dM
  }
  return rd
}

// ---- Solver output types -------------------------------------------------------------------------------------

/** One placed building module instance (in both Blender coordinates and Three.js +Y-up coordinates). */
export interface GdModulePlacement {
  /** Which of the 12 module slots this instance occupies. */
  slot: GdModuleSlot
  /** Cell coordinates `(cx, cy, cz)`. */
  cell: readonly [number, number, number]
  /** Face direction index `k` in `0..3` (rotation `k * PI/2` around Blender `+Z` / Three.js `+Y`). */
  face: number
  /** Rotation in radians (`face * Math.PI / 2`). */
  rotationY: number
  /** Position in Blender coordinates `[x, y, z]` (metres; `-Y` front, `+Z` up). */
  blenderPosition: readonly [number, number, number]
  /** Position in Three.js coordinates `[x, y, z]` (metres; `+Z` front, `+Y` up, `z_t = -y_b`, `y_t = z_b`). */
  position: readonly [number, number, number]
  /** Scale in unit-cell metres `[cellWidth, floorHeight, cellWidth]` (Three.js `[X, Y, Z]`). */
  scale: readonly [number, number, number]
}

/** One placed rooftop clutter item on a flat roof cell. */
export interface GdClutterPlacement {
  /** Cell coordinates `(cx, cy, cz)`. */
  cell: readonly [number, number, number]
  /** Point index in the cell grid (`cx + cy*NX + cz*NX*NY`). */
  pointIndex: number
  /** Raw integer picked by `FunctionNodeRandomValue` in `0..1000`. */
  rawVariantIndex: number
  /** Wrapped variant index `rawVariantIndex % clutterCount`. */
  variantIndex: number
  /** Quarter-turn index in `0..3`. */
  quarterTurn: number
  /** Rotation in radians (`quarterTurn * Math.PI / 2`). */
  rotationY: number
  /** Position in Blender coordinates `[x, y, z]` (metres). */
  blenderPosition: readonly [number, number, number]
  /** Position in Three.js coordinates `[x, y, z]` (metres). */
  position: readonly [number, number, number]
}

/** Ridge-snapped landmark placement metadata (also used by the roof builder for flashing curbs). */
export interface GdLandmarkInfo {
  /** Cell coordinates `(cx, cy, cz)`. */
  cell: readonly [number, number, number]
  /** Cell bottom centre in Blender coordinates `[x, y, z]`. */
  cellCenterBlender: readonly [number, number, number]
  /** Additional translation applied on pitched roofs in Blender `[dx, dy, dz]` (zeros on flat roofs). */
  ridgeOffsetBlender: readonly [number, number, number]
  /** Final landmark origin in Blender coordinates `[x, y, z]`. */
  blenderPosition: readonly [number, number, number]
  /** Final landmark origin in Three.js coordinates `[x, y, z]`. */
  position: readonly [number, number, number]
  /** Best Chebyshev distance `best_rd` at the snapped peak (metres). */
  bestRoofDistance: number
}

/** Complete deterministic output of {@link solveGdBuilding}. */
export interface GdBuildingLayout {
  /** Fully resolved options used to generate this layout. */
  options: GdBuildingOptions
  /** Total number of grid cells (`sizeX * sizeY * sizeZ`). */
  cellCount: number
  /** Per-cell massing target values (`Float32Array`, length `cellCount`). */
  target: Float32Array
  /** Per-cell converged occupancy values after projected gradient descent (`Float32Array`, length `cellCount`). */
  occupancy: Float32Array
  /** Per-cell grounded binary solid mask (`Uint8Array`, `0` or `1`, length `cellCount`). */
  solid: Uint8Array
  /** Per-cell roof flag (`solid && !solidAbove`, `Uint8Array`, `0` or `1`). */
  roof: Uint8Array
  /** Per-cell pitched-roof flag (`roof && roofStyle !== 'flat'`, `Uint8Array`, `0` or `1`). */
  pitchedRoof: Uint8Array
  /** Per-cell exterior exposure flags for faces `k = 0..3`. */
  exposed: readonly [Uint8Array, Uint8Array, Uint8Array, Uint8Array]
  /** Per-cell exterior eave-edge flags for faces `k = 0..3`. */
  eaveEdges: readonly [Uint8Array, Uint8Array, Uint8Array, Uint8Array]
  /** Per-cell exterior gable-edge flags for faces `k = 0..3`. */
  gableEdges: readonly [Uint8Array, Uint8Array, Uint8Array, Uint8Array]
  /** Realized exterior eave segments in Blender metres (input to distance field & roof builder). */
  eaveSegments: GdEaveSegment[]
  /** Number of solid cells in the grounded building. */
  solidCount: number
  /** All placed module instances (all 12 slots including `landmark`). */
  modules: GdModulePlacement[]
  /** All placed rooftop clutter instances (flat roofs only). */
  clutter: GdClutterPlacement[]
  /** Ridge-snapped landmark details (empty if no landmark cell exists). */
  landmarks: GdLandmarkInfo[]
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v)

/** Convert Blender coordinates `(x, y, z)` (`-Y` front, `+Z` up) to Three.js `(x, z, -y)` (`+Z` front, `+Y` up). */
export function blenderToThreePoint(x: number, y: number, z: number): [number, number, number] {
  return [x, z, -y]
}

/**
 * Run the full gradient-descent building solver:
 * 1. Cell grid & massing target (setbacks, 4D Perlin height noise, footprint mask, wing drop)
 * 2. Projected gradient descent (`iterations` steps with smoothness Laplacian, support, annealed binarisation)
 * 3. Grounding pass (`sizeZ` passes dropping unsupported cells)
 * 4. Exterior eave/gable classification & eave segment extraction
 * 5. Module placement routing (all 12 slots + ridge-snapped landmark) and flat-roof clutter
 */
export function solveGdBuilding(input: GdBuildingInput = {}): GdBuildingLayout {
  const opts = resolveGdBuildingOptions(input)
  const {
    seed,
    sizeX: NX,
    sizeY: NY,
    sizeZ: NZ,
    cellWidth: W,
    floorHeight: H,
    roofHeight,
    setback,
    heightNoise,
    noiseScale,
    footprint,
    wingDrop,
    roofStyle,
    roofPitch: pitch,
    roofMaxRise: maxRise,
    roofThickness: thickness,
    iterations,
    stepSize,
    targetWeight,
    smoothness,
    support,
    binarize,
    clutterDensity,
    clutterCount,
    eaveLift
  } = opts

  const nxny = NX * NY
  const count = nxny * NZ
  const fpIdx = GD_FOOTPRINTS.indexOf(footprint)
  const styleIdx = GD_ROOF_STYLES.indexOf(roofStyle)
  const isFlat = styleIdx === 0
  const isGable = styleIdx === 1

  const hx = (NX - 1) * 0.5
  const hy = (NY - 1) * 0.5
  const denomHx = Math.max(hx, 0.5)
  const denomHy = Math.max(hy, 0.5)
  const denomFx = Math.max(NX - 1, 1)
  const denomFy = Math.max(NY - 1, 1)
  const invNoiseScale = Math.fround(1.0 / noiseScale)
  const noiseW = Math.fround(seed * 1.618)

  const target = new Float32Array(count)
  const occ = new Float32Array(count)
  const mask = new Float32Array(count)
  const footing = new Float32Array(count)

  // Precompute per-column values (cx, cy) so target matches Blender float32 precision
  for (let cy = 0; cy < NY; cy++) {
    const fy = cy / denomFy
    const v = Math.abs(cy - hy) / denomHy
    const back = fy > 0.45 ? 1.0 : 0.0
    const nyCoord = Math.fround(cy * invNoiseScale)

    for (let cx = 0; cx < NX; cx++) {
      const fx = cx / denomFx
      const u = Math.abs(cx - hx) / denomHx
      const edge = u > v ? u : v
      const nxCoord = Math.fround(cx * invNoiseScale)
      const noise = blenderPerlin4D(nxCoord, nyCoord, 0.0, noiseW)

      let hcol = NZ * (1.0 - setback * edge)
      hcol = (noise - 0.5) * heightNoise * (NZ * 2.0) + hcol

      const midBand = fx > 0.3 && fx < 0.7 ? 1.0 : 0.0
      const inRight = fx > 0.55 ? 1.0 : 0.0
      const court = fx > 0.2 && fx < 0.8 && fy > 0.3 && fy < 0.75 ? 1.0 : 0.0

      let colMask = 1.0
      if (fpIdx === 1) colMask = 1.0 - inRight * back
      else if (fpIdx === 2) colMask = 1.0 - midBand * back
      else if (fpIdx === 3) colMask = 1.0 - (1.0 - midBand) * back
      else if (fpIdx === 4) colMask = 1.0 - court

      const wing = Math.abs(fx - 0.5) > 0.26 ? 1.0 : 0.0
      hcol = hcol - wing * wingDrop

      for (let cz = 0; cz < NZ; cz++) {
        const i = cx + cy * NX + cz * nxny
        const ground = cz === 0 ? 1.0 : 0.0
        const tVal = colMask * Math.max(clamp01(hcol - cz), ground)
        mask[i] = colMask
        footing[i] = ground * colMask
        target[i] = tVal
        occ[i] = tVal
      }
    }
  }

  // ---- Projected gradient descent (Repeat Zone) --------------------------------------------------------------
  let cur = occ
  let next = new Float32Array(count)
  const iterDenom = Math.max(iterations, 1.0)

  for (let it = 0; it < iterations; it++) {
    const anneal = (it + 1.0) / iterDenom
    const tw2 = targetWeight * 2.0
    const sm2 = smoothness * 2.0
    const binA = binarize * anneal
    const negStep = -stepSize

    for (let cz = 0; cz < NZ; cz++) {
      const zOff = cz * nxny
      for (let cy = 0; cy < NY; cy++) {
        const yOff = zOff + cy * NX
        for (let cx = 0; cx < NX; cx++) {
          const i = yOff + cx
          const x = cur[i]

          const nPx = cx + 1 < NX ? cur[i + 1] : x
          const nMx = cx - 1 >= 0 ? cur[i - 1] : x
          const nPy = cy + 1 < NY ? cur[i + NX] : x
          const nMy = cy - 1 >= 0 ? cur[i - NX] : x
          const nPz = cz + 1 < NZ ? cur[i + nxny] : 0.0
          const nMz = cz - 1 >= 0 ? cur[i - nxny] : 1.0

          const lap = x * 6.0 - (nPx + nMx + nPy + nMy + nPz + nMz)
          let grad = tw2 * (x - target[i])
          grad += sm2 * lap
          grad += support * (1.0 - nMz - nPz)
          grad += binA * (x * -2.0 + 1.0)

          const step = clamp01(grad * negStep + x)
          next[i] = Math.max(step, footing[i]) * mask[i]
        }
      }
    }
    const tmp = cur
    cur = next
    next = tmp
  }
  const finalOcc = cur

  // ---- Grounding pass: NZ iterations dropping any cell with nothing under it ---------------------------------
  let solid = new Uint8Array(count)
  let solidNext = new Uint8Array(count)
  for (let i = 0; i < count; i++) {
    solid[i] = finalOcc[i] > 0.5 ? 1 : 0
  }
  for (let it = 0; it < NZ; it++) {
    for (let cz = 0; cz < NZ; cz++) {
      const zOff = cz * nxny
      for (let cy = 0; cy < NY; cy++) {
        const yOff = zOff + cy * NX
        for (let cx = 0; cx < NX; cx++) {
          const i = yOff + cx
          const below = cz > 0 ? solid[i - nxny] : 1
          solidNext[i] = solid[i] & below
        }
      }
    }
    const tmp = solid
    solid = solidNext
    solidNext = tmp
  }

  // ---- Rules & exterior eave / gable classification ----------------------------------------------------------
  const roof = new Uint8Array(count)
  const pitchedRoof = new Uint8Array(count)
  const exposed: [Uint8Array, Uint8Array, Uint8Array, Uint8Array] = [
    new Uint8Array(count),
    new Uint8Array(count),
    new Uint8Array(count),
    new Uint8Array(count)
  ]
  const eaveEdges: [Uint8Array, Uint8Array, Uint8Array, Uint8Array] = [
    new Uint8Array(count),
    new Uint8Array(count),
    new Uint8Array(count),
    new Uint8Array(count)
  ]
  const gableEdges: [Uint8Array, Uint8Array, Uint8Array, Uint8Array] = [
    new Uint8Array(count),
    new Uint8Array(count),
    new Uint8Array(count),
    new Uint8Array(count)
  ]

  let solidCount = 0
  const eaveSegments: GdEaveSegment[] = []

  for (let cz = 0; cz < NZ; cz++) {
    const zOff = cz * nxny
    for (let cy = 0; cy < NY; cy++) {
      const fy = cy / denomFy
      const back = fy > 0.45 ? 1 : 0
      const yOff = zOff + cy * NX

      for (let cx = 0; cx < NX; cx++) {
        const i = yOff + cx
        const s = solid[i]
        if (!s) continue
        solidCount++

        const above = cz + 1 < NZ ? solid[i + nxny] : 0
        const r = above ? 0 : 1
        roof[i] = r
        const pr = !isFlat && r ? 1 : 0
        pitchedRoof[i] = pr

        const fx = cx / denomFx
        const inRight = fx > 0.55 ? 1 : 0

        for (let k = 0; k < 4; k++) {
          const [dx, dy] = GD_FACES[k]
          const nx2 = cx + dx
          const ny2 = cy + dy
          const nbSolid = nx2 >= 0 && nx2 < NX && ny2 >= 0 && ny2 < NY ? solid[zOff + ny2 * NX + nx2] : 0
          const exp = nbSolid ? 0 : 1
          exposed[k][i] = exp

          if (pr && exp) {
            let gDir = 0
            if (k === 0) gDir = fpIdx === 1 ? 1 - inRight : 0
            else if (k === 1) gDir = fpIdx === 0 ? 1 : fpIdx === 1 ? inRight : fpIdx === 3 ? 1 - back : 0
            else if (k === 2) gDir = fpIdx === 1 ? 1 - inRight : fpIdx === 2 || fpIdx === 3 ? back : 0
            else if (k === 3) gDir = fpIdx === 0 ? 1 : fpIdx === 3 ? 1 - back : 0

            const isG = isGable && gDir ? 1 : 0
            gableEdges[k][i] = isG
            eaveEdges[k][i] = isG ? 0 : 1
          }
        }
      }
    }
  }

  // Realize exterior eave segments in Blender metres (matches `unit_edge` rotated by `k * pi/2`, scaled by W)
  const cosK = [1, 0, -1, 0]
  const sinK = [0, 1, 0, -1]
  for (let k = 0; k < 4; k++) {
    const ck = cosK[k]
    const sk = sinK[k]
    const halfW = W * 0.5
    // Start (-0.5, -0.5) * W and End (+0.5, -0.5) * W rotated by k * pi/2
    const sx = -halfW * ck - -halfW * sk
    const sy = -halfW * sk + -halfW * ck
    const ex = halfW * ck - -halfW * sk
    const ey = halfW * sk + -halfW * ck
    const ek = eaveEdges[k]

    for (let cz = 0; cz < NZ; cz++) {
      const zOff = cz * nxny
      for (let cy = 0; cy < NY; cy++) {
        const yOff = zOff + cy * NX
        const cellY = (cy + 0.5) * W
        for (let cx = 0; cx < NX; cx++) {
          const i = yOff + cx
          if (!ek[i]) continue
          const cellX = (cx - hx) * W
          eaveSegments.push({
            x1: cellX + sx,
            y1: cellY + sy,
            x2: cellX + ex,
            y2: cellY + ey,
            rz: cz
          })
        }
      }
    }
  }

  // ---- Standard module placement & landmark ridge snapping ---------------------------------------------------
  const midX = Math.floor(NX * 0.5)
  const midY = Math.floor(NY * 0.5)
  const centreBuilt = solid[midY * NX + midX]
  const lmTargetCy = midY * centreBuilt

  const modules: GdModulePlacement[] = []
  const clutter: GdClutterPlacement[] = []
  const landmarks: GdLandmarkInfo[] = []
  const unitScale: [number, number, number] = [W, H, W]

  const pushModule = (
    slot: GdModuleSlot,
    cx: number,
    cy: number,
    cz: number,
    k: number,
    bx: number,
    by: number,
    bz: number
  ): void => {
    modules.push({
      slot,
      cell: [cx, cy, cz],
      face: k,
      rotationY: k * (Math.PI * 0.5),
      blenderPosition: [bx, by, bz],
      position: blenderToThreePoint(bx, by, bz),
      scale: unitScale
    })
  }

  // 3x3 candidate grid offsets matching Blender `MeshGrid(Size=1, Vertices=3)`
  const candOffsets: readonly (readonly [number, number])[] = [
    [-0.5, -0.5],
    [0.0, -0.5],
    [0.5, -0.5],
    [-0.5, 0.0],
    [0.0, 0.0],
    [0.5, 0.0],
    [-0.5, 0.5],
    [0.0, 0.5],
    [0.5, 0.5]
  ]

  for (let cz = 0; cz < NZ; cz++) {
    const zOff = cz * nxny
    const cellZ = cz * H
    const isGround = cz === 0
    const isUpper = !isGround

    for (let cy = 0; cy < NY; cy++) {
      const yOff = zOff + cy * NX
      const cellY = (cy + 0.5) * W
      const altY = Math.floor(Math.abs(cy - hy) + 0.01) % 2

      for (let cx = 0; cx < NX; cx++) {
        const i = yOff + cx
        if (!solid[i]) continue

        const cellX = (cx - hx) * W
        const isRoof = roof[i] === 1
        const isCentreBay = cx === midX
        const isFrontGround = exposed[0][i] === 1 && isGround && cy === 0
        const altX = Math.floor(Math.abs(cx - hx) + 0.01) % 2
        const isFeature = isUpper && isCentreBay
        const isAttic = isRoof && isUpper
        const isLandmark = isRoof && isCentreBay && cy === lmTargetCy

        // Ground / Garage / Entrance
        if (isFrontGround) {
          const isGarage = cx === 0 && NX > 2.5 && !isCentreBay
          if (isCentreBay) {
            pushModule('entrance', cx, cy, cz, 0, cellX, cellY, cellZ)
          } else if (isGarage) {
            pushModule('garage', cx, cy, cz, 0, cellX, cellY, cellZ)
          } else {
            pushModule('ground', cx, cy, cz, 0, cellX, cellY, cellZ)
          }
        }

        // Flat roof cap module
        if (isRoof && isFlat) {
          pushModule('roof', cx, cy, cz, 0, cellX, cellY, cellZ)
        }

        // Landmark (with ridge-peak snapping on pitched roofs)
        if (isLandmark) {
          let bestS = -1e9
          let bestRd = 0.0
          let bestOx = 0.0
          let bestOy = 0.0
          if (!isFlat) {
            for (let ci = 0; ci < candOffsets.length; ci++) {
              const [ox, oy] = candOffsets[ci]
              const rd = evaluateRoofDistance(cellX + ox * W, cellY + oy * W, cz, eaveSegments)
              const score = rd - (ox * ox + oy * oy) * 0.002
              if (score > bestS) {
                bestS = score
                bestRd = rd
                bestOx = ox
                bestOy = oy
              }
            }
          }
          const lmDx = isFlat ? 0.0 : bestOx * W
          const lmDy = isFlat ? 0.0 : bestOy * W
          const lmRise = riseFromRoofDistance(bestRd, W, H, pitch, maxRise)
          const lmDz = isFlat ? 0.0 : lmRise + eaveLift + thickness * 0.5
          const finalBx = cellX + lmDx
          const finalBy = cellY + lmDy
          const finalBz = cellZ + lmDz

          landmarks.push({
            cell: [cx, cy, cz],
            cellCenterBlender: [cellX, cellY, cellZ],
            ridgeOffsetBlender: [lmDx, lmDy, lmDz],
            blenderPosition: [finalBx, finalBy, finalBz],
            position: blenderToThreePoint(finalBx, finalBy, finalBz),
            bestRoofDistance: bestRd
          })
          pushModule('landmark', cx, cy, cz, 0, finalBx, finalBy, finalBz)
        }

        // Directional modules across all 4 faces k = 0..3
        for (let k = 0; k < 4; k++) {
          const expK = exposed[k][i] === 1
          const expPrev = exposed[(k + 3) % 4][i] === 1

          const e = k === 0 ? expK && !isFrontGround : expK
          if (e) {
            if (k === 0 && isFeature) {
              pushModule('feature', cx, cy, cz, k, cellX, cellY, cellZ)
            } else if (isAttic) {
              pushModule('attic', cx, cy, cz, k, cellX, cellY, cellZ)
            } else {
              const isAlt = (k % 2 === 0 ? altX : altY) === 1
              pushModule(isAlt ? 'wall_alt' : 'wall', cx, cy, cz, k, cellX, cellY, cellZ)
            }
          }

          if (expK && isRoof) {
            pushModule('cornice', cx, cy, cz, k, cellX, cellY, cellZ)
          }
          if (expK && expPrev) {
            pushModule('corner', cx, cy, cz, k, cellX, cellY, cellZ)
          }
          if (expK && expPrev && isRoof) {
            pushModule('roof_corner', cx, cy, cz, k, cellX, cellY, cellZ)
          }
        }

        // Rooftop clutter on flat roofs (never on landmark's cell)
        if (isRoof && isFlat && !isLandmark && clutterCount > 0 && clutterDensity > 0) {
          const rf = blenderRandomFloat(i, seed + 101)
          if (rf < clutterDensity) {
            const rawIdx = blenderRandomInt(i, seed + 202, 0, 1000)
            const quarterTurn = blenderRandomInt(i, seed + 303, 0, 3)
            const bz = cellZ + H * roofHeight
            clutter.push({
              cell: [cx, cy, cz],
              pointIndex: i,
              rawVariantIndex: rawIdx,
              variantIndex: rawIdx % clutterCount,
              quarterTurn,
              rotationY: quarterTurn * (Math.PI * 0.5),
              blenderPosition: [cellX, cellY, bz],
              position: blenderToThreePoint(cellX, cellY, bz)
            })
          }
        }
      }
    }
  }

  return {
    options: opts,
    cellCount: count,
    target,
    occupancy: finalOcc,
    solid,
    roof,
    pitchedRoof,
    exposed,
    eaveEdges,
    gableEdges,
    eaveSegments,
    solidCount,
    modules,
    clutter,
    landmarks
  }
}
