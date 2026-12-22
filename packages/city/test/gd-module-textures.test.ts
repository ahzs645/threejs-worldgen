import assert from 'node:assert/strict'
import test from 'node:test'
import * as THREE from 'three'
import { type GdAssetManifest, type GdBuildingTypeSpec, createGdAssetCache, loadGdBuildingAssets } from 'threejs-city'

// A module GLB whose one mesh samples `../tex/<image>` through texture 0, the way the exported module GLBs share files.
const disposed = new Set<THREE.Texture>()
const made: Record<string, THREE.Texture> = {}
const moduleGltf = (id: string, image: string, offsetX = 0) => {
  const map = new THREE.Texture()
  map.offset.x = offsetX
  map.addEventListener('dispose', () => disposed.add(map))
  made[id] = map
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ map }))
  const scene = new THREE.Group().add(mesh)
  const json = { textures: [{ sampler: 0, extensions: { EXT_texture_webp: { source: 0 } } }], images: [{ uri: image }] }
  return { scene, parser: { json, associations: new Map([[map, { textures: 0 }]]) } }
}

const asset = (id: string) => ({
  id,
  name: id,
  category: 'module',
  file: `modules/${id}.glb`,
  bounds: {},
  materials: []
})
const spec = (modules: Partial<GdBuildingTypeSpec['modules']>) =>
  ({ modules, clutter: [], cell: [3, 3], roofMaterial: null, gableMaterial: null, buildingAsset: '' }) as never

test('GD modules share one texture per image file, sampler and transform across GLBs (city 61)', async () => {
  const images: Record<string, [string, number?]> = {
    a: ['../tex/brick.webp'],
    b: ['../tex/brick.webp'],
    c: ['../tex/brick.webp', 0.5],
    d: ['../tex/stone.webp']
  }
  const manifest = {
    name: 't',
    version: 1,
    assets: Object.keys(images).map(asset),
    buildingTypes: { one: spec({ wall: 'a', ground: 'b' }), two: spec({ wall: 'c', ground: 'd', roof: 'b' }) }
  } as unknown as GdAssetManifest
  const loader = {
    loadAsync: async (url: string) => {
      const id = url.match(/modules\/(\w+)\.glb$/)?.[1] ?? ''
      return moduleGltf(id, ...images[id])
    }
  } as never
  const cache = createGdAssetCache()
  const opts = { baseUrl: 'https://x.test/assets/glb/', loader, cache, fetchFallbackRoofMaterials: false }
  const one = await loadGdBuildingAssets(manifest, 'one', opts)
  const two = await loadGdBuildingAssets(manifest, 'two', opts)
  const map = (mod: { materials: readonly THREE.Material[] } | null) =>
    mod ? (mod.materials[0] as THREE.MeshStandardMaterial).map : null
  const [a, b, c, d] = [one.modules.wall, one.modules.ground, two.modules.wall, two.modules.ground].map(map)

  assert.ok(a && (a === made.a || a === made.b))
  assert.equal(b, a, 'same file, sampler and transform: one texture')
  assert.notEqual(c, a, 'a different offset keeps its own texture')
  assert.notEqual(d, a, 'a different file keeps its own texture')
  assert.equal(map(two.modules.roof), a, 'a module reused by another type keeps the shared texture')
  assert.equal(cache.textures?.size, 3)
  const dropped = a === made.a ? made.b : made.a
  assert.deepEqual([...disposed], [dropped], "the duplicate is disposed, so it never uploads; kept ones aren't")
})
