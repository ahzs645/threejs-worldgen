import { test } from 'node:test'
import assert from 'node:assert/strict'
import { definitionAt, findExport, listDemos, loadGraph, resolveImport } from './viewer/source.ts'

test('listDemos pairs variants and skips stubs', () => {
  const demos = listDemos([
    'demos.html',
    'index.html',
    'viewer.html',
    'grass/vanilla/index.html',
    'grass/react/r3f.html',
    'grass/vanilla/corn.html',
    'grass/react/corn-r3f.html',
    'sky/vanilla/sky.html',
    'world.html'
  ])
  assert.deepEqual(demos, [
    { pkg: 'grass', name: 'grass', vanilla: 'grass/vanilla/index.html', react: 'grass/react/r3f.html' },
    { pkg: 'grass', name: 'corn', vanilla: 'grass/vanilla/corn.html', react: 'grass/react/corn-r3f.html' },
    { pkg: 'sky', name: 'sky', vanilla: 'sky/vanilla/sky.html' },
    { pkg: 'worldgen', name: 'world', vanilla: 'world.html' }
  ])
})

const files = new Map<string, string>([
  ['/example/grass/react/r3f.html', '<script type="module" src="./r3f.tsx"></script>'],
  [
    '/example/grass/react/r3f.tsx',
    [
      "import { Grass, presets as p } from 'threejs-grass/react'",
      "import * as Shared from '../../shared/shared'",
      "import * as THREE from 'three'",
      'const local = 1',
      'Grass(p, Shared.paint, THREE.Mesh, local)'
    ].join('\n')
  ],
  ['/example/shared/shared.ts', 'export function paint() {}'],
  ['/packages/grass/src/index.ts', "export * from './grass'\nexport { presets } from './presets'"],
  ['/packages/grass/src/react.tsx', "export { Grass } from './grass'\nexport * from './index'"],
  ['/packages/grass/src/grass.ts', 'export class Grass {}'],
  ['/packages/grass/src/presets.ts', 'export const presets = {}']
])
const has = (p: string) => files.has(p)
const app = '/example/grass/react/r3f.tsx'
const code = files.get(app) ?? ''
const at = (needle: string, nth = 0) => {
  let i = -1
  for (let k = 0; k <= nth; k++) i = code.indexOf(needle, i + 1)
  return i + 1
}

test('resolveImport maps package aliases and relative paths', () => {
  assert.equal(resolveImport('threejs-grass', app, has), '/packages/grass/src/index.ts')
  assert.equal(resolveImport('threejs-grass/react', app, has), '/packages/grass/src/react.tsx')
  assert.equal(resolveImport('../../shared/shared.js', app, has), '/example/shared/shared.ts')
  assert.equal(resolveImport('three', app, has), undefined)
})

test('loadGraph follows html scripts and imports', async () => {
  const graph = await loadGraph('/example/grass/react/r3f.html', has, async (p) => files.get(p) ?? '')
  assert.deepEqual([...graph.keys()].sort(), [...files.keys()].sort())
})

test('findExport follows re-exports', () => {
  assert.deepEqual(findExport(files, '/packages/grass/src/react.tsx', 'presets'), {
    path: '/packages/grass/src/presets.ts',
    offset: 'export const '.length
  })
})

test('definitionAt jumps to imports, namespaces, locals and specifiers', () => {
  const grass = { path: '/packages/grass/src/grass.ts', offset: 'export class '.length }
  assert.deepEqual(definitionAt(files, app, at('Grass', 1)), grass)
  assert.deepEqual(definitionAt(files, app, at('p,')), { path: '/packages/grass/src/presets.ts', offset: 13 })
  assert.deepEqual(definitionAt(files, app, at('paint')), { path: '/example/shared/shared.ts', offset: 16 })
  assert.deepEqual(definitionAt(files, app, at('local)')), { path: app, offset: code.indexOf('local') })
  assert.deepEqual(definitionAt(files, app, at('threejs-grass')), { path: '/packages/grass/src/react.tsx', offset: 0 })
  assert.equal(definitionAt(files, app, at('Mesh')), undefined)
})
