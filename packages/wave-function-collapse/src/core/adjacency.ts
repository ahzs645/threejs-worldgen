/**
 * Tileset compilation: expands base tiles across their allowed quarter-turn Y rotations
 * and precomputes contiguous bitset adjacency tables and tag/tile bitmasks for fast propagation.
 *
 * Zero three.js imports.
 */
import {
  FACES,
  FACE_INDEX,
  OPPOSITE_FACE,
  RESERVED_TAGS,
  rotateSockets,
  socketsMatch,
  type Face,
  type LevelBounds,
  type Rotation,
  type TileSockets,
  type TilesetManifest
} from './contract.ts'

/** One concrete `(tile, rotation)` prototype produced by expanding a {@link TilesetManifest}. */
export interface ExpandedPrototype {
  /** Contiguous index `0 .. protoCount - 1` used inside solver bitsets. */
  readonly index: number
  /** Index of the source tile inside `manifest.tiles`. */
  readonly tileIndex: number
  /** Source tile identifier. */
  readonly tileId: string
  /** Quarter-turn CCW rotation about +Y (`0 | 1 | 2 | 3`). */
  readonly rotation: Rotation
  /** Positive sampling weight for entropy and weighted collapse. */
  readonly weight: number
  /** Rotated face sockets for all six directions. */
  readonly sockets: TileSockets
  /** Semantic tags inherited from the source tile. */
  readonly tags: readonly string[]
  /** Optional y-level restriction inherited from the source tile. */
  readonly levels?: LevelBounds
  /** `true` if this prototype carries the reserved `"air"` tag. */
  readonly isAir: boolean
  /** `true` if this prototype carries the reserved `"ground"` tag. */
  readonly isGround: boolean
}

/**
 * Precompiled, solver-ready tileset containing bitset adjacency matrices,
 * cached weights and `w * ln(w)` terms, and fast tag/tile bitmasks.
 */
export interface CompiledTileset {
  /** Source manifest. */
  readonly manifest: TilesetManifest
  /** Expanded `(tile, rotation)` prototypes. */
  readonly prototypes: readonly ExpandedPrototype[]
  /** Total number of expanded prototypes (`P`). */
  readonly protoCount: number
  /** Number of 32-bit words needed per domain bitset (`Math.ceil(P / 32)`). */
  readonly wordCount: number
  /**
   * Flat bitset table of compatible neighbor prototypes:
   * index `((faceIdx * protoCount + p) * wordCount + w)` holds bit `q & 31` iff
   * prototype `q` may sit adjacent to prototype `p` in direction `FACES[faceIdx]`.
   */
  readonly compatBits: Uint32Array
  /** Prototype sampling weights (`length = protoCount`). */
  readonly weights: Float64Array
  /** Precomputed `w * Math.log(w)` per prototype for Shannon entropy (`length = protoCount`). */
  readonly weightLogWeights: Float64Array
  /** Full domain mask with bits `0 .. protoCount - 1` set (`length = wordCount`). */
  readonly fullMask: Uint32Array
  /** Bitmask of all prototypes tagged `"air"` (`length = wordCount`). */
  readonly airMask: Uint32Array
  /** Bitmask per tag name (`tag -> Uint32Array(wordCount)`). */
  readonly tagMasks: ReadonlyMap<string, Uint32Array>
  /** Bitmask per base tile ID covering all of its expanded rotations (`tileId -> Uint32Array(wordCount)`). */
  readonly tileMasks: ReadonlyMap<string, Uint32Array>
  /** Look up the prototype index for `(tileId, rotation)`, or `-1` if absent. */
  protoIndex(tileId: string, rotation: Rotation): number
}

/**
 * Compile a {@link TilesetManifest} by expanding rotations and building bitset adjacency tables.
 */
export function compileTileset(manifest: TilesetManifest): CompiledTileset {
  const prototypes: ExpandedPrototype[] = []
  const protoLookup = new Map<string, number>()

  for (let tileIndex = 0; tileIndex < manifest.tiles.length; tileIndex++) {
    const tile = manifest.tiles[tileIndex]
    const weight = tile.weight !== undefined && tile.weight > 0 ? tile.weight : 1
    const rawRots = tile.rotations && tile.rotations.length > 0 ? tile.rotations : ([0] as readonly Rotation[])
    const seenRot = new Set<Rotation>()
    const tags = tile.tags ? [...tile.tags] : []
    const isAir = tags.includes(RESERVED_TAGS.air)
    const isGround = tags.includes(RESERVED_TAGS.ground)

    for (let i = 0; i < rawRots.length; i++) {
      const rotation = rawRots[i]
      if (seenRot.has(rotation)) continue
      seenRot.add(rotation)
      const index = prototypes.length
      prototypes.push({
        index,
        tileIndex,
        tileId: tile.id,
        rotation,
        weight,
        sockets: rotateSockets(tile.sockets, rotation),
        tags,
        levels: tile.levels,
        isAir,
        isGround
      })
      protoLookup.set(`${tile.id}#${rotation}`, index)
    }
  }

  const protoCount = prototypes.length
  const wordCount = Math.max(1, Math.ceil(protoCount / 32))
  const compatBits = new Uint32Array(6 * protoCount * wordCount)
  const weights = new Float64Array(protoCount)
  const weightLogWeights = new Float64Array(protoCount)
  const fullMask = new Uint32Array(wordCount)
  const airMask = new Uint32Array(wordCount)
  const tagMasks = new Map<string, Uint32Array>()
  const tileMasks = new Map<string, Uint32Array>()

  for (let p = 0; p < protoCount; p++) {
    const proto = prototypes[p]
    const w = proto.weight
    weights[p] = w
    weightLogWeights[p] = w * Math.log(w)

    const word = p >>> 5
    const bit = 1 << (p & 31)
    fullMask[word] |= bit
    if (proto.isAir) airMask[word] |= bit

    let tileMask = tileMasks.get(proto.tileId)
    if (!tileMask) {
      tileMask = new Uint32Array(wordCount)
      tileMasks.set(proto.tileId, tileMask)
    }
    tileMask[word] |= bit

    for (let t = 0; t < proto.tags.length; t++) {
      const tag = proto.tags[t]
      let mask = tagMasks.get(tag)
      if (!mask) {
        mask = new Uint32Array(wordCount)
        tagMasks.set(tag, mask)
      }
      mask[word] |= bit
    }
  }

  // Group prototypes by socket on opposite face per direction so table construction is fast even for large tilesets.
  for (let faceIdx = 0; faceIdx < 6; faceIdx++) {
    const face = FACES[faceIdx]
    const opp = OPPOSITE_FACE[face]
    const faceOffset = faceIdx * protoCount * wordCount

    // Deduplicate opposite-face sockets to avoid redundant string comparisons.
    const byOppSocket = new Map<string, Uint32Array>()
    for (let q = 0; q < protoCount; q++) {
      const s = prototypes[q].sockets[opp]
      let mask = byOppSocket.get(s)
      if (!mask) {
        mask = new Uint32Array(wordCount)
        byOppSocket.set(s, mask)
      }
      mask[q >>> 5] |= 1 << (q & 31)
    }

    // Cache merged compatibility mask by source socket string.
    const byMySocket = new Map<string, Uint32Array>()
    for (let p = 0; p < protoCount; p++) {
      const mySocket = prototypes[p].sockets[face]
      let merged = byMySocket.get(mySocket)
      if (!merged) {
        merged = new Uint32Array(wordCount)
        for (const [oppSocket, mask] of byOppSocket) {
          if (socketsMatch(face, mySocket, oppSocket)) {
            for (let w = 0; w < wordCount; w++) merged[w] |= mask[w]
          }
        }
        byMySocket.set(mySocket, merged)
      }
      const dst = faceOffset + p * wordCount
      for (let w = 0; w < wordCount; w++) {
        compatBits[dst + w] = merged[w]
      }
    }
  }

  return {
    manifest,
    prototypes,
    protoCount,
    wordCount,
    compatBits,
    weights,
    weightLogWeights,
    fullMask,
    airMask,
    tagMasks,
    tileMasks,
    protoIndex(tileId: string, rotation: Rotation): number {
      return protoLookup.get(`${tileId}#${rotation}`) ?? -1
    }
  }
}

/**
 * Test whether prototype `protoB` may sit adjacent to `protoA` in direction `face`
 * using the compiled bitset table.
 */
export function arePrototypesCompatible(
  compiled: CompiledTileset,
  face: Face,
  protoA: number,
  protoB: number
): boolean {
  const faceIdx = FACE_INDEX[face]
  const offset = (faceIdx * compiled.protoCount + protoA) * compiled.wordCount + (protoB >>> 5)
  return (compiled.compatBits[offset] & (1 << (protoB & 31))) !== 0
}
