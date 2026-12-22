import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Box3, BoxGeometry, Matrix4, MeshStandardNodeMaterial, Quaternion, Vector3 } from 'three/webgpu'
import {
  BLENDER_ASSET_CATALOG,
  GD_BUILDING_MANIFEST,
  GD_MODULE_SLOTS,
  GdBuilding,
  type GdBuildingAssets,
  type GdLoadedModule,
  type GdModuleSlot,
  gdBuildingTemplate,
  gdBuildingTypeForCatalogId
} from 'threejs-city'

const CATALOG_DIR = fileURLToPath(new URL('../../../scripts/blender/assets/catalog/', import.meta.url))
const CATALOG_BUILDING_IDS = BLENDER_ASSET_CATALOG.filter((e) => e.category === 'building').map((e) => e.id)

/** Module stand-in: one box spanning the module's exported bounds (what the GLB's geometry spans). */
function boundsProxyAssets(slug: string): GdBuildingAssets {
  const typeSpec = GD_BUILDING_MANIFEST.buildingTypes[slug]
  const byId = new Map(GD_BUILDING_MANIFEST.assets.map((a) => [a.id, a]))
  const material = new MeshStandardNodeMaterial()
  const proxy = (id: string, clutter: boolean): GdLoadedModule => {
    const a = byId.get(id)
    assert.ok(a, `${slug}: module ${id} in embedded manifest`)
    const s = a.bounds.size
    const geometry = new BoxGeometry(Math.max(s[0], 1e-4), Math.max(s[1], 1e-4), Math.max(s[2], 1e-4))
    geometry.translate(
      (a.bounds.min[0] + a.bounds.max[0]) / 2,
      (a.bounds.min[1] + a.bounds.max[1]) / 2,
      (a.bounds.min[2] + a.bounds.max[2]) / 2
    )
    return {
      id,
      parts: [{ geometry, material, localMatrix: new Matrix4() }],
      cellOffsetY: clutter ? (a.groundOffsetY ?? 0) : (a.cellOffsetY ?? a.groundOffsetY ?? 0),
      exportCellWidth: clutter ? 1 : (a.cellSize?.[0] ?? typeSpec.cell[0]),
      exportFloorHeight: clutter ? 1 : (a.cellSize?.[1] ?? typeSpec.cell[1]),
      materials: [material]
    }
  }
  const modules = {} as Record<GdModuleSlot, GdLoadedModule | null>
  for (const slot of GD_MODULE_SLOTS)
    modules[slot] = typeSpec.modules[slot] ? proxy(typeSpec.modules[slot]!, false) : null
  return {
    slug,
    typeSpec,
    modules,
    clutter: typeSpec.clutter.map((id) => proxy(id, true)),
    roofMaterials: { roof: material, ridge: material, gable: material, trim: material, gutter: material },
    landmarkUnitBounds: null,
    dispose: () => {}
  }
}

/** World AABB of a GLB from its JSON chunk alone (accessor min/max through the node hierarchy; no textures). */
function glbBounds(path: string): Box3 {
  const buf = readFileSync(path)
  const gltf = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString('utf8'))
  const box = new Box3()
  const corner = new Vector3()
  const visit = (index: number, parent: Matrix4) => {
    const n = gltf.nodes[index]
    const local = n.matrix
      ? new Matrix4().fromArray(n.matrix)
      : new Matrix4().compose(
          new Vector3(...(n.translation ?? [0, 0, 0])),
          new Quaternion(...(n.rotation ?? [0, 0, 0, 1])),
          new Vector3(...(n.scale ?? [1, 1, 1]))
        )
    const world = new Matrix4().multiplyMatrices(parent, local)
    if (n.mesh !== undefined) {
      for (const prim of gltf.meshes[n.mesh].primitives) {
        const acc = gltf.accessors[prim.attributes.POSITION]
        for (let i = 0; i < 8; i++) {
          corner.set(i & 1 ? acc.max[0] : acc.min[0], i & 2 ? acc.max[1] : acc.min[1], i & 4 ? acc.max[2] : acc.min[2])
          box.expandByPoint(corner.applyMatrix4(world))
        }
      }
    }
    for (const c of n.children ?? []) visit(c, world)
  }
  for (const root of gltf.scenes[gltf.scene ?? 0].nodes) visit(root, new Matrix4())
  return box
}

test('gd catalog: every catalog building id maps to a GD building type', () => {
  assert.equal(CATALOG_BUILDING_IDS.length, 22)
  for (const id of CATALOG_BUILDING_IDS) {
    const slug = gdBuildingTypeForCatalogId(id)
    assert.ok(slug, `${id}: has a type`)
    assert.equal(GD_BUILDING_MANIFEST.buildingTypes[slug].buildingAsset, id)
  }
  assert.equal(gdBuildingTypeForCatalogId('livestock-pig'), null)
})

test('gd catalog parity: TS-built building bounds match the flattened catalog GLB per id', (t) => {
  const probe = `${CATALOG_DIR}meshes/city-diner.glb`
  if (!existsSync(probe) || readFileSync(probe).readUInt32LE(0) !== 0x46546c67) {
    t.skip(`catalog GLBs absent (Git LFS not pulled?): ${probe}`)
    return
  }
  // Metres. Box stand-ins overshoot sloped modules (cape-cod dormers: +0.29 m in height); 21 of 22 are within 0.15.
  const tol = 0.3
  const report: string[] = []
  for (const id of CATALOG_BUILDING_IDS) {
    const slug = gdBuildingTypeForCatalogId(id)!
    const building = new GdBuilding(boundsProxyAssets(slug))
    const ts = new Box3().setFromObject(gdBuildingTemplate(building))
    const glb = glbBounds(`${CATALOG_DIR}meshes/${id}.glb`)
    const d = Math.max(
      ...ts.min.toArray().map((v, i) => Math.abs(v - glb.min.getComponent(i))),
      ...ts.max.toArray().map((v, i) => Math.abs(v - glb.max.getComponent(i)))
    )
    if (d > tol) {
      report.push(
        `${id}: ts min ${ts.min.toArray().map((v) => v.toFixed(2))} max ${ts.max.toArray().map((v) => v.toFixed(2))} | glb min ${glb.min.toArray().map((v) => v.toFixed(2))} max ${glb.max.toArray().map((v) => v.toFixed(2))} (Δ ${d.toFixed(3)})`
      )
    }
    building.dispose()
  }
  assert.deepEqual(report, [])
})
