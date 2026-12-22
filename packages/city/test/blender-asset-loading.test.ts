import assert from 'node:assert/strict'
import test from 'node:test'
import { Cache, Group } from 'three/webgpu'
import { candidateBlenderAssetUrls, loadBlenderAssets, loadBlenderAssetTemplate } from 'threejs-city'

const withLocation = <T>(href: string, fn: () => T): T => {
  const g = globalThis as { location?: unknown }
  const prev = g.location
  g.location = new URL(href)
  try {
    return fn()
  } finally {
    g.location = prev
  }
}

test('asset urls: page-relative under the demo base comes first, root-absolute last (common 103)', () => {
  const urls = withLocation('https://x.test/demo/city/vanilla/city.html', () =>
    candidateBlenderAssetUrls('catalog/catalog.json')
  )
  assert.equal(urls[0], 'https://x.test/demo/assets/catalog/catalog.json')
  assert.equal(urls.at(-1), '/assets/catalog/catalog.json')
})

test('asset urls: assetBase is the only candidate (resolved against the page) besides an explicit override', () => {
  withLocation('https://x.test/demo/city/vanilla/city.html', () => {
    assert.deepEqual(candidateBlenderAssetUrls('wfc/tileset.json', '../../assets/'), [
      'https://x.test/demo/assets/wfc/tileset.json'
    ])
    assert.deepEqual(candidateBlenderAssetUrls('wfc/tileset.json', 'https://cdn.test/a', 'https://o.test/t.json'), [
      'https://o.test/t.json',
      'https://cdn.test/a/wfc/tileset.json'
    ])
  })
})

test('asset urls: no candidates outside a browser without an override', () => {
  assert.deepEqual(candidateBlenderAssetUrls('catalog/catalog.json'), [])
})

test('templates: one load per id across concurrent callers, also with a custom loader', async () => {
  const g = globalThis as { window?: unknown }
  const prevWindow = g.window
  g.window = g // loadBlenderAssetTemplate only fetches in a browser
  const seen: string[] = []
  let cacheOnDuringLoads = true
  const loader = {
    async loadAsync(url: string) {
      seen.push(url)
      await new Promise((r) => setTimeout(r, 5))
      cacheOnDuringLoads &&= Cache.enabled // textures resolve during the load; they dedupe only through Cache
      return { scene: new Group() }
    }
  }
  try {
    const opts = { baseUrl: 'https://x.test/assets/catalog/', loader, buildings: 'glb' as const }
    const [a, b] = await Promise.all([
      loadBlenderAssetTemplate('livestock-pig', opts),
      loadBlenderAssetTemplate('livestock-pig', opts)
    ])
    assert.equal(a, b)
    await loadBlenderAssets(['livestock-pig', 'livestock-sheep', 'livestock-pig', 'farm-round-bale'], opts)
    assert.deepEqual(seen.sort(), [
      'https://x.test/assets/catalog/meshes/farm-round-bale.glb',
      'https://x.test/assets/catalog/meshes/livestock-pig.glb',
      'https://x.test/assets/catalog/meshes/livestock-sheep.glb'
    ])
    assert.ok(cacheOnDuringLoads, 'THREE.Cache stays on for every overlapping load')
    assert.equal(Cache.enabled, false, 'THREE.Cache restored once the last load settles')
  } finally {
    g.window = prevWindow
  }
})
