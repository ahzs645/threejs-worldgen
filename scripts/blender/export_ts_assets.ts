/**
 * Exports trees (threejs-trees), cars (threejs-vehicles) and street props (threejs-props) as plain JSON meshes for
 * the Blender city street (ts_assets.py imports them).
 *
 *     node --conditions=worldgen-source scripts/blender/export_ts_assets.ts scripts/blender/assets
 *
 * Every mesh is already in Blender space (+z up, metres): position, normal, colour (linear rgb), uv (trees & props),
 * index, and a material key per triangle. Arrays are base64 of little-endian Float32 / Uint32.
 *
 * Axes. three.js is +y up. Cars: three (x, y, z) → Blender (z, x, y), so forward (+z) becomes +X. Props and trees:
 * three (x, y, z) → Blender (x, −z, y), so a prop's front (+z, towards the road) faces −Y.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Euler, Matrix3, Matrix4, Quaternion, Vector3 } from 'three'
import { buildProp, shapeData, type PropKind } from 'threejs-props'
import { generateTree, getTreePBRMaterialData, streetTrees, type StreetTreeName } from 'threejs-trees'
import { FINISH, buildVehicle, rgb, type VehicleModel } from 'threejs-vehicles'

type Mesh = {
  name: string
  position: string
  normal?: string
  color: string
  uv?: string
  index: string
  mats: string[]
  tri: number[]
}

const b64 = (a: Float32Array | Uint32Array) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64')
const u8b64 = (a: Uint8Array) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64')
const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)

/** Accumulates triangles with a material key each, in Blender space. */
class Acc {
  pos: number[] = []
  nor: number[] = []
  col: number[] = []
  uv: number[] = []
  idx: number[] = []
  mats: string[] = []
  tri: number[] = []
  toBlender: (v: Vector3) => [number, number, number]
  constructor(toBlender: (v: Vector3) => [number, number, number]) {
    this.toBlender = toBlender
  }
  mat(key: string) {
    let i = this.mats.indexOf(key)
    if (i < 0) i = this.mats.push(key) - 1
    return i
  }
  /** Adds an indexed mesh; `key(vertex)` picks each triangle's material from its first vertex. */
  add(
    pos: ArrayLike<number>,
    index: ArrayLike<number> | null,
    m: Matrix4,
    color: (i: number) => [number, number, number],
    key: (i: number) => string,
    uv?: ArrayLike<number>,
    normal?: ArrayLike<number>
  ) {
    const base = this.pos.length / 3
    const v = new Vector3()
    const nv = new Vector3()
    const nm = normal ? new Matrix3().getNormalMatrix(m) : null
    const n = pos.length / 3
    for (let i = 0; i < n; i++) {
      v.set(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]).applyMatrix4(m)
      this.pos.push(...this.toBlender(v))
      if (normal && nm) {
        nv.set(normal[i * 3], normal[i * 3 + 1], normal[i * 3 + 2]).applyMatrix3(nm)
        if (nv.lengthSq() > 1e-12) nv.normalize()
        else nv.set(0, 1, 0)
        this.nor.push(...this.toBlender(nv))
      }
      this.col.push(...color(i))
      if (uv) this.uv.push(uv[i * 2], uv[i * 2 + 1])
    }
    const ix = index ?? Array.from({ length: n }, (_, i) => i)
    for (let t = 0; t < ix.length; t += 3) {
      this.idx.push(base + ix[t], base + ix[t + 1], base + ix[t + 2])
      this.tri.push(this.mat(key(ix[t])))
    }
  }
  done(name: string): Mesh {
    return {
      name,
      position: b64(new Float32Array(this.pos)),
      ...(this.nor.length ? { normal: b64(new Float32Array(this.nor)) } : {}),
      color: b64(new Float32Array(this.col)),
      ...(this.uv.length ? { uv: b64(new Float32Array(this.uv)) } : {}),
      index: b64(new Uint32Array(this.idx)),
      mats: this.mats,
      tri: this.tri
    }
  }
}

const carAxes = (v: Vector3): [number, number, number] => [v.z, v.x, v.y]
const propAxes = (v: Vector3): [number, number, number] => [v.x, -v.z, v.y]

// ---- trees --------------------------------------------------------------------------------------------------------

const TREES: [string, StreetTreeName, number][] = [
  ['Tree Maple', 'maple', 11],
  ['Tree Oak', 'oak', 4],
  ['Tree Beech', 'beech', 9],
  ['Tree Birch', 'birch', 2],
  ['Tree Apple', 'apple', 5],
  ['Tree Cypress', 'cypress', 3]
]

function buildTrees() {
  const treeList: (Mesh & { leafShape: string; barkKey: string })[] = []
  const leaves: Record<
    string,
    {
      size: number
      rgba: string
      normal: string
      orm: string
      transmission: string
      transmissionFactor: number
      ior: number
      specularFactor: number
      normalScale: number
      alphaCutoff: number
      sheen: {
        colorFactor: [number, number, number]
        roughnessFactor: number
      }
      diffuseTransmission: {
        diffuseTransmissionFactor: number
        diffuseTransmissionColorFactor: [number, number, number]
      }
    }
  > = {}
  const barks: Record<
    string,
    {
      size: number
      rgba: string
      normal: string
      orm: string
      normalScale: number
      roughnessFactor: number
      metallicFactor: number
      occlusionStrength: number
    }
  > = {}

  const identity = new Matrix4()
  for (const [name, sp, seed] of TREES) {
    const params = streetTrees[sp]
    const g = generateTree(params, seed, { detail: 0.85, height: params.height })
    const acc = new Acc(propAxes)
    for (const [part, key] of [
      [g.trunk, 'bark'],
      [g.leaves, 'leaf'],
      [g.fruit, 'fruit']
    ] as const) {
      if (!part) continue
      const posArr = part.getAttribute('position').array
      const c = part.getAttribute('color').array
      const uv = part.getAttribute('uv').array
      const nor = part.getAttribute('normal').array
      if (key === 'bark') {
        // Strip the subterranean slope-burial skirt (y < 0) so the flared root collar sits flush on z = 0 in Blender/GLB
        // without leaving loose sub-zero vertices that would lift the grounded GLB off its flare.
        const rawIdx = part.index?.array ?? Array.from({ length: posArr.length / 3 }, (_, i) => i)
        const remap = new Int32Array(posArr.length / 3).fill(-1)
        const fPos: number[] = []
        const fCol: number[] = []
        const fUv: number[] = []
        const fNor: number[] = []
        const fIdx: number[] = []
        let nextV = 0
        for (let t = 0; t < rawIdx.length; t += 3) {
          const a = rawIdx[t],
            b = rawIdx[t + 1],
            d = rawIdx[t + 2]
          if (posArr[a * 3 + 1] < -1e-4 || posArr[b * 3 + 1] < -1e-4 || posArr[d * 3 + 1] < -1e-4) continue
          for (const vi of [a, b, d]) {
            let nv = remap[vi]
            if (nv < 0) {
              nv = nextV++
              remap[vi] = nv
              fPos.push(posArr[vi * 3], Math.max(0, posArr[vi * 3 + 1]), posArr[vi * 3 + 2])
              fCol.push(c[vi * 3], c[vi * 3 + 1], c[vi * 3 + 2])
              fUv.push(uv[vi * 2], uv[vi * 2 + 1])
              fNor.push(nor[vi * 3], nor[vi * 3 + 1], nor[vi * 3 + 2])
            }
            fIdx.push(nv)
          }
        }
        acc.add(
          fPos,
          fIdx,
          identity,
          (i) => [fCol[i * 3], fCol[i * 3 + 1], fCol[i * 3 + 2]],
          () => key,
          fUv,
          fNor
        )
      } else {
        acc.add(
          posArr,
          part.index?.array ?? null,
          identity,
          (i) => [c[i * 3], c[i * 3 + 1], c[i * 3 + 2]],
          () => key,
          uv,
          nor
        )
      }
    }

    const pbr = getTreePBRMaterialData(params, { leafSize: 1024, barkSize: 1024 })
    const leafShape = pbr.leaves.leafShape
    const barkKey = sp

    if (!leaves[leafShape]) {
      leaves[leafShape] = {
        size: pbr.leaves.textures.albedo.size,
        rgba: u8b64(pbr.leaves.textures.albedo.data),
        normal: u8b64(pbr.leaves.textures.normal.data),
        orm: u8b64(pbr.leaves.textures.metallicRoughness.data),
        transmission: u8b64(pbr.leaves.textures.transmission.data),
        transmissionFactor: pbr.leaves.transmission.factor,
        ior: pbr.leaves.ior,
        specularFactor: pbr.leaves.specularFactor,
        normalScale: pbr.leaves.normalScale,
        alphaCutoff: pbr.leaves.alphaCutoff,
        sheen: pbr.leaves.sheen,
        diffuseTransmission: pbr.leaves.diffuseTransmission
      }
    }

    if (!barks[barkKey]) {
      barks[barkKey] = {
        size: pbr.bark.textures.albedo.size,
        rgba: u8b64(pbr.bark.textures.albedo.data),
        normal: u8b64(pbr.bark.textures.normal.data),
        orm: u8b64(pbr.bark.textures.metallicRoughness.data),
        normalScale: pbr.bark.normalScale,
        roughnessFactor: pbr.bark.roughnessFactor,
        metallicFactor: pbr.bark.metallicFactor,
        occlusionStrength: pbr.bark.occlusionStrength
      }
    }

    treeList.push({ ...acc.done(name), leafShape, barkKey })
  }

  return { trees: treeList, leaves, barks }
}

// ---- cars ---------------------------------------------------------------------------------------------------------

const CARS: [string, string, number][] = [
  ['Car Sedan', 'sedan', 3],
  ['Car Hatchback', 'hatchback', 8],
  ['Car SUV', 'suv', 5],
  ['Car Van', 'van', 2],
  ['Car Compact', 'compact', 6],
  ['Car Retro Wagon', 'retroWagon', 4],
  ['Car Vintage', 'vintage', 9],
  ['Car Sedan Two', 'sedan', 12]
]

/** Classifies a vehicle triangle vertex into a GLB-safe PBR material key. */
function vehicleMatKey(
  paint: number,
  glow: number,
  finish: number,
  col: [number, number, number],
  isWheel: boolean,
  isTractor: boolean,
  isTrailer: boolean
): string {
  if (glow > 0.5) return 'glow'
  const f = Math.round(finish)
  if (f === FINISH.glass) {
    if (glow > 0.425) return 'car_drl'
    if (glow > 0.3) {
      if (col[0] > 0.08 && col[1] < 0.03) return 'car_tail'
      if (col[0] > 0.18 && col[1] >= 0.03 && col[2] < 0.06) return 'car_amber'
      return 'car_lens'
    }
    return isTractor || glow <= 0.001 ? 'clear_glass' : 'car_glass'
  }
  if (f === FINISH.chrome) return 'chrome'
  if (f === FINISH.brushed) return 'car_alloy'
  if (f === FINISH.rubber) {
    if (isWheel) return isTractor ? 'tractor_rubber' : 'car_rubber'
    return 'car_plastic'
  }
  if (paint > 0.5) return isTractor ? 'tractor_paint' : 'car_paint'
  // Plain unpainted surfaces: detect honeycomb grille mesh (#101218), hay bales, oak trailer planks, and cast iron.
  if (col[0] < 0.0065 && col[1] < 0.007 && col[2] < 0.011 && col[2] > col[0] * 1.65) return 'car_grille'
  if (isTrailer) {
    if (col[0] > 0.32 && col[1] > 0.18 && col[2] < 0.14) return 'tractor_hay'
    if (col[0] > 0.07 && col[0] < 0.25 && col[1] > 0.04 && col[2] < 0.06) return 'wood'
  }
  if (isTractor && !isWheel && col[0] > 0.032 && col[0] < 0.085 && Math.abs(col[0] - col[2]) < 0.015) {
    return 'cast_paint'
  }
  return 'car_trim'
}

/** GLB-surviving per-vertex weathering for road cars (subtle sill/wheel-arch road dust & underbody AO). */
function weatherCarVertex(
  baseLin: [number, number, number],
  key: string,
  bx: number,
  by: number,
  bz: number,
  nx: number,
  ny: number,
  nz: number,
  wheelXs: number[],
  wheelR: number
): [number, number, number] {
  if (
    key === 'car_glass' ||
    key === 'clear_glass' ||
    key === 'car_lens' ||
    key === 'car_tail' ||
    key === 'car_amber' ||
    key === 'car_drl' ||
    key === 'chrome' ||
    key === 'car_grille' ||
    key === 'glow'
  ) {
    return baseLin
  }
  // Keep white license plates crisp.
  if (key === 'car_trim' && baseLin[0] > 0.65 && baseLin[1] > 0.65 && baseLin[2] > 0.65) return baseLin
  // Keep recessed dark panel gaps crisp dark.
  if (key === 'car_trim' && baseLin[0] < 0.012 && baseLin[1] < 0.012 && baseLin[2] < 0.012) return baseLin

  let c: [number, number, number] = [baseLin[0], baseLin[1], baseLin[2]]
  const f = field3(bx * 0.9, by * 0.9, bz * 1.1)

  if (key === 'car_rubber') {
    // Subtle dusty tread sheen near ground / outer tread while keeping sidewalls rich satin black.
    const treadDust = clamp01((0.14 + 0.04 * f - bz) / 0.14) * 0.18 + clamp01(1 - Math.abs(ny)) * 0.12
    c = lerp3(c, [0.052, 0.048, 0.043], treadDust)
    return [clamp01(c[0]), clamp01(c[1]), clamp01(c[2])]
  }

  // Gentle underbody / downward-facing ambient occlusion.
  const aoMul = nz < -0.22 ? 0.88 + 0.12 * clamp01((nz + 1) / 0.78) : 1.0
  c = [c[0] * aoMul, c[1] * aoMul, c[2] * aoMul]

  // Light road-dust mist along lower sills (z = 0.10..0.38 m) and behind wheel arches.
  const nearWheel = wheelXs.some((wx) => Math.abs(bx - wx) < wheelR * 1.65)
  const dustTop = nearWheel ? 0.44 : 0.34
  const hNorm = clamp01((dustTop + 0.045 * f - bz) / (dustTop - 0.08))
  if (hNorm > 0 && (key === 'car_paint' || key === 'car_plastic' || key === 'car_alloy')) {
    const strength =
      key === 'car_plastic'
        ? nearWheel
          ? 0.34
          : 0.24
        : key === 'car_alloy'
          ? 0.12
          : nearWheel
            ? 0.25
            : 0.17
    const dustCol: [number, number, number] = key === 'car_plastic' ? [0.085, 0.078, 0.068] : [0.155, 0.142, 0.124]
    c = lerp3(c, dustCol, hNorm * hNorm * strength)
  }

  return [clamp01(c[0]), clamp01(c[1]), clamp01(c[2])]
}

/** GLB-surviving per-vertex weathering for farm tractors & implements (worn paint, field mud on tyres & lower body). */
function weatherTractorVertex(
  baseLin: [number, number, number],
  key: string,
  bx: number,
  by: number,
  bz: number,
  nx: number,
  ny: number,
  nz: number,
  isWheel: boolean,
  isTrailer: boolean
): [number, number, number] {
  if (
    key === 'clear_glass' ||
    key === 'car_glass' ||
    key === 'car_lens' ||
    key === 'car_tail' ||
    key === 'car_amber' ||
    key === 'car_drl' ||
    key === 'chrome' ||
    key === 'car_grille' ||
    key === 'glow'
  ) {
    return baseLin
  }
  let c: [number, number, number] = [baseLin[0], baseLin[1], baseLin[2]]
  const f = field3(bx * 0.85, by * 0.85, bz * 0.95)
  const fHi = field3(bx * 2.1 + 1.3, by * 2.1 - 0.7, bz * 2.4)

  // Subtle underside AO and broad outdoor tonal variation (calm, no camo noise).
  const aoMul = nz < -0.25 ? 0.86 + 0.14 * clamp01((nz + 1) / 0.75) : 1.0
  const sunLift = nz > 0.6 && key === 'tractor_paint' ? 1.045 : 1.0
  const tonal = aoMul * sunLift * (1 + f * 0.045)
  c = [c[0] * tonal, c[1] * tonal, c[2] * tonal]

  if (key === 'tractor_hay') {
    const shade = 0.92 + 0.08 * clamp01((nz + 0.6) / 1.4) + 0.045 * f
    return [clamp01(c[0] * shade), clamp01(c[1] * shade), clamp01(c[2] * shade)]
  }

  const mudCol: [number, number, number] = [0.095, 0.066, 0.042]
  const dryDustCol: [number, number, number] = [0.145, 0.112, 0.078]

  if (key === 'tractor_rubber') {
    // Dried field mud & soil packed on tread lugs and splashed onto lower sidewalls.
    const lowMud = clamp01((0.55 + 0.14 * f - bz) / 0.55)
    const treadMask = clamp01(1 - Math.abs(ny) * 1.15)
    const mudAmt = clamp01(treadMask * (0.42 + 0.22 * clamp01(fHi + 0.35)) + lowMud * lowMud * 0.32)
    c = lerp3(c, mudCol, mudAmt * 0.72)
    return [clamp01(c[0]), clamp01(c[1]), clamp01(c[2])]
  }

  // Lower-body mud & dried earth splatter on axles, steps, chassis, ballast weights, mudguards, plough & trailer.
  const mudTop = isTrailer ? 1.05 : 1.28
  const hNorm = clamp01((mudTop + 0.14 * f + 0.06 * fHi - bz) / (mudTop - 0.1))
  if (hNorm > 0) {
    const strength =
      key === 'tractor_paint'
        ? 0.42
        : key === 'car_plastic' || key === 'cast_paint' || key === 'car_trim'
          ? 0.52
          : key === 'car_alloy'
            ? 0.38
            : 0.32
    const mixCol = bz < 0.55 ? mudCol : dryDustCol
    c = lerp3(c, mixCol, hNorm * hNorm * strength)
  }

  // Tractor bonnet & fender wear: subtle sun-faded crown + slight edge/nose scuffing & engine-bay oil darkening.
  if (key === 'tractor_paint' && !isTrailer) {
    const hoodDust = clamp01((1.65 + 0.1 * f - bz) / 0.75) * 0.16
    c = lerp3(c, dryDustCol, hoodDust)
    // Subtle dark soot/oil grime along engine side vents and lower bonnet seams.
    if (bx > 0.2 && bx < 2.2 && bz > 1.05 && bz < 1.75 && Math.abs(by) > 0.38) {
      const ventGrime = clamp01((0.45 + fHi) * 0.45) * 0.16
      c = lerp3(c, [0.04, 0.034, 0.028], ventGrime)
    }
  }

  return [clamp01(c[0]), clamp01(c[1]), clamp01(c[2])]
}

/** Emits a vehicle triangle with optional subdivision (for smooth mud/dirt gradients) and metric/wheel UVs. */
function emitVehicleTri(
  acc: Acc,
  matIdx: number,
  key: string,
  isWheel: boolean,
  isTractor: boolean,
  isTrailer: boolean,
  wheelXs: number[],
  wheelR: number,
  v0: [number, number, number],
  v1: [number, number, number],
  v2: [number, number, number],
  n0: [number, number, number],
  n1: [number, number, number],
  n2: [number, number, number],
  c0: [number, number, number],
  c1: [number, number, number],
  c2: [number, number, number],
  u0: [number, number] | null,
  u1: [number, number] | null,
  u2: [number, number] | null,
  depth: number
) {
  const maxSubdiv = isWheel ? 0 : 2
  if (depth < maxSubdiv) {
    const d01 = Math.hypot(v1[0] - v0[0], v1[1] - v0[1], v1[2] - v0[2])
    const d12 = Math.hypot(v2[0] - v1[0], v2[1] - v1[1], v2[2] - v1[2])
    const d20 = Math.hypot(v0[0] - v2[0], v0[1] - v2[1], v0[2] - v2[2])
    const maxEdge = Math.max(d01, d12, d20)
    const minZ = Math.min(v0[2], v1[2], v2[2])
    const lowBand = isTractor ? 1.38 : 0.52
    const limit = minZ < lowBand ? (isTractor ? 0.26 : 0.22) : 0.95
    if (maxEdge > limit) {
      const mid3 = (a: [number, number, number], b: [number, number, number]): [number, number, number] => [
        (a[0] + b[0]) * 0.5,
        (a[1] + b[1]) * 0.5,
        (a[2] + b[2]) * 0.5
      ]
      const midN = (a: [number, number, number], b: [number, number, number]): [number, number, number] => {
        const mx = a[0] + b[0],
          my = a[1] + b[1],
          mz = a[2] + b[2]
        const l = Math.hypot(mx, my, mz) || 1
        return [mx / l, my / l, mz / l]
      }
      if (d01 >= d12 && d01 >= d20) {
        const vm = mid3(v0, v1),
          nm = midN(n0, n1),
          cm = mid3(c0, c1)
        emitVehicleTri(acc, matIdx, key, isWheel, isTractor, isTrailer, wheelXs, wheelR, v0, vm, v2, n0, nm, n2, c0, cm, c2, null, null, null, depth + 1)
        emitVehicleTri(acc, matIdx, key, isWheel, isTractor, isTrailer, wheelXs, wheelR, vm, v1, v2, nm, n1, n2, cm, c1, c2, null, null, null, depth + 1)
        return
      }
      if (d12 >= d01 && d12 >= d20) {
        const vm = mid3(v1, v2),
          nm = midN(n1, n2),
          cm = mid3(c1, c2)
        emitVehicleTri(acc, matIdx, key, isWheel, isTractor, isTrailer, wheelXs, wheelR, v0, v1, vm, n0, n1, nm, c0, c1, cm, null, null, null, depth + 1)
        emitVehicleTri(acc, matIdx, key, isWheel, isTractor, isTrailer, wheelXs, wheelR, v0, vm, v2, n0, nm, n2, c0, cm, c2, null, null, null, depth + 1)
        return
      }
      const vm = mid3(v2, v0),
        nm = midN(n2, n0),
        cm = mid3(c2, c0)
      emitVehicleTri(acc, matIdx, key, isWheel, isTractor, isTrailer, wheelXs, wheelR, v0, v1, vm, n0, n1, nm, c0, c1, cm, null, null, null, depth + 1)
      emitVehicleTri(acc, matIdx, key, isWheel, isTractor, isTrailer, wheelXs, wheelR, vm, v1, v2, nm, n1, n2, cm, c1, c2, null, null, null, depth + 1)
      return
    }
  }

  let uvTri: [[number, number], [number, number], [number, number]]
  if (u0 && u1 && u2) {
    // Fix circumferential seam wraparound on cylindrical tyre UVs (period = 6.0).
    let a0 = u0[0],
      a1 = u1[0],
      a2 = u2[0]
    const mx = Math.max(a0, a1, a2)
    if (mx - Math.min(a0, a1, a2) > 3.0) {
      if (mx - a0 > 3.0) a0 += 6.0
      if (mx - a1 > 3.0) a1 += 6.0
      if (mx - a2 > 3.0) a2 += 6.0
    }
    uvTri = [
      [a0, u0[1]],
      [a1, u1[1]],
      [a2, u2[1]]
    ]
  } else {
    const uvScale =
      key === 'car_grille'
        ? 6.2
        : key === 'car_plastic'
          ? 4.6
          : key === 'car_paint'
            ? 2.4
            : key === 'tractor_paint'
              ? 1.8
              : key === 'car_alloy'
                ? 3.0
                : key === 'tractor_hay'
                  ? 1.5
                  : key === 'wood'
                    ? 1.35
                    : 2.0
    const fnx = Math.abs(n0[0] + n1[0] + n2[0])
    const fny = Math.abs(n0[1] + n1[1] + n2[1])
    const fnz = Math.abs(n0[2] + n1[2] + n2[2])
    const proj = (v: [number, number, number]): [number, number] => {
      if (key === 'wood') {
        // Run wood grain lengthwise along trailer X (vehicle forward axis in Blender space).
        if (fnz >= fnx && fnz >= fny) return [v[1] * uvScale, v[0] * uvScale]
        if (fny >= fnx) return [v[2] * uvScale, v[0] * uvScale]
        return [v[1] * uvScale, v[2] * uvScale]
      }
      if (key === 'tractor_hay') {
        // Wrap straw fibers circumferentially around the Y-axis bales in Blender space.
        if (fny >= fnx && fny >= fnz) return [v[0] * uvScale, v[2] * uvScale]
        return [v[1] * uvScale, (v[0] + v[2]) * uvScale]
      }
      if (fnz >= fnx && fnz >= fny) return [v[0] * uvScale, v[1] * uvScale]
      if (fnx >= fny) return [v[1] * uvScale, v[2] * uvScale]
      return [v[0] * uvScale, v[2] * uvScale]
    }
    uvTri = [proj(v0), proj(v1), proj(v2)]
  }

  const base = acc.pos.length / 3
  const verts: [[number, number, number], [number, number, number], [number, number, number], [number, number]][] = [
    [v0, n0, c0, uvTri[0]],
    [v1, n1, c1, uvTri[1]],
    [v2, n2, c2, uvTri[2]]
  ]
  for (const [v, n, c, u] of verts) {
    acc.pos.push(v[0], v[1], v[2])
    acc.nor.push(n[0], n[1], n[2])
    const wc = isTractor
      ? weatherTractorVertex(c, key, v[0], v[1], v[2], n[0], n[1], n[2], isWheel, isTrailer)
      : weatherCarVertex(c, key, v[0], v[1], v[2], n[0], n[1], n[2], wheelXs, wheelR)
    acc.col.push(wc[0], wc[1], wc[2])
    acc.uv.push(u[0], u[1])
  }
  acc.idx.push(base, base + 1, base + 2)
  acc.tri.push(matIdx)
}

/** Appends every part of `model` at every mount (shifted along vehicle +z by `zOffset`), with PBR keys, UVs & weathering. */
function appendVehicleParts(
  acc: Acc,
  model: VehicleModel,
  seed: number,
  zOffset = 0,
  isTractor = false,
  isTrailer = false
) {
  const tint = rgb(model.palette[seed % model.palette.length])
  // Collect wheel axle positions in Blender X (= vehicle z + zOffset) & tyre radius for wheel-arch spray weathering.
  const wheelXs: number[] = []
  let wheelR = 0.35
  for (const part of model.parts) {
    if (part.name === 'wheel' || part.name === 'frontWheel' || part.name === 'dual') {
      wheelR = Math.max(wheelR, (part.mesh.bounds[4] - part.mesh.bounds[1]) * 0.5)
      for (const mt of part.mounts) {
        const wx = mt.position[2] + zOffset
        if (!wheelXs.some((x) => Math.abs(x - wx) < 0.1)) wheelXs.push(wx)
      }
    }
  }

  const tv = new Vector3()
  const tn = new Vector3()
  for (const part of model.parts) {
    const { position, normal, color, style: st, index, bounds } = part.mesh
    const isWheel = part.name === 'wheel' || part.name === 'frontWheel' || part.name === 'dual'
    const nVerts = position.length / 3
    const halfW = Math.max(0.05, (bounds[3] - bounds[0]) * 0.5)
    const outerR = Math.max(0.12, (bounds[4] - bounds[1]) * 0.5)

    // Precompute per-vertex wheel-local 2-zone tyre UVs (v in [0.04..0.48] sidewall, [0.54..0.96] tread).
    let wheelUv: [number, number][] | null = null
    if (isWheel) {
      wheelUv = new Array(nVerts)
      for (let i = 0; i < nVerts; i++) {
        const lx = position[i * 3],
          ly = position[i * 3 + 1],
          lz = position[i * 3 + 2]
        const lnx = normal[i * 3]
        const rad = Math.hypot(ly, lz) / outerR
        const ang = (Math.atan2(lz, ly) / (Math.PI * 2) + 1) % 1
        const u = ang * 6.0
        const isTread = Math.abs(lnx) < 0.45 && rad > 0.85
        const v = isTread
          ? 0.54 + clamp01(lx / (2 * halfW) + 0.5) * 0.42
          : 0.04 + clamp01((rad - 0.46) / 0.5) * 0.44
        wheelUv[i] = [u, v]
      }
    }

    const vCol: [number, number, number][] = new Array(nVerts)
    const vKey: string[] = new Array(nVerts)
    for (let i = 0; i < nVerts; i++) {
      const p = st[i * 3]
      const c: [number, number, number] = [
        color[i * 3] * (1 - p) + tint[0] * p,
        color[i * 3 + 1] * (1 - p) + tint[1] * p,
        color[i * 3 + 2] * (1 - p) + tint[2] * p
      ]
      vCol[i] = c
      vKey[i] = vehicleMatKey(p, st[i * 3 + 1], st[i * 3 + 2], c, isWheel, isTractor, isTrailer)
    }

    for (const mount of part.mounts) {
      const r = mount.rotation ?? [0, 0, 0]
      const m = new Matrix4().compose(
        new Vector3(mount.position[0], mount.position[1], mount.position[2] + zOffset),
        new Quaternion().setFromEuler(new Euler(r[0], r[1], r[2], 'YXZ')),
        new Vector3(1, 1, 1)
      )
      const nm = new Matrix3().getNormalMatrix(m)
      const bPos: [number, number, number][] = new Array(nVerts)
      const bNor: [number, number, number][] = new Array(nVerts)
      for (let i = 0; i < nVerts; i++) {
        tv.set(position[i * 3], position[i * 3 + 1], position[i * 3 + 2]).applyMatrix4(m)
        bPos[i] = carAxes(tv)
        tn.set(normal[i * 3], normal[i * 3 + 1], normal[i * 3 + 2]).applyMatrix3(nm)
        if (tn.lengthSq() > 1e-12) tn.normalize()
        else tn.set(0, 1, 0)
        bNor[i] = carAxes(tn)
      }
      for (let t = 0; t < index.length; t += 3) {
        const i0 = index[t],
          i1 = index[t + 1],
          i2 = index[t + 2]
        const key = vKey[i0]
        const matIdx = acc.mat(key)
        const useWheelUv = wheelUv !== null && (key === 'car_rubber' || key === 'tractor_rubber')
        emitVehicleTri(
          acc,
          matIdx,
          key,
          isWheel,
          isTractor,
          isTrailer,
          wheelXs,
          wheelR,
          bPos[i0],
          bPos[i1],
          bPos[i2],
          bNor[i0],
          bNor[i1],
          bNor[i2],
          vCol[i0],
          vCol[i1],
          vCol[i2],
          useWheelUv ? wheelUv![i0] : null,
          useWheelUv ? wheelUv![i1] : null,
          useWheelUv ? wheelUv![i2] : null,
          0
        )
      }
    }
  }
}

/** A vehicle baked into one mesh: every part at every mount, painted parts tinted from the model's palette. */
function vehicle(name: string, model: VehicleModel, seed: number) {
  const acc = new Acc(carAxes)
  appendVehicleParts(acc, model, seed, 0, false, false)
  return { ...acc.done(name), style: model.style, size: model.size }
}

const cars = () => CARS.map(([name, style, seed]) => vehicle(name, buildVehicle('car', { style }, seed), seed))

// ---- farm ---------------------------------------------------------------------------------------------------------

const TRACTORS: [string, Record<string, string>, number][] = [
  ['Tractor Cab', { cab: 'cab', implement: 'none' }, 3],
  ['Tractor Plough', { cab: 'cab', implement: 'plough' }, 7],
  ['Tractor Hay', { cab: 'rops', implement: 'trailer', load: 'hay' }, 11]
]

const tractors = () =>
  TRACTORS.map(([name, params, seed]) => {
    const model = buildVehicle('tractor', params, seed)
    const acc = new Acc(carAxes)
    appendVehicleParts(acc, model, seed, 0, true, false)
    if (params.implement === 'trailer' && model.hitch?.coupling !== undefined) {
      const tr = buildVehicle('tractor', { ...params, piece: 'trailer' }, seed)
      appendVehicleParts(acc, tr, seed, model.hitch.coupling - (tr.hitch?.kingpin ?? 0), true, true)
    }
    return { ...acc.done(name), style: model.style, size: model.size }
  })

// ---- props --------------------------------------------------------------------------------------------------------

const PROPS: [string, PropKind, string, number, number?][] = [
  ['Fence Rail', 'fence', 'rail', 3, 3],
  ['Fence Picket', 'fence', 'picket', 4, 3],
  ['Traffic Light', 'traffic-light', 'mast', 1],
  ['Traffic Light Post', 'traffic-light', 'post', 1],
  ['Stop Sign', 'sign', 'stop', 1],
  ['Hydrant', 'hydrant', 'us', 1],
  ['Street Lamp', 'street-light', 'cobra', 2],
  ['Bench', 'bench', 'wood', 1],
  ['Bin', 'bin', 'metal', 1],
  ['Mailbox', 'mailbox-us', '', 1],
  ['Bus Stop', 'bus-stop', 'shelter', 1],
  ['Storm Drain', 'storm-drain', 'curb', 1],
  ['Storm Drain Grate', 'storm-drain', 'grate', 2],
  ['Manhole', 'manhole', 'iron', 1],
  ['Manhole Utility', 'manhole', 'utility', 2],
  ['Street Name Sign', 'street-name-sign', 'cross', 1],
  ['Speed Limit Sign', 'speed-limit-sign', '35', 1],
  ['Curbside Bin', 'curbside-bin', 'recycling', 1],
  ['Utility Pole', 'power-pole', 'transformer', 1],
  ['Hedge Block', 'hedge-block', 'trimmed', 1, 2.5],
  ['Garden Bed', 'garden-bed', 'stone', 2, 2.4]
]
const GLOWS = ['', 'glow_street', 'glow_red', 'glow_amber', 'glow_green']
const LENS_KEYS = new Set(['glow_red', 'glow_amber', 'glow_green', 'lens_off'])
const SIGN_FACE_KEYS = new Set(['sign_speed_35', 'sign_street_main', 'sign_street_elm'])
const FOLIAGE_CARD_KEYS = new Set(['foliage_card', 'flower_card'])
const CAST_PAINT_KINDS = new Set<PropKind>(['hydrant', 'bench', 'bin'])
const CAST_IRON_KINDS = new Set<PropKind>(['storm-drain', 'manhole'])
const SIGN_KINDS = new Set<PropKind>(['sign', 'speed-limit-sign', 'street-name-sign'])

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x)
const lerp3 = (
  a: [number, number, number],
  b: [number, number, number],
  t: number
): [number, number, number] => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]

/** Smooth deterministic low-frequency 3D field in [-1, 1] for organic height/wear modulation (zero high-freq camo). */
function field3(x: number, y: number, z: number): number {
  const a = Math.sin(x * 3.1 + y * 2.3 + z * 1.9) * Math.cos(y * 2.7 - z * 2.1 + 0.7)
  const b = Math.sin(x * 6.7 - z * 5.3 + 1.3) * Math.cos(x * 4.9 + y * 6.1 - 0.4)
  return a * 0.65 + b * 0.35
}

/** Computes GLB-surviving per-vertex linear weathering color (ground grime, crevice AO, subtle edge wear). */
function weatherPropVertex(
  baseLin: [number, number, number],
  kind: PropKind,
  key: string,
  bx: number,
  by: number,
  bz: number,
  nx: number,
  ny: number,
  nz: number
): [number, number, number] {
  if (
    LENS_KEYS.has(key) ||
    SIGN_FACE_KEYS.has(key) ||
    FOLIAGE_CARD_KEYS.has(key) ||
    key === 'glass' ||
    key === 'ceramic' ||
    key === 'glow_street' ||
    key === 'lamp' ||
    key === 'sign_paint'
  ) {
    return baseLin
  }
  let c: [number, number, number] = [baseLin[0], baseLin[1], baseLin[2]]
  const f = field3(bx, by, bz)
  const fHi = field3(bx * 3.2 + 1.1, by * 3.2 - 0.8, bz * 3.5)

  // Subtle underside AO and top sky-exposure weathering (smooth, calm, physically motivated).
  const aoMul = nz < -0.25 ? 0.91 + 0.09 * clamp01((nz + 1) / 0.75) : 1.0
  const sunLift = nz > 0.55 && (key === 'cast_paint' || key === 'prop_paint' || key === 'wood') ? 1.035 : 1.0
  const tonal = aoMul * sunLift * (1 + f * 0.032)
  c = [c[0] * tonal, c[1] * tonal, c[2] * tonal]

  // Ground-contact splash & road-grime gradient (z = 0..0.34 m, organically modulated by f).
  const skipGroundGrime =
    kind === 'manhole' || kind === 'storm-drain' || kind === 'hedge-block' || kind === 'garden-bed'
  if (!skipGroundGrime) {
    const grimeTop =
      kind === 'hydrant'
        ? 0.26
        : kind === 'fence' || kind === 'mailbox-us'
          ? 0.34
          : kind === 'curbside-bin'
            ? 0.24
            : 0.3
    const hNorm = clamp01((grimeTop + 0.055 * f - bz) / (grimeTop + 0.04))
    if (hNorm > 0) {
      const grimeStrength =
        kind === 'hydrant'
          ? 0.48
          : kind === 'fence' || kind === 'mailbox-us'
            ? 0.46
            : kind === 'street-light' || kind === 'traffic-light'
              ? 0.4
              : kind === 'curbside-bin'
                ? 0.32
                : 0.34
      const dirtCol: [number, number, number] =
        key === 'wood' ? [0.036, 0.03, 0.024] : [0.052, 0.046, 0.038]
      c = lerp3(c, dirtCol, hNorm * hNorm * grimeStrength)
    }
  }

  // Cast-iron street castings (manhole covers, vault leaves, storm-drain grates):
  // Tyre-polished metallic lift on raised top ribs/rings/bars + subtle warm iron-oxide rust & gutter silt in recesses.
  if (CAST_IRON_KINDS.has(kind) && key === 'cast_iron') {
    const isTopWear = nz > 0.65 && (kind === 'manhole' ? bz > 0.028 : bz > 0.032)
    if (isTopWear) {
      const polish = clamp01(0.45 + 0.35 * f + 0.25 * fHi) * 0.42
      c = lerp3(c, [0.26, 0.268, 0.278], polish)
    }
    const recessMask =
      kind === 'manhole'
        ? clamp01((0.028 - bz) / 0.018) * 0.55 + (nz < 0.5 ? 0.25 : 0)
        : clamp01((0.031 - bz) / 0.022) * 0.55 + (nz < 0.5 ? 0.25 : 0)
    const rustPatch = clamp01(recessMask * (0.35 + 0.42 * clamp01(f * 0.7 + 0.35)) + clamp01(fHi - 0.35) * 0.24)
    c = lerp3(c, [0.105, 0.058, 0.032], clamp01(rustPatch * 0.32))
    const silt = clamp01((0.022 - bz) / 0.022) * 0.26
    if (silt > 0) c = lerp3(c, [0.052, 0.048, 0.042], silt)
  }

  // Storm-drain & manhole concrete aprons: damp gutter silt darkening near iron edges & curb throat.
  if (CAST_IRON_KINDS.has(kind) && key === 'concrete') {
    const nearThroat = kind === 'storm-drain' ? clamp01(1 - Math.abs(by - 0.16) / 0.26) * clamp01((0.12 - bz) / 0.12) : 0
    const edgeDamp = clamp01((0.024 - bz) / 0.024) * (0.18 + 0.14 * clamp01(f + 0.5))
    const stain = Math.max(nearThroat * 0.38, edgeDamp)
    if (stain > 0) c = lerp3(c, [0.085, 0.08, 0.072], stain)
  }

  // Curbside wheeled bin (HDPE plastic): color-agnostic grabber scuff band, under-lid crease AO & slight sun-chalked crown.
  if (kind === 'curbside-bin' && key === 'bin_plastic') {
    const lum = c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722
    const chalk: [number, number, number] = [
      clamp01(c[0] * 0.55 + lum * 0.45 + 0.055),
      clamp01(c[1] * 0.55 + lum * 0.45 + 0.055),
      clamp01(c[2] * 0.55 + lum * 0.45 + 0.055)
    ]
    const grabBand = clamp01(1 - Math.abs(bz - 0.54) / 0.14) * (Math.abs(nz) < 0.48 ? 1 : 0)
    if (grabBand > 0) {
      const scuff = grabBand * clamp01(0.32 + 0.48 * fHi) * 0.26
      c = lerp3(c, chalk, scuff)
    }
    // Soft shadow crease tucked right under the upper rim lip and lid overhang.
    const underLip = clamp01(1 - Math.abs(bz - 0.925) / 0.04) * (nz < 0.35 ? 1 : 0)
    if (underLip > 0) {
      const darkLip = 1 - underLip * 0.32
      c = [c[0] * darkLip, c[1] * darkLip, c[2] * darkLip]
    }
    // Slight UV sun-faded chalkiness across the exposed top lid crown.
    if (bz > 0.97 && nz > 0.55) {
      const sunFade = clamp01(0.42 + 0.42 * f) * 0.2
      c = lerp3(c, chalk, sunFade)
    }
  }

  // Utility pole: dark creosote/tar base saturation rising smoothly into weathered pole wood + transformer lid rain streaks.
  if (kind === 'power-pole' && key === 'wood') {
    const creo = clamp01((1.65 + 0.18 * f - bz) / 1.65)
    if (creo > 0) c = lerp3(c, [0.032, 0.024, 0.017], creo * creo * 0.65)
    const band = 1 + 0.06 * Math.sin(bz * 1.15 + bx * 3.0)
    c = [c[0] * band, c[1] * band, c[2] * band]
  }
  if (kind === 'power-pole' && key === 'prop_paint') {
    const lidStreak = clamp01(1 - Math.abs(bz - 8.45) / 0.35) * (0.2 + 0.22 * clamp01(fHi + 0.4))
    if (lidStreak > 0) c = lerp3(c, [0.055, 0.048, 0.04], lidStreak)
  }

  // Garden bed: subtle soil-contact dampness at base of stone blocks and richer dark hollows in soil.
  if (kind === 'garden-bed' && (key === 'stone' || key === 'adobe' || key === 'wood')) {
    const baseDamp = clamp01((0.08 + 0.02 * f - bz) / 0.08) * 0.35
    if (baseDamp > 0) c = lerp3(c, [0.045, 0.04, 0.033], baseDamp)
  }
  if (kind === 'garden-bed' && key === 'soil') {
    const moundLift = clamp01((bz - 0.22) / 0.14) * 0.14
    const shadeMul = 0.86 + moundLift + f * 0.1
    c = [c[0] * shadeMul, c[1] * shadeMul, c[2] * shadeMul]
  }

  // Foliage core interior shadow darkening (rich deep forest-green AO near base & core interior, never black).
  if (key === 'foliage_core') {
    const hShade = 0.88 + 0.42 * clamp01(bz / 1.05) + f * 0.08
    c = [c[0] * hShade, c[1] * hShade, c[2] * hShade]
  }

  // Hydrant: crevice grime tucked under bonnet & mid flanges + subtle realistic edge wear/chipped paint on rims & ribs.
  if (kind === 'hydrant' && key === 'cast_paint') {
    const underBonnet = clamp01(1 - Math.abs(bz - 0.515) / 0.045) * (nz < 0.35 ? 1 : 0.3)
    const midBead = clamp01(1 - Math.abs(bz - 0.245) / 0.04)
    const seamGrime = Math.max(underBonnet * 0.36, midBead * 0.22)
    if (seamGrime > 0) c = lerp3(c, [0.036, 0.024, 0.019], seamGrime)
    // Physically anchored subtle chipped-paint / bare-iron wear along protruding flange rims, nozzle rims & cast ribs.
    const rHoriz = Math.hypot(bx, by)
    const onBonnetRim = clamp01(1 - Math.abs(bz - 0.55) / 0.03) * clamp01((rHoriz - 0.125) / 0.025)
    const onBaseRim = clamp01(1 - Math.abs(bz - 0.035) / 0.035) * clamp01((rHoriz - 0.155) / 0.03)
    const onNozzleEdge = clamp01((rHoriz - 0.165) / 0.05) * clamp01(1 - Math.abs(bz - 0.4) / 0.1)
    const edgeFactor = Math.max(onBonnetRim, onBaseRim, onNozzleEdge)
    const wearMask = edgeFactor * clamp01((f + 0.35) * 0.9)
    if (wearMask > 0.15) {
      // Subtle weathered rust-iron / dark-primer wear along exposed rims (never harsh black blotches).
      c = lerp3(c, [0.095, 0.058, 0.042], clamp01((wearMask - 0.15) * 0.55))
    }
  }

  // Street lamp & traffic light: subtle base oxidation/rust patina around anchor bolts & broad galvanized banding.
  if ((kind === 'street-light' || kind === 'traffic-light') && key === 'steel') {
    const boltBand = clamp01(1 - Math.abs(bz - 0.14) / 0.15)
    if (boltBand > 0) c = lerp3(c, [0.095, 0.068, 0.048], boltBand * (0.24 + 0.12 * clamp01(f + 0.5)))
    const shaftWave = 1 + 0.055 * Math.sin(bz * 1.45 + bx * 2.2)
    c = [c[0] * shaftWave, c[1] * shaftWave, c[2] * shaftWave]
  }

  // Mailbox: subtle top sun-fade on crown, darkened underside seam & faint hinge/lip edge wear.
  if (kind === 'mailbox-us' && key === 'prop_paint') {
    const lowerLip = clamp01(1 - Math.abs(bz - 1.04) / 0.07)
    if (lowerLip > 0) c = lerp3(c, [0.042, 0.036, 0.03], lowerLip * 0.28)
    const frontEdge = clamp01(((-by) - 0.29) / 0.06) * clamp01(f + 0.4)
    if (frontEdge > 0) c = lerp3(c, [0.085, 0.068, 0.055], frontEdge * 0.22)
  }

  return [clamp01(c[0]), clamp01(c[1]), clamp01(c[2])]
}

/** Subdivides a triangle in Blender space so per-vertex height/grime gradients interpolate smoothly on tall parts. */
function emitPropTri(
  acc: Acc,
  matIdx: number,
  kind: PropKind,
  key: string,
  baseLin: [number, number, number],
  v0: [number, number, number],
  v1: [number, number, number],
  v2: [number, number, number],
  n0: [number, number, number],
  n1: [number, number, number],
  n2: [number, number, number],
  uv0: [number, number],
  uv1: [number, number],
  uv2: [number, number],
  useNativeUv: boolean,
  uvScale: number,
  horizWood: boolean,
  depth: number
) {
  const d01 = Math.hypot(v1[0] - v0[0], v1[1] - v0[1], v1[2] - v0[2])
  const d12 = Math.hypot(v2[0] - v1[0], v2[1] - v1[1], v2[2] - v1[2])
  const d20 = Math.hypot(v0[0] - v2[0], v0[1] - v2[1], v0[2] - v2[2])
  const maxEdge = Math.max(d01, d12, d20)
  const minZ = Math.min(v0[2], v1[2], v2[2])
  const maxZ = Math.max(v0[2], v1[2], v2[2])
  const spansGround = minZ < 0.42 && maxZ > minZ + 0.08
  const limit = spansGround ? 0.14 : 0.72
  if (!useNativeUv && depth < 3 && maxEdge > limit) {
    const mid = (a: [number, number, number], b: [number, number, number]): [number, number, number] => [
      (a[0] + b[0]) * 0.5,
      (a[1] + b[1]) * 0.5,
      (a[2] + b[2]) * 0.5
    ]
    const midN = (a: [number, number, number], b: [number, number, number]): [number, number, number] => {
      const mx = a[0] + b[0],
        my = a[1] + b[1],
        mz = a[2] + b[2]
      const l = Math.hypot(mx, my, mz) || 1
      return [mx / l, my / l, mz / l]
    }
    const midU = (a: [number, number], b: [number, number]): [number, number] => [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5]
    if (d01 >= d12 && d01 >= d20) {
      const vm = mid(v0, v1),
        nm = midN(n0, n1),
        um = midU(uv0, uv1)
      emitPropTri(acc, matIdx, kind, key, baseLin, v0, vm, v2, n0, nm, n2, uv0, um, uv2, useNativeUv, uvScale, horizWood, depth + 1)
      emitPropTri(acc, matIdx, kind, key, baseLin, vm, v1, v2, nm, n1, n2, um, uv1, uv2, useNativeUv, uvScale, horizWood, depth + 1)
      return
    }
    if (d12 >= d01 && d12 >= d20) {
      const vm = mid(v1, v2),
        nm = midN(n1, n2),
        um = midU(uv1, uv2)
      emitPropTri(acc, matIdx, kind, key, baseLin, v0, v1, vm, n0, n1, nm, uv0, uv1, um, useNativeUv, uvScale, horizWood, depth + 1)
      emitPropTri(acc, matIdx, kind, key, baseLin, v0, vm, v2, n0, nm, n2, uv0, um, uv2, useNativeUv, uvScale, horizWood, depth + 1)
      return
    }
    const vm = mid(v2, v0),
      nm = midN(n2, n0),
      um = midU(uv2, uv0)
    emitPropTri(acc, matIdx, kind, key, baseLin, v0, v1, vm, n0, n1, nm, uv0, uv1, um, useNativeUv, uvScale, horizWood, depth + 1)
    emitPropTri(acc, matIdx, kind, key, baseLin, vm, v1, v2, nm, n1, n2, um, uv1, uv2, useNativeUv, uvScale, horizWood, depth + 1)
    return
  }

  // Per-triangle consistent metric box-projected UV (keeps grain & texture density uniform in metres).
  const fnx = Math.abs(n0[0] + n1[0] + n2[0])
  const fny = Math.abs(n0[1] + n1[1] + n2[1])
  const fnz = Math.abs(n0[2] + n1[2] + n2[2])
  const projectUv = (v: [number, number, number]): [number, number] => {
    if (horizWood) {
      // Align v along X so wood grain runs lengthwise on horizontal bench slats & fence rails.
      if (fnz >= fnx && fnz >= fny) return [v[1] * uvScale, v[0] * uvScale]
      if (fny >= fnx) return [v[2] * uvScale, v[0] * uvScale]
      return [v[1] * uvScale, v[2] * uvScale]
    }
    if (fnz >= fnx && fnz >= fny) return [v[0] * uvScale, v[1] * uvScale]
    if (fnx >= fny) return [v[1] * uvScale, v[2] * uvScale]
    return [v[0] * uvScale, v[2] * uvScale]
  }

  const base = acc.pos.length / 3
  const verts: [
    [number, number, number],
    [number, number, number],
    [number, number]
  ][] = [
    [v0, n0, uv0],
    [v1, n1, uv1],
    [v2, n2, uv2]
  ]
  for (const [v, n, u] of verts) {
    acc.pos.push(v[0], v[1], v[2])
    acc.nor.push(n[0], n[1], n[2])
    const wc = weatherPropVertex(baseLin, kind, key, v[0], v[1], v[2], n[0], n[1], n[2])
    acc.col.push(wc[0], wc[1], wc[2])
    const uv = useNativeUv ? u : projectUv(v)
    acc.uv.push(uv[0], uv[1])
  }
  acc.idx.push(base, base + 1, base + 2)
  acc.tri.push(matIdx)
}

/** Deterministic lightweight PRNG for leaf-card rosette distribution. */
function mulberry(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Emits a crisp planar textured quad (with exact [0..1] UVs) in Blender space for anti-aliased MUTCD signs. */
function emitSignFaceQuad(
  acc: Acc,
  matIdx: number,
  m: Matrix4,
  halfW: number,
  halfH: number,
  localZ: number,
  flipBack: boolean
) {
  const nm = new Matrix3().getNormalMatrix(m)
  const corners: [[number, number, number], [number, number]][] = flipBack
    ? [
        [[halfW, 0.5 - halfH, localZ], [0, 0]],
        [[-halfW, 0.5 - halfH, localZ], [1, 0]],
        [[-halfW, 0.5 + halfH, localZ], [1, 1]],
        [[halfW, 0.5 + halfH, localZ], [0, 1]]
      ]
    : [
        [[-halfW, 0.5 - halfH, localZ], [0, 0]],
        [[halfW, 0.5 - halfH, localZ], [1, 0]],
        [[halfW, 0.5 + halfH, localZ], [1, 1]],
        [[-halfW, 0.5 + halfH, localZ], [0, 1]]
      ]
  const nLocal = new Vector3(0, 0, flipBack ? -1 : 1).applyMatrix3(nm).normalize()
  const bn = propAxes(nLocal)
  const tv = new Vector3()
  const base = acc.pos.length / 3
  for (const [[lx, ly, lz], [u, v]] of corners) {
    tv.set(lx, ly, lz).applyMatrix4(m)
    const bp = propAxes(tv)
    acc.pos.push(bp[0], bp[1], bp[2])
    acc.nor.push(bn[0], bn[1], bn[2])
    acc.col.push(1, 1, 1)
    acc.uv.push(u, v)
  }
  acc.idx.push(base, base + 1, base + 2, base, base + 2, base + 3)
  acc.tri.push(matIdx, matIdx)
}

/**
 * Emits a photoreal manicured privet/boxwood trimmed hedge (`hedge-block` `trimmed` variant):
 *   1. Recessed dark-green rounded-top AO boxwood core (`foliage_core`) + hidden woody basal shadow core.
 *   2. Dense sheared surface shingling of fine 2–4 cm leaf cards (`foliage_card`) hugging the flat clipped
 *      vertical faces, flat clipped top, and gently rounded top shoulders with zero shaggy oak-leaf protrusions.
 */
function emitTrimmedHedge(
  acc: Acc,
  L: number,
  h: number,
  d: number,
  baseLin: [number, number, number],
  seed: number
) {
  const rng = mulberry(seed * 73856093 ^ 0x4b91e2)
  const halfL = L * 0.5
  const halfD = d * 0.5
  const leafBase: [number, number, number] = [
    clamp01(baseLin[0] * 2.15),
    clamp01(baseLin[1] * 2.38),
    clamp01(baseLin[2] * 1.88)
  ]

  // 1. Subtle recessed woody basal stem core tucked underneath (completely inside foliage volume).
  {
    const woodShape = shapeData('bevel-box')
    const wm = new Matrix4().compose(
      new Vector3(0, 0, 0),
      new Quaternion(),
      new Vector3(L * 0.84, 0.075, d * 0.42)
    )
    const wnm = new Matrix3().getNormalMatrix(wm)
    const wMat = acc.mat('wood')
    const wCol: [number, number, number] = [lin(0x28 / 255), lin(0x20 / 255), lin(0x18 / 255)]
    const tv = new Vector3(),
      tn = new Vector3()
    const nv = woodShape.position.length / 3
    const bp: [number, number, number][] = new Array(nv)
    const bn: [number, number, number][] = new Array(nv)
    const bu: [number, number][] = new Array(nv)
    for (let i = 0; i < nv; i++) {
      tv.set(woodShape.position[i * 3], woodShape.position[i * 3 + 1], woodShape.position[i * 3 + 2]).applyMatrix4(wm)
      bp[i] = propAxes(tv)
      tn.set(woodShape.normal[i * 3], woodShape.normal[i * 3 + 1], woodShape.normal[i * 3 + 2]).applyMatrix3(wnm).normalize()
      bn[i] = propAxes(tn)
      bu[i] = [woodShape.uv[i * 2], woodShape.uv[i * 2 + 1]]
    }
    const ix = woodShape.index
    for (let t = 0; t < ix.length; t += 3) {
      emitPropTri(acc, wMat, 'hedge-block', 'wood', wCol, bp[ix[t]], bp[ix[t + 1]], bp[ix[t + 2]], bn[ix[t]], bn[ix[t + 1]], bn[ix[t + 2]], bu[ix[t]], bu[ix[t + 1]], bu[ix[t + 2]], false, 1.4, false, 0)
    }
  }

  // 2. Smooth rounded-edge clipped dark-AO boxwood core (`foliage_core`), inset ~3.2 cm inside outer clip envelope.
  {
    const coreMat = acc.mat('foliage_core')
    const coreL = halfL - 0.032
    const coreD = halfD - 0.032
    const coreH = h - 0.032
    const coreR = 0.085
    const coreZ0 = 0.014

    // Loft a clean rounded-rectangle core with gently rounded top shoulders in Blender space (x: length, y: depth, z: height).
    const profileZ = [
      { z: coreZ0, inset: 0.028 },
      { z: coreZ0 + 0.05, inset: 0.01 },
      { z: coreH - coreR, inset: 0.0 },
      { z: coreH - coreR * 0.55, inset: coreR * 0.14 },
      { z: coreH - coreR * 0.18, inset: coreR * 0.45 },
      { z: coreH, inset: coreR * 0.92 }
    ]
    const cSeg = 4
    const ringLoop = (hl: number, hd: number, rIn: number): [number, number][] => {
      const r = Math.min(rIn, hl * 0.8, hd * 0.8)
      const ix = Math.max(0, hl - r),
        iy = Math.max(0, hd - r)
      const pts: [number, number][] = []
      const pushArc = (cx: number, cy: number, a0: number, a1: number) => {
        for (let i = 0; i <= cSeg; i++) {
          const a = a0 + (i / cSeg) * (a1 - a0)
          pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r])
        }
      }
      pushArc(ix, iy, 0, Math.PI * 0.5)
      pushArc(-ix, iy, Math.PI * 0.5, Math.PI)
      pushArc(-ix, -iy, Math.PI, Math.PI * 1.5)
      pushArc(ix, -iy, Math.PI * 1.5, Math.PI * 2)
      return pts
    }

    const rings3: [number, number, number][][] = profileZ.map(({ z, inset }) =>
      ringLoop(Math.max(0.06, coreL - inset), Math.max(0.05, coreD - inset), Math.max(0.02, coreR - inset * 0.5)).map(
        ([x, y]): [number, number, number] => [x, y, z]
      )
    )
    const nPer = rings3[0].length
    const baseIdx = acc.pos.length / 3
    for (let rIdx = 0; rIdx < rings3.length; rIdx++) {
      const ring = rings3[rIdx]
      const z = profileZ[rIdx].z
      const hFrac = clamp01(z / h)
      const ao = 0.34 + 0.24 * hFrac
      for (let i = 0; i < nPer; i++) {
        const [x, y, pz] = ring[i]
        // Smooth rounded-box outward normal.
        const sx = Math.max(0, Math.abs(x) - (coreL - coreR)) * Math.sign(x)
        const sy = Math.max(0, Math.abs(y) - (coreD - coreR)) * Math.sign(y)
        const sz = Math.max(0, pz - (coreH - coreR))
        let nx = sx,
          ny = sy,
          nz = sz
        const nl = Math.hypot(nx, ny, nz)
        if (nl > 1e-5) {
          nx /= nl
          ny /= nl
          nz /= nl
        } else {
          const ax = Math.abs(x) / coreL,
            ay = Math.abs(y) / coreD
          if (pz >= coreH - 0.005) {
            nx = 0
            ny = 0
            nz = 1
          } else if (ax > ay) {
            nx = Math.sign(x)
            ny = 0
            nz = 0
          } else {
            nx = 0
            ny = Math.sign(y)
            nz = 0
          }
        }
        const f = field3(x * 1.8, y * 1.8, pz * 1.8)
        const cm = ao * (0.92 + 0.16 * f)
        acc.pos.push(x, y, pz)
        acc.nor.push(nx, ny, nz)
        acc.col.push(leafBase[0] * cm, leafBase[1] * cm, leafBase[2] * cm)
        acc.uv.push((x + y) * 3.2, (pz + y) * 3.2)
      }
    }
    for (let rIdx = 0; rIdx < rings3.length - 1; rIdx++) {
      for (let i = 0; i < nPer; i++) {
        const i1 = (i + 1) % nPer
        const a = baseIdx + rIdx * nPer + i
        const b = baseIdx + rIdx * nPer + i1
        const c = baseIdx + (rIdx + 1) * nPer + i
        const d0 = baseIdx + (rIdx + 1) * nPer + i1
        acc.idx.push(a, b, d0, a, d0, c)
        acc.tri.push(coreMat, coreMat)
      }
    }
    // Top cap of core (+z) and bottom cap (-z).
    const topRing = rings3[rings3.length - 1]
    const topC = acc.pos.length / 3
    acc.pos.push(0, 0, coreH)
    acc.nor.push(0, 0, 1)
    acc.col.push(leafBase[0] * 0.52, leafBase[1] * 0.52, leafBase[2] * 0.52)
    acc.uv.push(0, 0)
    const topStart = acc.pos.length / 3
    for (const [x, y, pz] of topRing) {
      acc.pos.push(x, y, pz)
      acc.nor.push(0, 0, 1)
      acc.col.push(leafBase[0] * 0.5, leafBase[1] * 0.5, leafBase[2] * 0.5)
      acc.uv.push(x * 3.2, y * 3.2)
    }
    for (let i = 0; i < nPer; i++) {
      acc.idx.push(topC, topStart + i, topStart + ((i + 1) % nPer))
      acc.tri.push(coreMat)
    }
  }

  // 3. Dense fine-leaf privet/boxwood card shingling over all 5 clipped faces + rounded shoulders & vertical corners.
  const cardMat = acc.mat('foliage_card')
  const roundR = 0.085
  const clipSlack = 0.018 // razor-clean clipped micro-relief tolerance (~1.8 cm max leaf protrusion past shear plane)

  // Smooth rounded-box outward normal at any Blender point (x, y, z) on the clipped hedge envelope.
  const hedgeNormal = (x: number, y: number, z: number): [number, number, number] => {
    const ix = Math.max(0, halfL - roundR)
    const iy = Math.max(0, halfD - roundR)
    const izTop = Math.max(0.1, h - roundR)
    const dx = Math.abs(x) > ix ? x - Math.sign(x) * ix : 0
    const dy = Math.abs(y) > iy ? y - Math.sign(y) * iy : 0
    const dz = z > izTop ? z - izTop : 0
    const dl = Math.hypot(dx, dy, dz)
    if (dl > 1e-4) return [dx / dl, dy / dl, dz / dl]
    const tx = halfL - Math.abs(x)
    const ty = halfD - Math.abs(y)
    const tz = h - z
    if (tz <= tx && tz <= ty) return [0, 0, 1]
    if (tx <= ty) return [x >= 0 ? 1 : -1, 0, 0]
    return [0, y >= 0 ? 1 : -1, 0]
  }

  // Softly project/clamp a card vertex inside the sheared rounded-box hedge envelope + clipSlack.
  const clampToShearedBox = (p: [number, number, number]): [number, number, number] => {
    let [x, y, z] = p
    // Keep right at ground plane with lush grounded foliage skirt.
    if (z < 0.008) z = 0.008
    const ix = Math.max(0, halfL - roundR)
    const iy = Math.max(0, halfD - roundR)
    const izTop = Math.max(0.1, h - roundR)
    const cx = Math.max(-ix, Math.min(ix, x))
    const cy = Math.max(-iy, Math.min(iy, y))
    const cz = Math.min(izTop, z)
    const dx = x - cx
    const dy = y - cy
    const dz = Math.max(0, z - cz)
    const dist = Math.hypot(dx, dy, dz)
    const maxR = roundR + clipSlack
    if (dist > maxR) {
      const s = maxR / dist
      x = cx + dx * s
      y = cy + dy * s
      if (z > izTop) z = cz + dz * s
    }
    return [x, y, z]
  }

  const emitCard = (
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
    isInner: boolean
  ) => {
    // Subtle low-frequency shear undulation so the clipped face feels botanical rather than concrete-flat.
    const undul = field3(px * 2.4, py * 2.4, pz * 2.4) * 0.009 + (rng() - 0.5) * 0.01
    const depthOff = isInner ? -0.028 - rng() * 0.012 : -0.01 + undul
    const ax = px + nx * depthOff
    const ay = py + ny * depthOff
    const az = Math.max(0.022, pz + nz * depthOff)

    // Orthonormal tangent basis (T1, T2) perpendicular to surface normal N.
    const refX = Math.abs(nz) < 0.85 ? 0 : 1
    const refY = 0
    const refZ = Math.abs(nz) < 0.85 ? 1 : 0
    let t1x = ny * refZ - nz * refY
    let t1y = nz * refX - nx * refZ
    let t1z = nx * refY - ny * refX
    const t1l = Math.hypot(t1x, t1y, t1z) || 1
    t1x /= t1l
    t1y /= t1l
    t1z /= t1l
    const t2x = ny * t1z - nz * t1y
    const t2y = nz * t1x - nx * t1z
    const t2z = nx * t1y - ny * t1x

    // Random 360° in-plane spin + gentle shingle pitch (14°–34° outer, 34°–54° inner parallax fill).
    const spin = rng() * Math.PI * 2
    const cs = Math.cos(spin),
      ss = Math.sin(spin)
    const ux = t1x * cs + t2x * ss
    const uy = t1y * cs + t2y * ss
    const uz = t1z * cs + t2z * ss
    const vx = -t1x * ss + t2x * cs
    const vy = -t1y * ss + t2y * cs
    const vz = -t1z * ss + t2z * cs

    const tilt = isInner ? 0.58 + rng() * 0.36 : 0.24 + rng() * 0.34
    const ct = Math.cos(tilt),
      st = Math.sin(tilt)
    // Growth axis G lies mostly tangent to the clipped face, pitching gently outward by `tilt`.
    const gx = vx * ct + nx * st
    const gy = vy * ct + ny * st
    const gz = vz * ct + nz * st
    // Card face normal N0 is tilted slightly away from surface normal N.
    const n0x = nx * ct - vx * st
    const n0y = ny * ct - vy * st
    const n0z = nz * ct - vz * st

    // Compact fine-leaf sprig card (~14–17 cm square, carrying ~34 distinct 2–3 cm privet/boxwood leaves).
    const cardLen = isInner ? 0.135 + rng() * 0.032 : 0.142 + rng() * 0.034
    const cardW = cardLen * (0.92 + rng() * 0.18)
    const hw = cardW * 0.5
    const back = -cardLen * 0.44
    const tip = cardLen * 0.56
    const cup = cardW * 0.11

    const pAt = (uOff: number, gOff: number, nOff: number): [number, number, number] =>
      clampToShearedBox([
        ax + ux * uOff + gx * gOff + n0x * nOff,
        ay + uy * uOff + gy * gOff + n0y * nOff,
        az + uz * uOff + gz * gOff + n0z * nOff
      ])

    const pts: [number, number, number][] = [
      pAt(-hw, back, cup),
      pAt(0, back, 0),
      pAt(hw, back, cup),
      pAt(-hw, tip, cup * 0.8),
      pAt(0, tip, -cup * 0.25),
      pAt(hw, tip, cup * 0.8)
    ]
    const uvs: [number, number][] = [
      [0, 0],
      [0.5, 0],
      [1, 0],
      [0, 1],
      [0.5, 1],
      [1, 1]
    ]

    // Outward-blended shading normal: 82% smooth sheared-hedge normal + 18% card face normal.
    const nSign = n0x * nx + n0y * ny + n0z * nz >= 0 ? 1 : -1
    let snx = nx * 0.82 + n0x * nSign * 0.18
    let sny = ny * 0.82 + n0y * nSign * 0.18
    let snz = nz * 0.82 + n0z * nSign * 0.18 + 0.08
    const snl = Math.hypot(snx, sny, snz) || 1
    snx /= snl
    sny /= snl
    snz /= snl

    // Realistic privet/boxwood tonal variation: calm mottled chlorophyll patches + ground-contact AO + subtle sunlit crown.
    const patchF = field3(ax * 2.1, ay * 2.1, az * 2.1)
    const heightFac = 0.74 + 0.36 * clamp01(az / h)
    const cardTone = (isInner ? 0.64 : 0.9) + rng() * 0.26 + patchF * 0.1
    const warmShift = (rng() - 0.5) * 0.14 + patchF * 0.06
    const colAt = (vScale: number): [number, number, number] => {
      const m0 = cardTone * heightFac * vScale
      return [
        clamp01(leafBase[0] * m0 * (1 + warmShift)),
        clamp01(leafBase[1] * m0 * (1 + warmShift * 0.35)),
        clamp01(leafBase[2] * m0 * (1 - warmShift * 0.55))
      ]
    }
    const baseC = colAt(0.76)
    const tipC = colAt(1.12)

    const base = acc.pos.length / 3
    for (let k = 0; k < 6; k++) {
      const bp = pts[k]
      const vc = k < 3 ? baseC : tipC
      acc.pos.push(bp[0], bp[1], bp[2])
      acc.nor.push(snx, sny, snz)
      acc.col.push(vc[0], vc[1], vc[2])
      acc.uv.push(uvs[k][0], uvs[k][1])
    }
    acc.idx.push(
      base + 0,
      base + 1,
      base + 4,
      base + 0,
      base + 4,
      base + 3,
      base + 1,
      base + 2,
      base + 5,
      base + 1,
      base + 5,
      base + 4
    )
    acc.tri.push(cardMat, cardMat, cardMat, cardMat)
  }

  // Helper to populate a clipped rectangular face with jittered outer + sparser inner parallax cards.
  const populateFace = (
    uMin: number,
    uMax: number,
    vMin: number,
    vMax: number,
    stepOuter: number,
    stepInner: number,
    evalPt: (u: number, v: number) => [number, number, number]
  ) => {
    const nu = Math.max(2, Math.round((uMax - uMin) / stepOuter))
    const nv = Math.max(2, Math.round((vMax - vMin) / stepOuter))
    const du = (uMax - uMin) / nu
    const dv = (vMax - vMin) / nv
    for (let iu = 0; iu < nu; iu++) {
      for (let iv = 0; iv < nv; iv++) {
        const u = uMin + (iu + 0.15 + rng() * 0.7) * du
        const v = vMin + (iv + 0.15 + rng() * 0.7) * dv
        const [x, y, z] = evalPt(u, v)
        const [nx, ny, nz] = hedgeNormal(x, y, z)
        emitCard(x, y, z, nx, ny, nz, false)
      }
    }
    const niu = Math.max(2, Math.round((uMax - uMin) / stepInner))
    const niv = Math.max(2, Math.round((vMax - vMin) / stepInner))
    const diu = (uMax - uMin) / niu
    const div = (vMax - vMin) / niv
    for (let iu = 0; iu < niu; iu++) {
      for (let iv = 0; iv < niv; iv++) {
        const u = uMin + (iu + 0.15 + rng() * 0.7) * diu
        const v = vMin + (iv + 0.15 + rng() * 0.7) * div
        const [x, y, z] = evalPt(u, v)
        const [nx, ny, nz] = hedgeNormal(x, y, z)
        emitCard(x, y, z, nx, ny, nz, true)
      }
    }
  }

  const sOut = 0.078
  const sIn = 0.122
  const zMin = 0.042
  const zTopEdge = h - roundR * 0.42

  // Front (-y) and back (+y) clipped vertical faces.
  for (const sy of [-1, 1]) {
    populateFace(-halfL + 0.04, halfL - 0.04, zMin, zTopEdge, sOut, sIn, (x, z) => {
      const yBase = sy * halfD
      // Slight rounded tuck near the very top shoulder.
      const sh = Math.max(0, (z - (h - roundR)) / roundR)
      const y = yBase - sy * sh * sh * roundR * 0.35
      return [x, y, z]
    })
  }
  // Left (-x) and right (+x) clipped vertical ends.
  for (const sx of [-1, 1]) {
    populateFace(-halfD + 0.04, halfD - 0.04, zMin, zTopEdge, sOut, sIn, (y, z) => {
      const xBase = sx * halfL
      const sh = Math.max(0, (z - (h - roundR)) / roundR)
      const x = xBase - sx * sh * sh * roundR * 0.35
      return [x, y, z]
    })
  }
  // Flat clipped top face (+z) with gently rounded top perimeter.
  populateFace(-halfL + 0.04, halfL - 0.04, -halfD + 0.04, halfD - 0.04, sOut, sIn, (x, y) => {
    const ex = Math.max(0, Math.abs(x) - (halfL - roundR)) / roundR
    const ey = Math.max(0, Math.abs(y) - (halfD - roundR)) / roundR
    const drop = Math.min(1, ex * ex + ey * ey) * roundR * 0.32
    return [x, y, h - drop]
  })
  // Extra dense shoulder-wrapping cards along the 4 rounded top edges so the clipped shoulder never shows bare core.
  const nShoulderX = Math.max(6, Math.round(L / 0.095))
  for (const sy of [-1, 1]) {
    for (let i = 0; i < nShoulderX; i++) {
      const x = -halfL + 0.05 + ((i + 0.2 + rng() * 0.6) / nShoulderX) * (L - 0.1)
      const y = sy * (halfD - roundR * 0.28)
      const z = h - roundR * 0.28
      const [nx, ny, nz] = hedgeNormal(x, y, z)
      emitCard(x, y, z, nx, ny, nz, false)
    }
  }
  const nShoulderY = Math.max(4, Math.round(d / 0.085))
  for (const sx of [-1, 1]) {
    for (let i = 0; i < nShoulderY; i++) {
      const x = sx * (halfL - roundR * 0.28)
      const y = -halfD + 0.04 + ((i + 0.2 + rng() * 0.6) / nShoulderY) * (d - 0.08)
      const z = h - roundR * 0.28
      const [nx, ny, nz] = hedgeNormal(x, y, z)
      emitCard(x, y, z, nx, ny, nz, false)
    }
  }
  // Extra dense vertical corner-wrapping cards along all 4 rounded vertical corners so zero core strips show at corners.
  const nCornerZ = Math.max(8, Math.round((h - 0.08) / 0.078))
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (let i = 0; i < nCornerZ; i++) {
        const z = 0.045 + ((i + 0.18 + rng() * 0.64) / nCornerZ) * (h - roundR * 0.45 - 0.045)
        const x = sx * (halfL - roundR * 0.28)
        const y = sy * (halfD - roundR * 0.28)
        const [nx, ny, nz] = hedgeNormal(x, y, z)
        emitCard(x, y, z, nx, ny, nz, false)
      }
    }
  }
}

/**
 * Emits a photoreal clustered 3D leaf-card (or flower-card) bouquet for a `foliage` prop part:
 *   1. Compact darkened inner core nub (`foliage_core`) so there are zero see-through holes.
 *   2. Dense Fibonacci-distributed cupped 4-triangle botanical sprig cards (`foliage_card` or `flower_card`)
 *      at authentic 2–4 cm boxwood/privet leaf scale, imbricated tangentially around each shrub mound.
 */
function emitFoliageCluster(
  acc: Acc,
  kind: PropKind,
  partIndex: number,
  m: Matrix4,
  partScale: readonly [number, number, number],
  baseLin: [number, number, number],
  isFlower: boolean,
  hedgeBounds: { halfL: number; h: number; halfD: number } | null
) {
  const rng = mulberry((partIndex + 1) * 2654435761 ^ (isFlower ? 0x51a7 : 0x13e9))
  const tv = new Vector3()
  const centerThree = new Vector3(0, 0.5, 0).applyMatrix4(m)
  const centerB = propAxes(centerThree)
  const rx = partScale[0] * 0.5
  const ry = partScale[1] * 0.5
  const rz = partScale[2] * 0.5
  const avgR = (rx + ry + rz) / 3

  // Calibrated sunlit chlorophyll reflectance (avoid over-darkening under AgX).
  const leafBase: [number, number, number] = isFlower
    ? [clamp01(baseLin[0] * 1.48), clamp01(baseLin[1] * 1.48), clamp01(baseLin[2] * 1.48)]
    : [clamp01(baseLin[0] * 2.18), clamp01(baseLin[1] * 2.4), clamp01(baseLin[2] * 1.9)]

  // 1. Compact recessed smooth rounded interior core sphere (leaf bushes only) so zero pointy facets or gaps show through.
  if (!isFlower) {
    const coreMat = acc.mat('foliage_core')
    const cr = 0.34
    const segU = 10
    const segV = 6
    const coreDark = 0.34 + 0.16 * clamp01(centerB[2] / 0.9)
    const coreCol: [number, number, number] = [
      leafBase[0] * coreDark,
      leafBase[1] * coreDark,
      leafBase[2] * coreDark
    ]
    const base = acc.pos.length / 3
    for (let j = 0; j <= segV; j++) {
      const phi = (j / segV) * Math.PI
      const sp = Math.sin(phi),
        cp = Math.cos(phi)
      for (let i = 0; i <= segU; i++) {
        const th = (i / segU) * Math.PI * 2
        const lx = sp * Math.cos(th) * cr
        const ly = 0.5 + cp * cr
        const lz = sp * Math.sin(th) * cr
        tv.set(lx, ly, lz).applyMatrix4(m)
        const bp = propAxes(tv)
        const dx = bp[0] - centerB[0],
          dy = bp[1] - centerB[1],
          dz = bp[2] - centerB[2]
        const dl = Math.hypot(dx, dy, dz) || 1
        acc.pos.push(bp[0], bp[1], bp[2])
        acc.nor.push(dx / dl, dy / dl, dz / dl)
        acc.col.push(coreCol[0], coreCol[1], coreCol[2])
        acc.uv.push((bp[0] + bp[1]) * 3.4, (bp[2] + bp[1]) * 3.4)
      }
    }
    for (let j = 0; j < segV; j++) {
      for (let i = 0; i < segU; i++) {
        const a = base + j * (segU + 1) + i
        const b = a + 1
        const c = a + (segU + 1)
        const d0 = c + 1
        if (j > 0) {
          acc.idx.push(a, c, b)
          acc.tri.push(coreMat)
        }
        if (j < segV - 1) {
          acc.idx.push(b, c, d0)
          acc.tri.push(coreMat)
        }
      }
    }
  }

  // 2. Dense two-shell imbricated fine-leaf boxwood/shrub cards (`foliage_card` or `flower_card`).
  const cardKey = isFlower ? 'flower_card' : 'foliage_card'
  const cardMat = acc.mat(cardKey)
  const cardCount = isFlower ? 16 : kind === 'hedge-block' ? 58 : 82
  const golden = Math.PI * (3 - Math.sqrt(5))

  for (let i = 0; i < cardCount; i++) {
    const t = (i + 0.5) / cardCount
    const sy = isFlower ? 1 - t * 1.45 : 1 - t * 1.78
    const rHoriz = Math.sqrt(Math.max(0, 1 - sy * sy))
    const theta = i * golden + (rng() - 0.5) * 0.42
    const dx = Math.cos(theta) * rHoriz
    const dz = Math.sin(theta) * rHoriz
    const dy = sy

    const isInnerShell = !isFlower && i % 3 === 0
    const shell = isFlower
      ? 0.08 + rng() * 0.16
      : isInnerShell
        ? 0.25 + rng() * 0.09
        : 0.36 + rng() * 0.09
    tv.set(dx * shell, 0.5 + dy * shell, dz * shell).applyMatrix4(m)
    if (hedgeBounds) {
      const tipSlack = 0.03
      tv.x = Math.max(-hedgeBounds.halfL - tipSlack, Math.min(hedgeBounds.halfL + tipSlack, tv.x))
      tv.y = Math.max(0.05, Math.min(hedgeBounds.h + tipSlack * 0.6, tv.y))
      tv.z = Math.max(-hedgeBounds.halfD - tipSlack, Math.min(hedgeBounds.halfD + tipSlack, tv.z))
    }
    const anchorB = propAxes(tv)

    // Outward radial direction in Blender space.
    let ox = anchorB[0] - centerB[0]
    let oy = anchorB[1] - centerB[1]
    let oz = anchorB[2] - centerB[2]
    const ol = Math.hypot(ox, oy, oz)
    if (ol > 1e-4) {
      ox /= ol
      oy /= ol
      oz /= ol
    } else {
      ox = dx
      oy = -dz
      oz = Math.max(0.3, dy)
      const l2 = Math.hypot(ox, oy, oz) || 1
      ox /= l2
      oy /= l2
      oz /= l2
    }

    // Orthonormal tangent basis perpendicular to radial outward vector O, so cards shingle cleanly over the shrub crown.
    const refX = Math.abs(oz) < 0.85 ? 0 : 1
    const refY = 0
    const refZ = Math.abs(oz) < 0.85 ? 1 : 0
    let t1x = oy * refZ - oz * refY
    let t1y = oz * refX - ox * refZ
    let t1z = ox * refY - oy * refX
    const t1l = Math.hypot(t1x, t1y, t1z) || 1
    t1x /= t1l
    t1y /= t1l
    t1z /= t1l
    const t2x = oy * t1z - oz * t1y
    const t2y = oz * t1x - ox * t1z
    const t2z = ox * t1y - oy * t1x

    const spin = rng() * Math.PI * 2
    const cs = Math.cos(spin),
      ss = Math.sin(spin)
    const ux = t1x * cs + t2x * ss
    const uy = t1y * cs + t2y * ss
    const uz = t1z * cs + t2z * ss
    const vx = -t1x * ss + t2x * cs
    const vy = -t1y * ss + t2y * cs
    const vz = -t1z * ss + t2z * cs

    // Imbricated shrub pitch: gently shingled (18°–40°) so small leaves form dense rounded shrubs with zero wispy peaks.
    const tilt = isFlower ? 0.52 + rng() * 0.4 : isInnerShell ? 0.48 + rng() * 0.3 : 0.24 + rng() * 0.32
    const ct = Math.cos(tilt),
      st = Math.sin(tilt)
    const gx = vx * ct + ox * st
    const gy = vy * ct + oy * st
    const gz = vz * ct + oz * st
    const nx0 = ox * ct - vx * st
    const ny0 = oy * ct - vy * st
    const nz0 = oz * ct - vz * st

    // Fine-scale card dimensions: ~11.5–15 cm small-leaf sprig (~2–3.5 cm leaves) or ~7.5–10.5 cm perennial blossom cluster.
    const cardLen = isFlower
      ? 0.075 + rng() * 0.032
      : Math.max(0.115, Math.min(0.152, avgR * (0.48 + rng() * 0.2)))
    const cardW = cardLen * (isFlower ? 0.92 : 0.92 + rng() * 0.18)
    const cup = cardW * 0.13

    const hw = cardW * 0.5
    const back = -cardLen * 0.42
    const tip = cardLen * 0.58
    const pAt = (uOff: number, gOff: number, nOff: number): [number, number, number] => [
      anchorB[0] + ux * uOff + gx * gOff + nx0 * nOff,
      anchorB[1] + uy * uOff + gy * gOff + ny0 * nOff,
      anchorB[2] + uz * uOff + gz * gOff + nz0 * nOff
    ]
    const pts: [number, number, number][] = [
      pAt(-hw, back, cup),
      pAt(0, back, 0),
      pAt(hw, back, cup),
      pAt(-hw, tip, cup * 0.82),
      pAt(0, tip, -cup * 0.25),
      pAt(hw, tip, cup * 0.82)
    ]
    const uvs: [number, number][] = [
      [0, 0],
      [0.5, 0],
      [1, 0],
      [0, 1],
      [0.5, 1],
      [1, 1]
    ]

    // Outward-blended shading normal (80% spherical cluster outward + 20% card face normal).
    const blendN = (nSign: number): [number, number, number] => {
      const fx = ox * 0.8 + nx0 * nSign * 0.2
      const fy = oy * 0.8 + ny0 * nSign * 0.2
      const fz = oz * 0.8 + nz0 * nSign * 0.2 + 0.15
      const fl = Math.hypot(fx, fy, fz) || 1
      return [fx / fl, fy / fl, fz / fl]
    }
    const nCard = blendN(nx0 * ox + ny0 * oy + nz0 * oz >= 0 ? 1 : -1)

    // Natural chlorophyll tonal variation + core-to-tip ambient occlusion + sun-exposed height gradient.
    const sprigTone = (isInnerShell ? 0.64 : 0.9) + rng() * 0.3
    const warmShift = (rng() - 0.5) * 0.16
    const heightFac =
      kind === 'hedge-block'
        ? 0.72 + 0.38 * clamp01(anchorB[2] / 1.05)
        : 0.82 + 0.32 * clamp01((anchorB[2] - 0.18) / 0.42)
    const tipBoost = isFlower ? 1.12 : 1.18
    const baseAO = isFlower ? 0.82 : 0.66
    const sprigCol = (vScale: number): [number, number, number] => {
      const m0 = sprigTone * heightFac * vScale
      return [
        clamp01(leafBase[0] * m0 * (1 + warmShift)),
        clamp01(leafBase[1] * m0 * (1 + warmShift * 0.4)),
        clamp01(leafBase[2] * m0 * (1 - warmShift * 0.6))
      ]
    }
    const baseC = sprigCol(baseAO)
    const tipC = sprigCol(tipBoost)

    const base = acc.pos.length / 3
    for (let k = 0; k < 6; k++) {
      const bp = pts[k]
      const vc = k < 3 ? baseC : tipC
      acc.pos.push(bp[0], bp[1], bp[2])
      acc.nor.push(nCard[0], nCard[1], nCard[2])
      acc.col.push(vc[0], vc[1], vc[2])
      acc.uv.push(uvs[k][0], uvs[k][1])
    }
    acc.idx.push(
      base + 0,
      base + 1,
      base + 4,
      base + 0,
      base + 4,
      base + 3,
      base + 1,
      base + 2,
      base + 5,
      base + 1,
      base + 5,
      base + 4
    )
    acc.tri.push(cardMat, cardMat, cardMat, cardMat)
  }
}

function props() {
  return PROPS.map(([name, kind, variant, seed, length]) => {
    const model = buildProp({ kind, seed, variant: variant || undefined, length })
    const acc = new Acc(propAxes)
    const tv = new Vector3()
    const tn = new Vector3()
    let streetBladeIdx = 0
    const hedgeBounds =
      kind === 'hedge-block' && variant !== 'natural'
        ? { halfL: (length ?? 2.5) * 0.49, h: 1.08, halfD: 0.36 }
        : null

    // For manicured trimmed hedges, emit a crisp sheared rounded-top privet/boxwood hedge directly.
    if (kind === 'hedge-block' && variant !== 'natural') {
      const firstLeaf = model.parts.find((p) => p.material === 'foliage' && p.shape === 'foliage')
      const baseLin: [number, number, number] = firstLeaf
        ? [lin(firstLeaf.color[0]), lin(firstLeaf.color[1]), lin(firstLeaf.color[2])]
        : [lin(0.22), lin(0.32), lin(0.16)]
      emitTrimmedHedge(acc, length ?? 2.5, 1.08, 0.7, baseLin, seed)
      return acc.done(name)
    }

    for (let partIdx = 0; partIdx < model.parts.length; partIdx++) {
      const part = model.parts[partIdx]
      // Skip blocky 3D stroke boxes on speed-limit & street-name signs (replaced with crisp anti-aliased textured sign faces).
      if ((kind === 'speed-limit-sign' || kind === 'street-name-sign') && part.material === 'paint' && part.shape === 'box') {
        continue
      }

      const m = new Matrix4().compose(new Vector3(...part.p), new Quaternion(...part.q), new Vector3(...part.s))
      const baseLin: [number, number, number] = [lin(part.color[0]), lin(part.color[1]), lin(part.color[2])]

      // Upgrade hedge & garden-bed foliage/blossom clusters to 3D cupped leaf-card / blossom-card bouquets + shaded core.
      if ((kind === 'hedge-block' || kind === 'garden-bed') && part.material === 'foliage' && part.shape === 'foliage') {
        const isFlower = !(part.color[1] >= part.color[0] * 1.06 && part.color[1] >= part.color[2] * 1.06)
        emitFoliageCluster(acc, kind, partIdx, m, part.s, baseLin, isFlower, hedgeBounds)
        continue
      }

      const shape = shapeData(part.shape)
      const nm = new Matrix3().getNormalMatrix(m)
      const isBusGraphic =
        kind === 'bus-stop' && (part.p[0] > 1.7 || (Math.abs(part.p[0] - 1.52) < 0.12 && part.s[0] < 0.15 && part.p[1] > 0.3))
      let key: string
      if (part.glow && part.glow[0]) {
        key = GLOWS[part.glow[0]]
      } else if (kind === 'traffic-light' && part.shape === 'dome' && part.material === 'glass') {
        key = 'lens_off'
      } else if (CAST_IRON_KINDS.has(kind) && part.material === 'steel') {
        key = 'cast_iron'
      } else if (kind === 'curbside-bin' && part.material === 'plastic') {
        const isWheelTyre = part.shape === 'cylinder' && part.p[1] < 0.25 && Math.max(part.s[0], part.s[2]) > 0.14
        key = isWheelTyre ? 'bin_rubber' : 'bin_plastic'
      } else if (kind === 'power-pole' && (part.material === 'glass' || part.material === 'paint')) {
        key = 'ceramic'
      } else if (kind === 'power-pole' && part.material === 'steel' && part.p[2] < -0.25) {
        key = 'prop_paint'
      } else if ((kind === 'hedge-block' || kind === 'garden-bed') && part.material === 'foliage') {
        key = 'foliage_core'
      } else if (part.material === 'paint') {
        if (CAST_PAINT_KINDS.has(kind)) key = 'cast_paint'
        else if (SIGN_KINDS.has(kind) || isBusGraphic) key = 'sign_paint'
        else key = 'prop_paint'
      } else {
        key = part.material
      }

      const matIdx = acc.mat(key)
      const useNativeUv = LENS_KEYS.has(key)
      const uvScale =
        key === 'wood' || key === 'concrete' || key === 'stone'
          ? 1.25
          : key === 'cast_iron'
            ? 2.2
            : key === 'soil'
              ? 1.85
              : key === 'bin_plastic'
                ? 2.4
                : 1.65
      const horizWood = key === 'wood' && part.s[0] > part.s[1] * 1.4

      const nVerts = shape.position.length / 3
      const bPos: [number, number, number][] = new Array(nVerts)
      const bNor: [number, number, number][] = new Array(nVerts)
      const bUv: [number, number][] = new Array(nVerts)
      for (let i = 0; i < nVerts; i++) {
        tv.set(shape.position[i * 3], shape.position[i * 3 + 1], shape.position[i * 3 + 2]).applyMatrix4(m)
        bPos[i] = propAxes(tv)
        tn.set(shape.normal[i * 3], shape.normal[i * 3 + 1], shape.normal[i * 3 + 2]).applyMatrix3(nm)
        if (tn.lengthSq() > 1e-12) tn.normalize()
        else tn.set(0, 1, 0)
        bNor[i] = propAxes(tn)
        bUv[i] = [shape.uv[i * 2], shape.uv[i * 2 + 1]]
      }

      const ix = shape.index
      for (let t = 0; t < ix.length; t += 3) {
        const i0 = ix[t],
          i1 = ix[t + 1],
          i2 = ix[t + 2]
        emitPropTri(
          acc,
          matIdx,
          kind,
          key,
          baseLin,
          bPos[i0],
          bPos[i1],
          bPos[i2],
          bNor[i0],
          bNor[i1],
          bNor[i2],
          bUv[i0],
          bUv[i1],
          bUv[i2],
          useNativeUv,
          uvScale,
          horizWood,
          0
        )
      }

      // Attach razor-sharp anti-aliased MUTCD sign face quads onto speed-limit & street-name sign plates.
      if (kind === 'speed-limit-sign' && part.material === 'paint' && part.shape === 'bevel-box') {
        emitSignFaceQuad(acc, acc.mat('sign_speed_35'), m, 0.448, 0.448, 0.56, false)
      } else if (kind === 'street-name-sign' && part.material === 'paint' && part.shape === 'bevel-box') {
        const faceKey = streetBladeIdx === 0 ? 'sign_street_main' : 'sign_street_elm'
        streetBladeIdx++
        const faceMat = acc.mat(faceKey)
        emitSignFaceQuad(acc, faceMat, m, 0.445, 0.435, 0.54, false)
        emitSignFaceQuad(acc, faceMat, m, 0.445, 0.435, -0.54, true)
      }
    }
    return acc.done(name)
  })
}

// ---- write --------------------------------------------------------------------------------------------------------

const out = process.argv[2] ?? join(import.meta.dirname, 'assets')
mkdirSync(out, { recursive: true })
const { trees: treeList, leaves, barks } = buildTrees()
const data = { trees: treeList, leaves, barks, cars: cars(), tractors: tractors(), props: props() }
writeFileSync(join(out, 'ts_assets.json'), JSON.stringify(data))
for (const group of ['trees', 'cars', 'tractors', 'props'] as const)
  for (const m of data[group]) console.log(group, m.name, Buffer.from(m.index, 'base64').length / 12, 'tris', m.mats.join(','))
