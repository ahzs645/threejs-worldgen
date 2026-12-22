/**
 * Architectural grey procedural `AssetLibrary` for the synthetic 55-configuration configset,
 * plus `configset.json` + GLB async loader with automatic synthetic fallback.
 *
 * Every configuration strictly adheres to the binding octant bounds:
 * `x ∈ [-sx/2, sx/2]`, `y ∈ [0, sy]`, `z ∈ [-sz/2, sz/2]`,
 * corner `(cx, cy, cz)` owning octant `[cx ? 0 : -sx/2, cx ? sx/2 : 0] × [cy ? sy/2 : 0, cy ? sy : sy/2] × [cz ? 0 : -sz/2, cz ? sz/2 : 0]`.
 *
 * Palette is strictly restrained architectural concrete, limestone trim, roof membrane, dark steel,
 * and deep architectural glazing — zero cartoon colours.
 */
import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  Matrix4,
  MeshStandardNodeMaterial,
  Sphere,
  Vector3,
  type Material
} from 'three/webgpu'
import {
  AssetLibrary,
  deduplicateLibraryMaterials,
  loadAssetLibrary,
  type AssetMeshPart,
  type LoadAssetLibraryOptions,
  type LoadedAsset
} from '../three/assets.ts'
import { cornerBitIndex } from './config-table.ts'
import {
  INNER_CORNER_CONFIG_BYTE,
  OUTER_CORNER_CONFIG_BYTE,
  PARAPET_EDGE_CONFIG_BYTE,
  ROOF_CONFIG_BYTE,
  WALL_CONFIG_BYTE,
  configSetToCatalog,
  normalizeConfigSetManifest,
  type ConfigSetManifest
} from './configset.ts'
import { applyInstanceAttributesToMaterial } from './rendering.ts'

interface BoxDef {
  readonly minX: number
  readonly maxX: number
  readonly minY: number
  readonly maxY: number
  readonly minZ: number
  readonly maxZ: number
}

function buildBoxesGeometry(boxes: readonly BoxDef[]): BufferGeometry {
  const vertsPerBox = 36
  const totalVerts = boxes.length * vertsPerBox
  const positions = new Float32Array(totalVerts * 3)
  const normals = new Float32Array(totalVerts * 3)
  const uvs = new Float32Array(totalVerts * 2)
  let vi = 0

  const pushQuad = (
    p0: readonly [number, number, number],
    p1: readonly [number, number, number],
    p2: readonly [number, number, number],
    p3: readonly [number, number, number],
    nx: number,
    ny: number,
    nz: number,
    uScale: number,
    vScale: number
  ): void => {
    const tri: readonly (readonly [readonly [number, number, number], number, number])[] = [
      [p0, 0, 0],
      [p1, uScale, 0],
      [p2, uScale, vScale],
      [p0, 0, 0],
      [p2, uScale, vScale],
      [p3, 0, vScale]
    ]
    for (let i = 0; i < 6; i++) {
      const [p, u, v] = tri[i]
      const o3 = vi * 3
      positions[o3] = p[0]
      positions[o3 + 1] = p[1]
      positions[o3 + 2] = p[2]
      normals[o3] = nx
      normals[o3 + 1] = ny
      normals[o3 + 2] = nz
      const o2 = vi * 2
      uvs[o2] = u
      uvs[o2 + 1] = v
      vi++
    }
  }

  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let minZ = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  let maxZ = Number.NEGATIVE_INFINITY

  for (const b of boxes) {
    const { minX: x0, maxX: x1, minY: y0, maxY: y1, minZ: z0, maxZ: z1 } = b
    if (x0 < minX) minX = x0
    if (y0 < minY) minY = y0
    if (z0 < minZ) minZ = z0
    if (x1 > maxX) maxX = x1
    if (y1 > maxY) maxY = y1
    if (z1 > maxZ) maxZ = z1
    const dx = x1 - x0
    const dy = y1 - y0
    const dz = z1 - z0
    // +Z
    pushQuad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], 0, 0, 1, dx, dy)
    // -Z
    pushQuad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], 0, 0, -1, dx, dy)
    // +X
    pushQuad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], 1, 0, 0, dz, dy)
    // -X
    pushQuad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], -1, 0, 0, dz, dy)
    // +Y
    pushQuad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], 0, 1, 0, dx, dz)
    // -Y
    pushQuad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], 0, -1, 0, dx, dz)
  }

  const geo = new BufferGeometry()
  geo.setAttribute('position', new BufferAttribute(positions, 3))
  geo.setAttribute('normal', new BufferAttribute(normals, 3))
  geo.setAttribute('uv', new BufferAttribute(uvs, 2))
  const box = new Box3(new Vector3(minX, minY, minZ), new Vector3(maxX, maxY, maxZ))
  geo.boundingBox = box
  const sphere = new Sphere()
  box.getBoundingSphere(sphere)
  geo.boundingSphere = sphere
  return geo
}

/** Emit the exact watertight octant boxes + architectural roof coping & horizontal reveals for any configuration byte. */
function buildOctantBoxes(
  byte: number,
  sx: number,
  sy: number,
  sz: number
): { readonly concrete: BoxDef[]; readonly trim: BoxDef[]; readonly roof: BoxDef[] } {
  const hx = sx * 0.5
  const hy = sy * 0.5
  const hz = sz * 0.5
  const concrete: BoxDef[] = []
  const trim: BoxDef[] = []
  const roof: BoxDef[] = []

  const has = (x: 0 | 1, y: 0 | 1, z: 0 | 1): boolean => ((byte >>> cornerBitIndex(x, y, z)) & 1) !== 0

  for (let cy = 0 as 0 | 1; cy <= 1; cy = (cy + 1) as 0 | 1) {
    const y0 = cy === 0 ? 0 : hy
    const y1 = cy === 0 ? hy : sy
    for (let cz = 0 as 0 | 1; cz <= 1; cz = (cz + 1) as 0 | 1) {
      const z0 = cz === 0 ? -hz : 0
      const z1 = cz === 0 ? 0 : hz
      for (let cx = 0 as 0 | 1; cx <= 1; cx = (cx + 1) as 0 | 1) {
        if (!has(cx, cy, cz)) continue
        const x0 = cx === 0 ? -hx : 0
        const x1 = cx === 0 ? 0 : hx

        const exposedTop = cy === 0 && !has(cx, 1, cz)
        if (exposedTop) {
          // Flat slab topped with dark weathered roof membrane + edge parapet coping where horizontally exposed.
          const membraneH = 0.08
          concrete.push({ minX: x0, maxX: x1, minY: y0, maxY: y1 - membraneH, minZ: z0, maxZ: z1 })
          roof.push({ minX: x0, maxX: x1, minY: y1 - membraneH, maxY: y1, minZ: z0, maxZ: z1 })

          const copeH = 0.24
          const copeT = 0.18
          if (!has((1 - cx) as 0 | 1, 0, cz)) {
            const px0 = cx === 0 ? x1 - copeT : x0
            const px1 = cx === 0 ? x1 : x0 + copeT
            trim.push({ minX: px0, maxX: px1, minY: y1, maxY: y1 + copeH, minZ: z0, maxZ: z1 })
          }
          if (!has(cx, 0, (1 - cz) as 0 | 1)) {
            const pz0 = cz === 0 ? z1 - copeT : z0
            const pz1 = cz === 0 ? z1 : z0 + copeT
            trim.push({ minX: x0, maxX: x1, minY: y1, maxY: y1 + copeH, minZ: pz0, maxZ: pz1 })
          }
        } else {
          // Full-height structural octant with subtle limestone cornice band near top of upper octant.
          if (cy === 1) {
            const bandH = 0.14
            concrete.push({ minX: x0, maxX: x1, minY: y0, maxY: y1 - bandH, minZ: z0, maxZ: z1 })
            trim.push({ minX: x0, maxX: x1, minY: y1 - bandH, maxY: y1, minZ: z0, maxZ: z1 })
          } else {
            concrete.push({ minX: x0, maxX: x1, minY: y0, maxY: y1, minZ: z0, maxZ: z1 })
          }
        }
      }
    }
  }

  return { concrete, trim, roof }
}

/**
 * Create a restrained, plain-grey architectural {@link AssetLibrary} matching {@link createSyntheticConfigSet}.
 *
 * All shared materials are wired with per-instance `aTint`, `aWear`, and `aEmission` TSL nodes so
 * buildings vary cleanly without material branching.
 */
export function createSyntheticConfigSetAssetLibrary(manifest: ConfigSetManifest): AssetLibrary {
  const [sx, sy, sz] = manifest.cellSize
  const hx = sx * 0.5
  const hy = sy * 0.5
  const hz = sz * 0.5

  // Restrained photoreal architectural grey/stone/steel/glass palette (no toy/cartoon colours).
  const matConcrete = applyInstanceAttributesToMaterial(
    new MeshStandardNodeMaterial({ color: '#b5b2aa', roughness: 0.88, metalness: 0.02 }),
    { enableEmission: false, wearRoughnessBoost: 0.12 }
  )
  const matTrim = applyInstanceAttributesToMaterial(
    new MeshStandardNodeMaterial({ color: '#7a7872', roughness: 0.8, metalness: 0.04 }),
    { enableEmission: false, wearRoughnessBoost: 0.14 }
  )
  const matRoof = applyInstanceAttributesToMaterial(
    new MeshStandardNodeMaterial({ color: '#585a5d', roughness: 0.92, metalness: 0.04 }),
    { enableEmission: false, wearRoughnessBoost: 0.08 }
  )
  const matSteel = applyInstanceAttributesToMaterial(
    new MeshStandardNodeMaterial({ color: '#42464b', roughness: 0.46, metalness: 0.7 }),
    { enableEmission: false, wearRoughnessBoost: 0.2 }
  )
  const matGlass = applyInstanceAttributesToMaterial(
    new MeshStandardNodeMaterial({ color: '#26343e', roughness: 0.16, metalness: 0.38 }),
    { enableEmission: true, emissiveColor: [1.0, 0.86, 0.65], emissiveStrength: 0.14, wearRoughnessBoost: 0.05 }
  )
  const matSlate = applyInstanceAttributesToMaterial(
    new MeshStandardNodeMaterial({ color: '#4a4e54', roughness: 0.72, metalness: 0.18 }),
    { enableEmission: false, wearRoughnessBoost: 0.12 }
  )

  const sharedMaterials: Material[] = [matConcrete, matTrim, matRoof, matSteel, matGlass, matSlate]
  const identity = new Matrix4()

  const makeAsset = (
    id: string,
    groups: readonly { readonly material: Material; readonly boxes: readonly BoxDef[] }[]
  ): LoadedAsset => {
    const parts: AssetMeshPart[] = []
    const ownedGeometries: BufferGeometry[] = []
    for (const g of groups) {
      if (g.boxes.length === 0) continue
      const geometry = buildBoxesGeometry(g.boxes)
      ownedGeometries.push(geometry)
      parts.push({ geometry, material: g.material, localMatrix: identity.clone() })
    }
    return { id, parts, ownedGeometries, ownedMaterials: [] }
  }

  const assets: LoadedAsset[] = []

  // Build meshes for every canonical configuration and subtype in manifest.
  for (const cfg of manifest.configurations) {
    const baseOct = buildOctantBoxes(cfg.canonical, sx, sy, sz)

    for (const sub of cfg.subtypes) {
      if (sub.mesh === null) continue
      const concrete = [...baseOct.concrete]
      const trim = [...baseOct.trim]
      const roof = [...baseOct.roof]
      const steel: BoxDef[] = []
      const glass: BoxDef[] = []
      const slate: BoxDef[] = []

      // Add architectural facade/roof/corner detail geometry per subtype category.
      if (cfg.canonical === WALL_CONFIG_BYTE) {
        // Wall 00110011: solid occupies z ∈ [-hz, 0], exterior facade sits at z = 0 facing +Z.
        const zFace = 0
        // Architectural stringcourse ledge at top of wall bay.
        trim.push({ minX: -hx, maxX: hx, minY: sy - 0.16, maxY: sy, minZ: zFace, maxZ: zFace + 0.09 })

        if (sub.category === 'wall_window') {
          // Deep-reveal single tall window with limestone surround & sill.
          trim.push(
            { minX: -0.78, maxX: 0.78, minY: 0.86, maxY: 0.98, minZ: zFace, maxZ: zFace + 0.14 },
            { minX: -0.76, maxX: 0.76, minY: 2.38, maxY: 2.52, minZ: zFace, maxZ: zFace + 0.12 },
            { minX: -0.76, maxX: -0.64, minY: 0.98, maxY: 2.38, minZ: zFace, maxZ: zFace + 0.08 },
            { minX: 0.64, maxX: 0.76, minY: 0.98, maxY: 2.38, minZ: zFace, maxZ: zFace + 0.08 }
          )
          steel.push(
            { minX: -0.03, maxX: 0.03, minY: 0.98, maxY: 2.38, minZ: zFace + 0.02, maxZ: zFace + 0.07 },
            { minX: -0.64, maxX: 0.64, minY: 1.66, maxY: 1.72, minZ: zFace + 0.02, maxZ: zFace + 0.07 }
          )
          glass.push({ minX: -0.64, maxX: 0.64, minY: 0.98, maxY: 2.38, minZ: zFace - 0.01, maxZ: zFace + 0.04 })
        } else if (sub.category === 'wall_paired') {
          // Paired architectural windows separated by central precast pilaster.
          for (const cx of [-0.68, 0.68]) {
            trim.push(
              { minX: cx - 0.44, maxX: cx + 0.44, minY: 0.86, maxY: 0.97, minZ: zFace, maxZ: zFace + 0.13 },
              { minX: cx - 0.42, maxX: cx + 0.42, minY: 2.4, maxY: 2.52, minZ: zFace, maxZ: zFace + 0.11 }
            )
            steel.push({
              minX: cx - 0.36,
              maxX: cx + 0.36,
              minY: 1.68,
              maxY: 1.73,
              minZ: zFace + 0.02,
              maxZ: zFace + 0.06
            })
            glass.push({
              minX: cx - 0.36,
              maxX: cx + 0.36,
              minY: 0.97,
              maxY: 2.4,
              minZ: zFace - 0.01,
              maxZ: zFace + 0.04
            })
          }
          concrete.push({ minX: -0.14, maxX: 0.14, minY: 0.2, maxY: sy - 0.16, minZ: zFace, maxZ: zFace + 0.08 })
        } else if (sub.category === 'wall_balcony') {
          // Cantilevered concrete balcony slab + minimalist dark steel railing + tall glazed door.
          trim.push(
            { minX: -1.16, maxX: 1.16, minY: 0.04, maxY: 0.22, minZ: zFace, maxZ: zFace + 0.88 },
            { minX: -0.74, maxX: 0.74, minY: 2.44, maxY: 2.56, minZ: zFace, maxZ: zFace + 0.1 }
          )
          steel.push(
            { minX: -1.14, maxX: 1.14, minY: 1.06, maxY: 1.12, minZ: zFace + 0.82, maxZ: zFace + 0.88 },
            { minX: -1.14, maxX: -1.08, minY: 0.22, maxY: 1.12, minZ: zFace + 0.02, maxZ: zFace + 0.88 },
            { minX: 1.08, maxX: 1.14, minY: 0.22, maxY: 1.12, minZ: zFace + 0.02, maxZ: zFace + 0.88 },
            { minX: -0.56, maxX: -0.52, minY: 0.22, maxY: 1.06, minZ: zFace + 0.82, maxZ: zFace + 0.86 },
            { minX: -0.02, maxX: 0.02, minY: 0.22, maxY: 1.06, minZ: zFace + 0.82, maxZ: zFace + 0.86 },
            { minX: 0.52, maxX: 0.56, minY: 0.22, maxY: 1.06, minZ: zFace + 0.82, maxZ: zFace + 0.86 }
          )
          glass.push({ minX: -0.64, maxX: 0.64, minY: 0.22, maxY: 2.44, minZ: zFace - 0.01, maxZ: zFace + 0.05 })
        } else if (sub.category === 'wall_storefront') {
          // Ground-floor wide storefront glazing with dark steel mullions & flat projecting canopy.
          trim.push(
            { minX: -hx, maxX: hx, minY: 0, maxY: 0.34, minZ: zFace, maxZ: zFace + 0.1 },
            { minX: -1.36, maxX: 1.36, minY: 2.54, maxY: 2.74, minZ: zFace, maxZ: zFace + 0.58 }
          )
          steel.push(
            { minX: -1.32, maxX: -1.24, minY: 0.34, maxY: 2.54, minZ: zFace, maxZ: zFace + 0.1 },
            { minX: 1.24, maxX: 1.32, minY: 0.34, maxY: 2.54, minZ: zFace, maxZ: zFace + 0.1 },
            { minX: -0.04, maxX: 0.04, minY: 0.34, maxY: 2.54, minZ: zFace, maxZ: zFace + 0.09 },
            { minX: -1.24, maxX: 1.24, minY: 2.02, maxY: 2.08, minZ: zFace, maxZ: zFace + 0.09 }
          )
          glass.push({ minX: -1.24, maxX: 1.24, minY: 0.34, maxY: 2.54, minZ: zFace - 0.01, maxZ: zFace + 0.05 })
        } else if (sub.category === 'wall_door') {
          // Ground entrance doorway with stone surround & recessed dark steel/glazed door.
          trim.push(
            { minX: -hx, maxX: hx, minY: 0, maxY: 0.24, minZ: zFace, maxZ: zFace + 0.08 },
            { minX: -0.78, maxX: 0.78, minY: 2.36, maxY: 2.56, minZ: zFace, maxZ: zFace + 0.18 },
            { minX: -0.78, maxX: -0.62, minY: 0, maxY: 2.36, minZ: zFace, maxZ: zFace + 0.14 },
            { minX: 0.62, maxX: 0.78, minY: 0, maxY: 2.36, minZ: zFace, maxZ: zFace + 0.14 }
          )
          steel.push({ minX: -0.62, maxX: 0.62, minY: 0.06, maxY: 2.36, minZ: zFace - 0.01, maxZ: zFace + 0.06 })
          glass.push({ minX: -0.42, maxX: 0.42, minY: 1.15, maxY: 2.2, minZ: zFace + 0.04, maxZ: zFace + 0.08 })
        } else if (sub.category === 'wall_vent') {
          // Recessed industrial louvered intake grille.
          steel.push({ minX: -0.84, maxX: 0.84, minY: 1.12, maxY: 2.18, minZ: zFace, maxZ: zFace + 0.09 })
          for (let li = 0; li < 5; li++) {
            const ly = 1.24 + li * 0.18
            slate.push({ minX: -0.76, maxX: 0.76, minY: ly, maxY: ly + 0.08, minZ: zFace + 0.07, maxZ: zFace + 0.14 })
          }
        } else if (sub.category === 'wall_fire_escape') {
          // Steel exterior fire escape landing & stair stringers.
          steel.push(
            { minX: -1.05, maxX: 1.05, minY: 0.24, maxY: 0.34, minZ: zFace, maxZ: zFace + 0.76 },
            { minX: -1.05, maxX: 1.05, minY: 1.16, maxY: 1.22, minZ: zFace + 0.7, maxZ: zFace + 0.76 },
            { minX: -1.05, maxX: -0.99, minY: 0.34, maxY: 1.22, minZ: zFace, maxZ: zFace + 0.76 },
            { minX: 0.99, maxX: 1.05, minY: 0.34, maxY: 1.22, minZ: zFace, maxZ: zFace + 0.76 }
          )
          if (!sub.id.includes('_top_')) {
            // Vertical riser / ladder run connecting upward.
            steel.push(
              { minX: 0.56, maxX: 0.62, minY: 0.34, maxY: sy, minZ: zFace + 0.58, maxZ: zFace + 0.64 },
              { minX: 0.88, maxX: 0.94, minY: 0.34, maxY: sy, minZ: zFace + 0.58, maxZ: zFace + 0.64 }
            )
            for (let ri = 0; ri < 7; ri++) {
              const ry = 0.62 + ri * 0.36
              steel.push({ minX: 0.62, maxX: 0.88, minY: ry, maxY: ry + 0.04, minZ: zFace + 0.58, maxZ: zFace + 0.64 })
            }
          }
          // Paired small corridor window beside the landing.
          glass.push({ minX: -0.78, maxX: -0.14, minY: 1.02, maxY: 2.34, minZ: zFace - 0.01, maxZ: zFace + 0.04 })
        }
      } else if (cfg.canonical === ROOF_CONFIG_BYTE) {
        // Flat roof slab 00001111: top deck sits at y = hy (1.6 m).
        const yDeck = hy
        if (sub.category === 'roof_hatch') {
          concrete.push({ minX: -0.65, maxX: 0.65, minY: yDeck, maxY: yDeck + 0.72, minZ: -0.75, maxZ: 0.75 })
          trim.push({ minX: -0.72, maxX: 0.72, minY: yDeck + 0.72, maxY: yDeck + 0.82, minZ: -0.82, maxZ: 0.82 })
          steel.push({ minX: -0.45, maxX: 0.45, minY: yDeck + 0.08, maxY: yDeck + 0.68, minZ: 0.74, maxZ: 0.8 })
        } else if (sub.category === 'roof_hvac') {
          trim.push({ minX: -0.88, maxX: 0.88, minY: yDeck, maxY: yDeck + 0.14, minZ: -0.68, maxZ: 0.68 })
          slate.push(
            { minX: -0.82, maxX: 0.82, minY: yDeck + 0.14, maxY: yDeck + 0.96, minZ: -0.62, maxZ: 0.62 },
            { minX: -0.58, maxX: -0.08, minY: yDeck + 0.96, maxY: yDeck + 1.08, minZ: -0.28, maxZ: 0.28 },
            { minX: 0.08, maxX: 0.58, minY: yDeck + 0.96, maxY: yDeck + 1.08, minZ: -0.28, maxZ: 0.28 }
          )
          steel.push({ minX: 0.82, maxX: 1.18, minY: yDeck + 0.22, maxY: yDeck + 0.62, minZ: -0.24, maxZ: 0.24 })
        } else if (sub.category === 'roof_skylight') {
          trim.push({ minX: -0.96, maxX: 0.96, minY: yDeck, maxY: yDeck + 0.26, minZ: -0.74, maxZ: 0.74 })
          glass.push({ minX: -0.86, maxX: 0.86, minY: yDeck + 0.26, maxY: yDeck + 0.42, minZ: -0.64, maxZ: 0.64 })
          steel.push(
            { minX: -0.03, maxX: 0.03, minY: yDeck + 0.26, maxY: yDeck + 0.45, minZ: -0.66, maxZ: 0.66 },
            { minX: -0.88, maxX: 0.88, minY: yDeck + 0.26, maxY: yDeck + 0.45, minZ: -0.03, maxZ: 0.03 }
          )
        } else if (sub.category === 'roof_vent') {
          steel.push(
            { minX: -0.58, maxX: -0.22, minY: yDeck, maxY: yDeck + 0.78, minZ: -0.45, maxZ: -0.09 },
            { minX: 0.14, maxX: 0.46, minY: yDeck, maxY: yDeck + 0.62, minZ: 0.12, maxZ: 0.44 },
            { minX: -0.64, maxX: -0.16, minY: yDeck + 0.78, maxY: yDeck + 0.86, minZ: -0.51, maxZ: -0.03 },
            { minX: 0.08, maxX: 0.52, minY: yDeck + 0.62, maxY: yDeck + 0.7, minZ: 0.06, maxZ: 0.5 }
          )
        } else if (sub.category === 'roof_solar') {
          trim.push(
            { minX: -1.1, maxX: 1.1, minY: yDeck, maxY: yDeck + 0.12, minZ: -0.78, maxZ: -0.58 },
            { minX: -1.1, maxX: 1.1, minY: yDeck, maxY: yDeck + 0.12, minZ: 0.58, maxZ: 0.78 }
          )
          steel.push(
            { minX: -0.95, maxX: -0.88, minY: yDeck + 0.12, maxY: yDeck + 0.52, minZ: -0.72, maxZ: -0.64 },
            { minX: 0.88, maxX: 0.95, minY: yDeck + 0.12, maxY: yDeck + 0.52, minZ: -0.72, maxZ: -0.64 }
          )
          slate.push(
            { minX: -1.14, maxX: 1.14, minY: yDeck + 0.34, maxY: yDeck + 0.42, minZ: -0.82, maxZ: -0.04 },
            { minX: -1.14, maxX: 1.14, minY: yDeck + 0.26, maxY: yDeck + 0.34, minZ: 0.04, maxZ: 0.82 }
          )
        }
      } else if (cfg.canonical === OUTER_CORNER_CONFIG_BYTE && sub.category === 'corner_quoins') {
        // Corner 00010001: solid occupies x ∈ [-hx, 0], z ∈ [-hz, 0]; quoins wrap edge (x=0, z=0).
        for (let qi = 0; qi < 5; qi++) {
          const y0 = 0.16 + qi * 0.62
          trim.push({ minX: -0.34, maxX: 0.06, minY: y0, maxY: y0 + 0.34, minZ: -0.34, maxZ: 0.06 })
        }
      } else if (cfg.canonical === INNER_CORNER_CONFIG_BYTE && sub.category === 'corner_downspout') {
        // Inner corner 01110111: open octant is x ∈ [0, hx], z ∈ [0, hz]; downspout at inner crease (0.08, 0.08).
        steel.push({ minX: 0.02, maxX: 0.14, minY: 0, maxY: sy, minZ: 0.02, maxZ: 0.14 })
      } else if (cfg.canonical === PARAPET_EDGE_CONFIG_BYTE && sub.category === 'parapet_railing') {
        // Parapet edge 00000011: solid y ∈ [0, hy], z ∈ [-hz, 0]; low steel safety rail above coping.
        steel.push(
          { minX: -hx, maxX: hx, minY: hy + 0.58, maxY: hy + 0.64, minZ: -0.14, maxZ: -0.06 },
          { minX: -1.0, maxX: -0.94, minY: hy + 0.22, maxY: hy + 0.62, minZ: -0.14, maxZ: -0.06 },
          { minX: 0.0, maxX: 0.06, minY: hy + 0.22, maxY: hy + 0.62, minZ: -0.14, maxZ: -0.06 },
          { minX: 0.94, maxX: 1.0, minY: hy + 0.22, maxY: hy + 0.62, minZ: -0.14, maxZ: -0.06 }
        )
      }

      assets.push(
        makeAsset(sub.id, [
          { material: matConcrete, boxes: concrete },
          { material: matTrim, boxes: trim },
          { material: matRoof, boxes: roof },
          { material: matSteel, boxes: steel },
          { material: matGlass, boxes: glass },
          { material: matSlate, boxes: slate }
        ])
      )
    }
  }

  // Build procedural architectural meshes for all declared multi-blocks.
  for (const mb of manifest.multiBlocks ?? []) {
    const [mw, mh, md] = mb.spotSize
    const wHalf = mw * sx * 0.5
    const dHalf = md * sz * 0.5

    if (mb.id === 'mb_grand_entrance') {
      // 2×1×1 double-bay limestone portico entrance (solid z ∈ [-1.5, 0], portico projects to z = +0.85).
      assets.push(
        makeAsset(mb.id, [
          {
            material: matConcrete,
            boxes: [{ minX: -wHalf, maxX: wHalf, minY: 0, maxY: sy - 0.16, minZ: -dHalf, maxZ: 0 }]
          },
          {
            material: matTrim,
            boxes: [
              { minX: -wHalf, maxX: wHalf, minY: sy - 0.16, maxY: sy, minZ: -dHalf, maxZ: 0.12 },
              // Projecting portico entablature + plinth + 4 architectural pilasters.
              { minX: -2.45, maxX: 2.45, minY: 2.52, maxY: 2.94, minZ: 0, maxZ: 0.88 },
              { minX: -2.5, maxX: 2.5, minY: 0, maxY: 0.18, minZ: 0, maxZ: 0.92 },
              { minX: -2.32, maxX: -1.96, minY: 0.18, maxY: 2.52, minZ: 0.48, maxZ: 0.84 },
              { minX: -1.16, maxX: -0.84, minY: 0.18, maxY: 2.52, minZ: 0.48, maxZ: 0.84 },
              { minX: 0.84, maxX: 1.16, minY: 0.18, maxY: 2.52, minZ: 0.48, maxZ: 0.84 },
              { minX: 1.96, maxX: 2.32, minY: 0.18, maxY: 2.52, minZ: 0.48, maxZ: 0.84 }
            ]
          },
          {
            material: matSteel,
            boxes: [
              { minX: -1.8, maxX: 1.8, minY: 2.28, maxY: 2.4, minZ: 0, maxZ: 0.12 },
              { minX: -0.04, maxX: 0.04, minY: 0.18, maxY: 2.52, minZ: 0, maxZ: 0.12 }
            ]
          },
          {
            material: matGlass,
            boxes: [{ minX: -1.78, maxX: 1.78, minY: 0.18, maxY: 2.48, minZ: -0.01, maxZ: 0.08 }]
          }
        ])
      )
    } else if (mb.id === 'mb_loading_dock') {
      // 3×1×1 three-bay industrial service / loading dock with roll-up doors and concrete rain hood.
      const steelBoxes: BoxDef[] = []
      const slateBoxes: BoxDef[] = []
      for (const bx of [-2.85, 0, 2.85]) {
        steelBoxes.push({ minX: bx - 1.05, maxX: bx + 1.05, minY: 0.42, maxY: 2.52, minZ: -0.01, maxZ: 0.08 })
        for (let slat = 0; slat < 6; slat++) {
          const ly = 0.56 + slat * 0.31
          slateBoxes.push({ minX: bx - 0.96, maxX: bx + 0.96, minY: ly, maxY: ly + 0.12, minZ: 0.06, maxZ: 0.12 })
        }
      }
      assets.push(
        makeAsset(mb.id, [
          {
            material: matConcrete,
            boxes: [{ minX: -wHalf, maxX: wHalf, minY: 0, maxY: sy - 0.16, minZ: -dHalf, maxZ: 0 }]
          },
          {
            material: matTrim,
            boxes: [
              { minX: -wHalf, maxX: wHalf, minY: sy - 0.16, maxY: sy, minZ: -dHalf, maxZ: 0.1 },
              { minX: -wHalf + 0.15, maxX: wHalf - 0.15, minY: 2.66, maxY: 2.88, minZ: 0, maxZ: 0.92 },
              { minX: -wHalf + 0.1, maxX: wHalf - 0.1, minY: 0, maxY: 0.42, minZ: 0, maxZ: 0.48 }
            ]
          },
          { material: matSteel, boxes: steelBoxes },
          { material: matSlate, boxes: slateBoxes }
        ])
      )
    } else if (mb.id === 'mb_water_tower') {
      // 1×2×1 rooftop water tower on braced dark-steel trestle legs above a flat roof slab.
      assets.push(
        makeAsset(mb.id, [
          {
            material: matConcrete,
            boxes: [{ minX: -hx, maxX: hx, minY: 0, maxY: hy - 0.08, minZ: -hz, maxZ: hz }]
          },
          {
            material: matRoof,
            boxes: [{ minX: -hx, maxX: hx, minY: hy - 0.08, maxY: hy, minZ: -hz, maxZ: hz }]
          },
          {
            material: matSteel,
            boxes: [
              // 4 support legs + cross ties
              { minX: -0.78, maxX: -0.66, minY: hy, maxY: hy + 1.8, minZ: -0.78, maxZ: -0.66 },
              { minX: 0.66, maxX: 0.78, minY: hy, maxY: hy + 1.8, minZ: -0.78, maxZ: -0.66 },
              { minX: -0.78, maxX: -0.66, minY: hy, maxY: hy + 1.8, minZ: 0.66, maxZ: 0.78 },
              { minX: 0.66, maxX: 0.78, minY: hy, maxY: hy + 1.8, minZ: 0.66, maxZ: 0.78 },
              { minX: -0.92, maxX: 0.92, minY: hy + 1.72, maxY: hy + 1.88, minZ: -0.92, maxZ: 0.92 },
              { minX: -0.74, maxX: 0.74, minY: hy + 0.85, maxY: hy + 0.94, minZ: -0.74, maxZ: -0.68 },
              { minX: -0.74, maxX: 0.74, minY: hy + 0.85, maxY: hy + 0.94, minZ: 0.68, maxZ: 0.74 },
              // Steel hoops around tank
              { minX: -0.98, maxX: 0.98, minY: hy + 2.25, maxY: hy + 2.33, minZ: -0.98, maxZ: 0.98 },
              { minX: -0.98, maxX: 0.98, minY: hy + 3.05, maxY: hy + 3.13, minZ: -0.98, maxZ: 0.98 }
            ]
          },
          {
            material: matTrim,
            boxes: [
              // Tank body (faceted architectural barrel)
              { minX: -0.94, maxX: 0.94, minY: hy + 1.88, maxY: hy + 3.72, minZ: -0.94, maxZ: 0.94 }
            ]
          },
          {
            material: matSlate,
            boxes: [
              // Stepped conical cap
              { minX: -1.04, maxX: 1.04, minY: hy + 3.72, maxY: hy + 3.88, minZ: -1.04, maxZ: 1.04 },
              { minX: -0.74, maxX: 0.74, minY: hy + 3.88, maxY: hy + 4.14, minZ: -0.74, maxZ: 0.74 },
              { minX: -0.38, maxX: 0.38, minY: hy + 4.14, maxY: hy + 4.38, minZ: -0.38, maxZ: 0.38 }
            ]
          }
        ])
      )
    } else if (mb.id === 'mb_roof_penthouse') {
      // 2×1×2 rooftop mechanical penthouse / elevator overrun above flat roof deck.
      assets.push(
        makeAsset(mb.id, [
          {
            material: matConcrete,
            boxes: [
              { minX: -wHalf, maxX: wHalf, minY: 0, maxY: hy - 0.08, minZ: -dHalf, maxZ: dHalf },
              { minX: -2.05, maxX: 2.05, minY: hy, maxY: hy + 2.15, minZ: -1.95, maxZ: 1.95 }
            ]
          },
          {
            material: matRoof,
            boxes: [
              { minX: -wHalf, maxX: wHalf, minY: hy - 0.08, maxY: hy, minZ: -dHalf, maxZ: dHalf },
              { minX: -2.0, maxX: 2.0, minY: hy + 2.15, maxY: hy + 2.24, minZ: -1.9, maxZ: 1.9 }
            ]
          },
          {
            material: matTrim,
            boxes: [
              { minX: -2.14, maxX: 2.14, minY: hy + 2.12, maxY: hy + 2.36, minZ: -2.04, maxZ: -1.86 },
              { minX: -2.14, maxX: 2.14, minY: hy + 2.12, maxY: hy + 2.36, minZ: 1.86, maxZ: 2.04 },
              { minX: -2.14, maxX: -1.96, minY: hy + 2.12, maxY: hy + 2.36, minZ: -1.86, maxZ: 1.86 },
              { minX: 1.96, maxX: 2.14, minY: hy + 2.12, maxY: hy + 2.36, minZ: -1.86, maxZ: 1.86 }
            ]
          },
          {
            material: matSlate,
            boxes: [
              { minX: -1.35, maxX: 1.35, minY: hy + 0.72, maxY: hy + 1.64, minZ: 1.94, maxZ: 2.04 },
              { minX: -1.35, maxX: 1.35, minY: hy + 0.72, maxY: hy + 1.64, minZ: -2.04, maxZ: -1.94 }
            ]
          },
          {
            material: matSteel,
            boxes: [{ minX: 2.04, maxX: 2.1, minY: hy + 0.06, maxY: hy + 1.88, minZ: -0.52, maxZ: 0.52 }]
          }
        ])
      )
    } else {
      // Generic architectural grey box fallback for any custom multi-block.
      assets.push(
        makeAsset(mb.id, [
          {
            material: matConcrete,
            boxes: [{ minX: -wHalf, maxX: wHalf, minY: 0, maxY: mh * sy, minZ: -dHalf, maxZ: dHalf }]
          }
        ])
      )
    }
  }

  return new AssetLibrary(assets, sharedMaterials)
}

/**
 * Fetch, parse, and normalize a `configset.json` manifest from `url`.
 * Supports both TS-native multi-blocks (`spotSize` / `pointPattern`) and Blender ticket-45 multi-blocks (`size` / `pattern`).
 */
export async function loadConfigSetManifest(
  url: string,
  options?: { readonly fetch?: typeof fetch }
): Promise<ConfigSetManifest> {
  const fetchFn = options?.fetch ?? globalThis.fetch
  const res = await fetchFn(url)
  if (!res.ok) {
    throw new Error(`Failed to fetch configset manifest from "${url}": HTTP ${res.status}`)
  }
  const raw = (await res.json()) as ConfigSetManifest
  return normalizeConfigSetManifest(raw)
}

/**
 * Return the dev/hosted configset URL (`/assets/cfg/configset.json`) served directly by Vite dev middleware.
 */
export function resolveDevConfigSetUrl(): string | null {
  return '/assets/cfg/configset.json'
}

/**
 * Load all GLB/glTF assets referenced by `manifest` into an {@link AssetLibrary}, deduplicate shared named
 * PBR materials across GLBs, and wire per-instance `aTint` / `aWear` / `aEmission` attributes onto every material.
 */
export async function loadConfigSetAssetLibrary(
  manifest: ConfigSetManifest,
  options: LoadAssetLibraryOptions = {}
): Promise<AssetLibrary> {
  const normalized = normalizeConfigSetManifest(manifest)
  const library = await loadAssetLibrary(configSetToCatalog(normalized), {
    maxConcurrent: 8,
    dedupeMaterials: false,
    ...options
  })
  const uniqueMaterials = deduplicateLibraryMaterials(library)
  for (let i = 0; i < uniqueMaterials.length; i++) {
    const mat = uniqueMaterials[i]
    const isGlass = /glass|glaz|window|pane|vitrine/i.test(mat.name || '')
    applyInstanceAttributesToMaterial(mat, { enableEmission: isGlass })
  }
  return library
}
