// Generation is never random: every value derives from the world seed (hash4 / mulberry32 / seedOf), so the same
// seed and options give the same world on any machine, in any streaming order (.scratch/common/issues/13).
// This fails on any runtime randomness call in package sources, demos or the landing site, with file:line.
// No allow-list: if something truly needs non-generation randomness, add an explicit path with a reason here.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const RANDOM = /\bMath\.random\s*\(|\bgetRandomValues\s*\(|\brandomUUID\s*\(/
const CODE = /\.(?:[cm]?[jt]sx?|html)$/
const SKIP = /(?:^|\/)(?:node_modules|dist)\//

function sources() {
  const pkgs = readdirSync(join(root, 'packages')).map((p) => join('packages', p, 'src'))
  return [...pkgs, 'example', 'landing'].flatMap((dir) =>
    readdirSync(join(root, dir), { recursive: true })
      .map((f) => join(dir, f))
      .filter((f) => CODE.test(f) && !SKIP.test(f))
  )
}

test('the pattern catches runtime randomness calls', () => {
  for (const s of ['Math.random()', 'Math.random ()', 'crypto.getRandomValues(a)', 'crypto.randomUUID()'])
    assert.match(s, RANDOM)
  assert.doesNotMatch('hash4(seed, x, z) // no Math.random', RANDOM)
})

test('no Math.random / getRandomValues / randomUUID in packages/*/src, example/ or landing/', () => {
  const files = sources()
  assert.ok(files.length > 100, `scanned only ${files.length} files`)
  const hits = files.flatMap((f) =>
    readFileSync(join(root, f), 'utf8')
      .split('\n')
      .flatMap((line, i) => (RANDOM.test(line) ? [`${f}:${i + 1}: ${line.trim()}`] : []))
  )
  assert.deepEqual(hits, [], `seed and hash instead (hash4 / mulberry32 / seedOf):\n${hits.join('\n')}`)
})
