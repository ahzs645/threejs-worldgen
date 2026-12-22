import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createSample } from 'threejs-biomes'
import { createGlobeWorld, globeDrop } from './shared/globe-world.ts'

// Common 140: on the demo globe local y is below sea level everywhere past ~1.5 km from the origin, so a Grass
// altitude band from `seaLevel` (Grass compares it with the terrain function's local y) culled every blade there
// and bared the ground. The demos gate by height over the sphere in their terrain functions instead.
test('local y on the demo globe is below sea level 17 km out, where the ground is dry land', () => {
  const world = createGlobeWorld({ seed: 11 })
  const sea = world.options.seaLevel
  const s = createSample(8)
  for (const [x, z] of [
    [16583, -5930],
    [-12000, 9000]
  ]) {
    const y = world.frame.sample(x, z, s).elevation
    assert.ok(y < sea - 500, `local y ${y} at (${x}, ${z})`)
    assert.ok(y + globeDrop(x, z) > sea + 1, `height over the sphere ${y + globeDrop(x, z)} at (${x}, ${z})`)
  }
})

test('no demo hands Grass an altitude band built from sea level', () => {
  const offenders: string[] = []
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.test.ts'))
        for (const [i, line] of readFileSync(p, 'utf8').split('\n').entries())
          if (/\b(min|max)Altitude\s*:.*seaLevel/.test(line)) offenders.push(`${p}:${i + 1}`)
    }
  }
  walk(import.meta.dirname)
  assert.deepEqual(offenders, [])
})
