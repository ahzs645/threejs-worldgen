import { readFileSync } from 'node:fs'
import { hasRealAsset } from './real-asset.ts'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  CONFIG_TABLE,
  VolumeDetailSession,
  VolumeGrid,
  WALL_CONFIG_BYTE,
  compileConfigSet,
  createSyntheticConfigSet,
  diffConfigSetSymmetryTable,
  formatConfigBits,
  normalizeConfigSetManifest,
  rotateSockets,
  solveVolumeDetail,
  spotByteFacesDirection,
  symmetryMaskToIds,
  transformDetailSockets,
  transformToEulerAndScale,
  validateConfigSet,
  type CompiledConfigSet,
  type ConfigSetManifest,
  type ConfigSetSymmetryEntry,
  type DetailSolution,
  type Rotation,
  type TileSockets
} from '../src/core.ts'

const REAL_CONFIGSET_PATH = fileURLToPath(
  new URL('../../../scripts/blender/assets/cfg/configset.json', import.meta.url)
)

function loadRealConfigSetIfPresent(): ConfigSetManifest | null {
  if (!hasRealAsset(REAL_CONFIGSET_PATH)) return null
  return JSON.parse(readFileSync(REAL_CONFIGSET_PATH, 'utf8')) as ConfigSetManifest
}

/** Build a multi-wing 6-storey architectural courtyard block matching the volume-editor demo. */
function buildCourtyardTestGrid(): VolumeGrid {
  const grid = new VolumeGrid([16, 10, 16])
  grid.fillBox([3, 0, 3], [12, 4, 12])
  grid.carve([6, 0, 6], [9, 4, 9])
  grid.fillBox([3, 5, 3], [12, 6, 5])
  grid.fillBox([3, 5, 6], [5, 5, 10])
  grid.carve([3, 0, 11], [4, 6, 12])
  return grid
}

function assertFacadeCoherenceInvariants(
  compiled: CompiledConfigSet,
  sol: DetailSolution,
  options: { readonly expectStreetPzStorefronts?: boolean; readonly label: string }
): {
  readonly upperWallCount: number
  readonly upperWindowOrPlainCount: number
  readonly floorWindowStylesByFacade: Map<string, Map<number, Set<string>>>
  readonly balconyCount: number
  readonly storefrontCount: number
} {
  const [sx, sy, sz] = sol.spotDims
  const subAt = (x: number, y: number, z: number) => {
    if (x < 0 || y < 0 || z < 0 || x >= sx || y >= sy || z >= sz) return null
    const idx = x + sx * (z + sz * y)
    if (sol.reservedSpots[idx] !== 0) return null
    const si = sol.subtypeIndices[idx]
    return si >= 0 ? compiled.subtypes[si] : null
  }
  const byteAt = (x: number, y: number, z: number) => {
    if (x < 0 || y < 0 || z < 0 || x >= sx || y >= sy || z >= sz) return 0
    return sol.spotBytes[x + sx * (z + sz * y)]
  }
  const isResAt = (x: number, y: number, z: number) => {
    if (x < 0 || y < 0 || z < 0 || x >= sx || y >= sy || z >= sz) return false
    return sol.reservedSpots[x + sx * (z + sz * y)] !== 0
  }

  const floorWindowStylesByFacade = new Map<string, Map<number, Set<string>>>()
  let upperWallCount = 0
  let upperWindowOrPlainCount = 0
  let balconyCount = 0
  let storefrontCount = 0

  // Check max adjacent plain-wall runs along every facade plane (upper and ground).
  for (let y = 0; y < sy; y++) {
    for (const byte of [0x33, 0xcc, 0x55, 0xaa]) {
      const alongX = byte === 0x33 || byte === 0xcc
      const outerMax = alongX ? sz : sx
      const innerMax = alongX ? sx : sz
      for (let o = 0; o < outerMax; o++) {
        let run = 0
        for (let i = 0; i <= innerMax; i++) {
          let isPlain = false
          if (i < innerMax) {
            const x = alongX ? i : o
            const z = alongX ? o : i
            if (byteAt(x, y, z) === byte && !isResAt(x, y, z)) {
              const sub = subAt(x, y, z)
              if (sub) {
                const cat = sub.def.category.toLowerCase()
                const tags = sub.tagSet
                if (y >= 1) {
                  isPlain = cat === 'base' || tags.has('plain')
                } else {
                  isPlain =
                    (cat === 'base' || tags.has('plain') || tags.has('ground')) &&
                    !tags.has('storefront') &&
                    !tags.has('entrance') &&
                    !tags.has('door') &&
                    !tags.has('window') &&
                    !tags.has('fire_escape')
                }
              }
            }
          }
          if (isPlain) {
            run++
          } else {
            assert.ok(
              run <= 2,
              `[${options.label}] Facade byte=0x${byte.toString(16)} plane=${o}@y=${y} had ${run} adjacent plain walls (max 2)`
            )
            run = 0
          }
        }
      }
    }
  }

  for (let y = 0; y < sy; y++) {
    for (let z = 0; z < sz; z++) {
      for (let x = 0; x < sx; x++) {
        const byte = byteAt(x, y, z)
        if (CONFIG_TABLE[byte].canonical !== WALL_CONFIG_BYTE) continue
        if (isResAt(x, y, z)) continue
        const sub = subAt(x, y, z)
        assert.ok(sub, `[${options.label}] Missing wall subtype at (${x},${y},${z})`)

        const tags = sub.tagSet
        const cat = sub.def.category.toLowerCase()
        const isDoor = tags.has('entrance') || tags.has('door') || cat.includes('door')
        const isStorefront = tags.has('storefront') || cat.includes('storefront')
        const isBalcony = tags.has('balcony') || cat.includes('balcony')
        const isBay = tags.has('bay') || cat.includes('bay')
        const isFireEscape = tags.has('fire_escape') || cat.includes('fire_escape')
        const isLadder = tags.has('ladder') || cat.includes('ladder')
        const isMech = tags.has('mechanical') || tags.has('industrial') || tags.has('vent') || cat.includes('vent')
        const isUpperWindow = tags.has('window') && !tags.has('ground')
        const isPlain = cat === 'base' || tags.has('plain')

        // 1. Doors only on ground floor (y === 0).
        if (y > 0) {
          assert.equal(isDoor, false, `[${options.label}] Door ${sub.def.id} placed above ground at y=${y}`)
          assert.equal(isStorefront, false, `[${options.label}] Storefront ${sub.def.id} placed above ground at y=${y}`)
        }

        // 2. Balconies & bay windows only on upper floors (y >= 1), and vertically stacked.
        if (isBalcony) {
          balconyCount++
          assert.ok(y >= 1, `[${options.label}] Balcony ${sub.def.id} placed on ground floor at (${x},${y},${z})`)
          if (y + 1 < sy && byteAt(x, y + 1, z) === byte && !isResAt(x, y + 1, z)) {
            const above = subAt(x, y + 1, z)
            assert.ok(
              above?.tagSet.has('balcony'),
              `[${options.label}] Balcony at (${x},${y},${z}) did not stack into (${x},${y + 1},${z}): got ${above?.def.id}`
            )
          }
          if (y >= 2 && byteAt(x, y - 1, z) === byte && !isResAt(x, y - 1, z)) {
            const below = subAt(x, y - 1, z)
            assert.ok(
              below?.tagSet.has('balcony'),
              `[${options.label}] Balcony at (${x},${y},${z}) has non-balcony below at (${x},${y - 1},${z}): got ${below?.def.id}`
            )
          }
        }

        if (isBay) {
          assert.ok(y >= 1, `[${options.label}] Bay window ${sub.def.id} placed on ground floor at (${x},${y},${z})`)
          if (y + 1 < sy && byteAt(x, y + 1, z) === byte && !isResAt(x, y + 1, z)) {
            const above = subAt(x, y + 1, z)
            assert.ok(above?.tagSet.has('bay'), `[${options.label}] Bay at (${x},${y},${z}) did not stack upward`)
          }
        }

        // 3. Fire escapes & ladders stack vertically without floating.
        if (isFireEscape) {
          if (sub.sockets.py !== '__open__' && y + 1 < sy && byteAt(x, y + 1, z) === byte && !isResAt(x, y + 1, z)) {
            const above = subAt(x, y + 1, z)
            assert.ok(
              above?.tagSet.has('fire_escape'),
              `[${options.label}] Fire escape at (${x},${y},${z}) broken above by ${above?.def.id}`
            )
          }
          if (sub.sockets.ny !== '__open__' && y >= 2 && byteAt(x, y - 1, z) === byte && !isResAt(x, y - 1, z)) {
            const below = subAt(x, y - 1, z)
            assert.ok(
              below?.tagSet.has('fire_escape'),
              `[${options.label}] Fire escape at (${x},${y},${z}) broken below by ${below?.def.id}`
            )
          }
        }

        if (isLadder) {
          if (y + 1 < sy && byteAt(x, y + 1, z) === byte && !isResAt(x, y + 1, z)) {
            const above = subAt(x, y + 1, z)
            assert.ok(above?.tagSet.has('ladder'), `[${options.label}] Ladder at (${x},${y},${z}) broken above`)
          }
        }

        // 4. Ground-floor storefront continuity along horizontal wall runs.
        if (y === 0) {
          if (options.expectStreetPzStorefronts && byte === 0x33) {
            assert.equal(
              isStorefront,
              true,
              `[${options.label}] Expected continuous +Z street storefront at (${x},0,${z}), got ${sub.def.id}`
            )
          }
          if (isStorefront) {
            storefrontCount++
            const dx = byte === 0x33 || byte === 0xcc ? 1 : 0
            const dz = byte === 0x55 || byte === 0xaa ? 1 : 0
            for (const dir of [-1, 1]) {
              const nx = x + dx * dir
              const nz = z + dz * dir
              if (byteAt(nx, 0, nz) === byte && !isResAt(nx, 0, nz)) {
                const neighbor = subAt(nx, 0, nz)
                assert.ok(
                  neighbor?.tagSet.has('storefront'),
                  `[${options.label}] Storefront band broken between (${x},0,${z}) and (${nx},0,${nz}): got ${neighbor?.def.id}`
                )
              }
            }
          }
        }

        // 5. Upper-floor per-floor window style uniformity + suppression of louvers on primary facades.
        if (y >= 1) {
          upperWallCount++
          if (isUpperWindow || isPlain) upperWindowOrPlainCount++
          if (byte === 0x33 || byte === 0x55) {
            assert.equal(isMech, false, `[${options.label}] Louver/mechanical ${sub.def.id} mixed into primary facade`)
          }
          if (isUpperWindow) {
            const plane = byte === 0x33 || byte === 0xcc ? z : x
            const fKey = `${byte}:${plane}`
            let byFloor = floorWindowStylesByFacade.get(fKey)
            if (!byFloor) {
              byFloor = new Map()
              floorWindowStylesByFacade.set(fKey, byFloor)
            }
            let styles = byFloor.get(y)
            if (!styles) {
              styles = new Set()
              byFloor.set(y, styles)
            }
            styles.add(sub.def.id)
          }
        }
      }
    }
  }

  for (const [fKey, byFloor] of floorWindowStylesByFacade) {
    for (const [floorY, styles] of byFloor) {
      assert.ok(
        styles.size <= 1,
        `[${options.label}] Facade ${fKey} floor y=${floorY} mixed multiple window types: ${[...styles].join(', ')}`
      )
    }
  }

  return { upperWallCount, upperWindowOrPlainCount, floorWindowStylesByFacade, balconyCount, storefrontCount }
}

describe('Blender/TS symmetry table diff & rotation convention parity (ticket 50)', () => {
  it('detects zero diffs on a valid 256-entry table and reports injected canonical/k/mirror/symmetryMask diffs', () => {
    const validTable: ConfigSetSymmetryEntry[] = CONFIG_TABLE.map((e) => ({
      byte: e.byte,
      bits: formatConfigBits(e.byte),
      canonical: e.canonical,
      canonicalBits: formatConfigBits(e.canonical),
      k: e.k,
      mirror: e.mirror,
      symmetryMask: e.symmetryMask,
      symmetry: symmetryMaskToIds(e.symmetryMask)
    }))
    assert.deepEqual(diffConfigSetSymmetryTable(validTable), [])

    const broken = [...validTable]
    broken[20] = { ...broken[20], k: ((broken[20].k + 1) & 3) as Rotation, mirror: !broken[20].mirror }
    broken[51] = { ...broken[51], symmetryMask: 0xff }
    const diffs = diffConfigSetSymmetryTable(broken)
    assert.ok(diffs.some((d) => d.byte === 20 && d.field === 'k'))
    assert.ok(diffs.some((d) => d.byte === 20 && d.field === 'mirror'))
    assert.ok(diffs.some((d) => d.byte === 51 && d.field === 'symmetryMask'))
  })

  it('matches guide rotation convention R: (x,z)->(1-z,x) = rotation.y -pi/2 vs ticket 42 contract rot +1 = +pi/2', () => {
    const r1 = transformToEulerAndScale(1, false)
    assert.deepEqual(r1.scale, [1, 1, 1])
    assert.ok(Math.abs(r1.rotation[1] - -Math.PI / 2) < 1e-12)

    const mr1 = transformToEulerAndScale(1, true)
    assert.deepEqual(mr1.scale, [-1, 1, 1])
    assert.ok(Math.abs(mr1.rotation[1] - Math.PI / 2) < 1e-12)

    const sampleSockets: TileSockets = {
      px: '1',
      nx: '2',
      pz: '3s',
      nz: '4f',
      py: 'vfire_0',
      ny: 'vfire_0'
    }
    for (let k = 0; k < 4; k++) {
      const contractRot = ((4 - k) & 3) as Rotation
      assert.deepEqual(
        transformDetailSockets(sampleSockets, k as Rotation, false),
        rotateSockets(sampleSockets, contractRot)
      )
    }
  })

  it('diffs ticket 45 real configset.json symmetry table (all 256 bytes) against CONFIG_TABLE', (t) => {
    const raw = loadRealConfigSetIfPresent()
    if (!raw) {
      t.skip(
        `Real Blender configset not present at ${REAL_CONFIGSET_PATH}; ` +
          'regenerate with: blender -b --factory-startup --python scripts/blender/cfg_export.py -- --out scripts/blender/assets/cfg --seed 45'
      )
      return
    }

    assert.ok(Array.isArray(raw.symmetry), 'Expected configset.json to include top-level symmetry array')
    assert.equal(raw.symmetry.length, 256)

    const diffs = diffConfigSetSymmetryTable(raw.symmetry)
    assert.deepEqual(diffs, [], `Expected 0 symmetry mismatches against CONFIG_TABLE, found ${diffs.length}`)

    const normalized = normalizeConfigSetManifest(raw)
    const validation = validateConfigSet(normalized)
    assert.equal(validation.valid, true, validation.errors.map((e) => e.message).join('; '))
    assert.equal(validation.warnings.length, 0)
    assert.equal(normalized.configurations.length, 55)
    assert.equal(normalized.multiBlocks?.length, 4)
    for (const mb of normalized.multiBlocks ?? []) {
      assert.equal(mb.spotSize.length, 3)
      const [sx, sy, sz] = mb.spotSize
      assert.equal(mb.pointPattern.length, (sx + 1) * (sy + 1) * (sz + 1))
    }
  })
})

describe('Detail WFC facade coherence (ticket 50 acceptance)', () => {
  it('enforces per-floor window alignment, floor rhythm, ground doors, stacked balconies & continuous storefronts (synthetic)', () => {
    const configSet = createSyntheticConfigSet()
    const compiled = compileConfigSet(configSet)
    const grid = buildCourtyardTestGrid()

    let totalUpperWalls = 0
    let totalWindowOrPlain = 0
    let sawFloorToFloorRhythm = false

    for (const seed of [7, 11, 23, 42]) {
      const sol = solveVolumeDetail(grid, compiled, {
        seed,
        enableMultiBlocks: true,
        regionRules: [
          {
            min: [0, 0, 0],
            max: [14, 0, 14],
            facing: ['pz'],
            requireTags: ['storefront'],
            filterMode: 'matching-only'
          }
        ]
      })
      assert.equal(sol.status, 'solved')

      // Verify determinism per seed.
      const solRepeat = solveVolumeDetail(grid, compiled, {
        seed,
        enableMultiBlocks: true,
        regionRules: [
          {
            min: [0, 0, 0],
            max: [14, 0, 14],
            facing: ['pz'],
            requireTags: ['storefront'],
            filterMode: 'matching-only'
          }
        ]
      })
      assert.deepEqual(sol.subtypeIndices, solRepeat.subtypeIndices)
      assert.deepEqual(sol.transformIds, solRepeat.transformIds)

      const summary = assertFacadeCoherenceInvariants(compiled, sol, {
        expectStreetPzStorefronts: true,
        label: `synthetic seed=${seed}`
      })
      totalUpperWalls += summary.upperWallCount
      totalWindowOrPlain += summary.upperWindowOrPlainCount
      assert.ok(summary.storefrontCount >= 4, `Expected continuous street storefronts for seed=${seed}`)

      for (const byFloor of summary.floorWindowStylesByFacade.values()) {
        const y1 = byFloor.get(1)
        const y2 = byFloor.get(2)
        if (y1 && y2 && y1.size === 1 && y2.size === 1 && [...y1][0] !== [...y2][0]) {
          sawFloorToFloorRhythm = true
        }
      }
    }

    const dominantRatio = totalWindowOrPlain / Math.max(1, totalUpperWalls)
    assert.ok(
      dominantRatio >= 0.7,
      `Expected plain wall + window rhythm to dominate (>= 70%), got ${(dominantRatio * 100).toFixed(1)}%`
    )
    assert.equal(
      sawFloorToFloorRhythm,
      true,
      'Expected distinct floor-to-floor window tier rhythm (piano nobile vs shaft)'
    )
  })

  it('preserves balcony vertical stacking & facade coherence across incremental 1-point edits', () => {
    const configSet = createSyntheticConfigSet()
    const compiled = compileConfigSet(configSet)
    const grid = new VolumeGrid([12, 8, 12])
    grid.fillBox([2, 0, 2], [9, 5, 9])

    const session = new VolumeDetailSession(grid, compiled, {
      seed: 19,
      enableMultiBlocks: false,
      regionRules: [
        {
          min: [5, 2, 9],
          max: [5, 2, 9],
          requireTags: ['balcony'],
          filterMode: 'strict'
        },
        {
          min: [0, 0, 0],
          max: [10, 0, 10],
          facing: ['pz'],
          requireTags: ['storefront'],
          filterMode: 'matching-only'
        }
      ]
    })

    const initial = session.solveFull()
    assert.equal(initial.status, 'solved')
    const sumInit = assertFacadeCoherenceInvariants(compiled, initial, {
      expectStreetPzStorefronts: true,
      label: 'balcony-stack-init'
    })
    assert.ok(sumInit.balconyCount >= 4, `Expected full vertical balcony stack (y=1..4), got ${sumInit.balconyCount}`)

    // Edit an adjacent point on the facade and verify incremental re-solve keeps coherence intact.
    grid.set(3, 6, 9, 1)
    const inc = session.solveIncremental()
    assert.equal(inc.solution.status, 'solved')
    assert.ok(inc.recomputedConfigSpots <= 8)
    assertFacadeCoherenceInvariants(compiled, inc.solution, {
      expectStreetPzStorefronts: true,
      label: 'balcony-stack-incremental'
    })
  })

  it('enforces full facade coherence and meets performance budgets on ticket 45 real Blender configset.json', (t) => {
    const raw = loadRealConfigSetIfPresent()
    if (!raw) {
      t.skip(`Real Blender configset not present at ${REAL_CONFIGSET_PATH}`)
      return
    }

    const manifest = normalizeConfigSetManifest(raw)
    const compiled = compileConfigSet(manifest)
    const grid = buildCourtyardTestGrid()

    let totalUpperWalls = 0
    let totalWindowOrPlain = 0
    let sawFloorToFloorRhythm = false

    for (const seed of [7, 15, 31]) {
      const sol = solveVolumeDetail(grid, compiled, {
        seed,
        enableMultiBlocks: true,
        regionRules: [
          {
            min: [0, 0, 0],
            max: [14, 0, 14],
            facing: ['pz'],
            requireTags: ['storefront'],
            filterMode: 'matching-only'
          }
        ]
      })
      assert.equal(sol.status, 'solved')
      const summary = assertFacadeCoherenceInvariants(compiled, sol, {
        expectStreetPzStorefronts: true,
        label: `blender-real seed=${seed}`
      })
      totalUpperWalls += summary.upperWallCount
      totalWindowOrPlain += summary.upperWindowOrPlainCount
      assert.ok(summary.storefrontCount >= 4)

      for (const byFloor of summary.floorWindowStylesByFacade.values()) {
        const y1 = byFloor.get(1)
        const y2 = byFloor.get(2)
        if (y1 && y2 && y1.size === 1 && y2.size === 1 && [...y1][0] !== [...y2][0]) {
          sawFloorToFloorRhythm = true
        }
      }
    }

    const dominantRatio = totalWindowOrPlain / Math.max(1, totalUpperWalls)
    assert.ok(
      dominantRatio >= 0.7,
      `Expected plain wall + window rhythm to dominate on real configset (>= 70%), got ${(dominantRatio * 100).toFixed(1)}%`
    )
    assert.equal(sawFloorToFloorRhythm, true)

    // Verify 64×16×64 solve < 1 s and 1-point edit < 16 ms on the real Blender 83-subtype configset.
    const cityGrid = new VolumeGrid([64, 16, 64])
    for (let bz = 0; bz < 4; bz++) {
      for (let bx = 0; bx < 4; bx++) {
        const x0 = 2 + bx * 15
        const z0 = 2 + bz * 15
        const h = 4 + ((bx * 3 + bz * 5) % 8)
        cityGrid.fillBox([x0, 0, z0], [x0 + 11, h, z0 + 11])
      }
    }
    const citySession = new VolumeDetailSession(cityGrid, compiled, { seed: 7 })
    const citySol = citySession.solveFull()
    assert.equal(citySol.status, 'solved')
    assert.ok(
      citySol.stats.elapsedMs < 1000,
      `Real configset 64×16×64 solve took ${citySol.stats.elapsedMs.toFixed(1)} ms (budget < 1000 ms)`
    )

    cityGrid.set(5, 7, 5, 1)
    const inc = citySession.solveIncremental()
    assert.equal(inc.solution.status, 'solved')
    assert.ok(inc.recomputedConfigSpots <= 8)
    assert.ok(
      inc.solution.stats.elapsedMs < 16,
      `Real configset 1-point edit took ${inc.solution.stats.elapsedMs.toFixed(2)} ms (budget < 16 ms)`
    )
    console.log(
      `[benchmark] real Blender configset 64×16×64: full=${citySol.stats.elapsedMs.toFixed(1)}ms | 1-pt edit=${inc.solution.stats.elapsedMs.toFixed(2)}ms`
    )
  })

  it('bounds adjacent plain-wall runs to <= 2 across 10 seeds (including seed 2) while allowing forced-plain regions', (t) => {
    const raw = loadRealConfigSetIfPresent()
    const manifest = raw ? normalizeConfigSetManifest(raw) : createSyntheticConfigSet()
    const compiled = compileConfigSet(manifest)
    const grid = buildCourtyardTestGrid()

    // Seeds 1..10 (seed 2 previously produced 6 adjacent plain brick columns across a whole facade).
    for (let seed = 1; seed <= 10; seed++) {
      const sol = solveVolumeDetail(grid, compiled, {
        seed,
        enableMultiBlocks: true,
        regionRules: [
          {
            min: [0, 0, 0],
            max: [14, 0, 14],
            facing: ['pz'],
            requireTags: ['storefront'],
            filterMode: 'matching-only'
          }
        ]
      })
      assert.equal(sol.status, 'solved', `seed=${seed} failed to solve`)
      assertFacadeCoherenceInvariants(compiled, sol, {
        expectStreetPzStorefronts: true,
        label: `maxPlainRun<=2 seed=${seed}`
      })
    }

    // Strict maxPlainRun: 1 prevents even pairs of adjacent plain columns.
    const compiledMax1 = compileConfigSet(manifest, { facadeCoherence: { maxPlainRun: 1 } })
    const solMax1 = solveVolumeDetail(grid, compiledMax1, {
      seed: 2,
      enableMultiBlocks: false,
      facadeCoherence: { maxPlainRun: 1 }
    })
    assert.equal(solMax1.status, 'solved')
    const [sx, sy, sz] = solMax1.spotDims
    for (let y = 1; y < sy; y++) {
      for (const byte of [0x33, 0xcc, 0x55, 0xaa]) {
        const alongX = byte === 0x33 || byte === 0xcc
        const outerMax = alongX ? sz : sx
        const innerMax = alongX ? sx : sz
        for (let o = 0; o < outerMax; o++) {
          let run = 0
          for (let i = 0; i <= innerMax; i++) {
            let isPlain = false
            if (i < innerMax) {
              const x = alongX ? i : o
              const z = alongX ? o : i
              const idx = x + sx * (z + sz * y)
              if (
                solMax1.spotBytes[idx] === byte &&
                solMax1.reservedSpots[idx] === 0 &&
                solMax1.subtypeIndices[idx] >= 0
              ) {
                const sub = compiledMax1.subtypes[solMax1.subtypeIndices[idx]]
                isPlain = sub.def.category.toLowerCase() === 'base' || sub.tagSet.has('plain')
              }
            }
            if (isPlain) run++
            else {
              assert.ok(run <= 1, `maxPlainRun=1 violated at y=${y} byte=0x${byte.toString(16)}: run=${run}`)
              run = 0
            }
          }
        }
      }
    }

    // When an explicit regionRule forces plain-only on 4+ columns (no window/feature placeable), solve still succeeds.
    const smallGrid = new VolumeGrid([10, 5, 10])
    smallGrid.fillBox([2, 0, 2], [7, 3, 7])
    const forcedPlain = solveVolumeDetail(smallGrid, compiled, {
      seed: 2,
      enableMultiBlocks: false,
      regionRules: [
        {
          min: [2, 1, 7],
          max: [7, 3, 7],
          facing: ['pz'],
          categories: ['base'],
          filterMode: 'strict'
        }
      ]
    })
    assert.equal(
      forcedPlain.status,
      'solved',
      'Expected forced-plain regionRule to fall back cleanly without contradiction'
    )
    if (!raw) t.diagnostic('Tested with synthetic configset (real configset.json not present)')
  })

  it('ticket 62: guarantees >= 1 window/entrance per floor on short 1-2 bay exterior facades and keeps loading docks strictly on rear/service facades away from storefronts', (t) => {
    const raw = loadRealConfigSetIfPresent()
    const manifest = raw ? normalizeConfigSetManifest(raw) : createSyntheticConfigSet()
    const compiled = compileConfigSet(manifest)

    // 1. Short 1-bay and 2-bay straight-wall wings: every unreserved straight-wall facade run gets >= 1 window/entrance per floor.
    const narrowGrid = new VolumeGrid([12, 6, 12])
    // 4×4 point block -> 3×3 outer footprint -> 1 straight-wall bay per side; plus 5×4 wing -> 2 straight-wall bays.
    narrowGrid.fillBox([2, 0, 2], [5, 4, 5])
    narrowGrid.fillBox([6, 0, 2], [9, 3, 4])
    for (let seed = 1; seed <= 10; seed++) {
      const sol = solveVolumeDetail(narrowGrid, compiled, { seed, enableMultiBlocks: false })
      assert.equal(sol.status, 'solved', `narrow wing seed=${seed} failed`)
      const [sx, sy, sz] = sol.spotDims
      for (let y = 0; y < sy; y++) {
        for (const byte of [0x33, 0xcc, 0x55, 0xaa]) {
          const alongX = byte === 0x33 || byte === 0xcc
          const outerMax = alongX ? sz : sx
          const innerMax = alongX ? sx : sz
          for (let o = 0; o < outerMax; o++) {
            let runLen = 0
            let hasOpening = false
            const flush = () => {
              if (runLen >= 1) {
                assert.equal(
                  hasOpening,
                  true,
                  `seed=${seed} y=${y} byte=0x${byte.toString(16)} plane=${o}: ${runLen}-bay facade had 0 windows/entrances`
                )
              }
              runLen = 0
              hasOpening = false
            }
            for (let i = 0; i < innerMax; i++) {
              const x = alongX ? i : o
              const z = alongX ? o : i
              const idx = x + sx * (z + sz * y)
              if (sol.spotBytes[idx] === byte && sol.reservedSpots[idx] === 0 && sol.subtypeIndices[idx] >= 0) {
                runLen++
                const sub = compiled.subtypes[sol.subtypeIndices[idx]]
                const tags = sub.tagSet
                const cat = sub.def.category.toLowerCase()
                const isOpening =
                  tags.has('window') ||
                  tags.has('balcony') ||
                  tags.has('bay') ||
                  tags.has('fire_escape') ||
                  tags.has('storefront') ||
                  tags.has('entrance') ||
                  tags.has('door') ||
                  cat.includes('window') ||
                  cat.includes('storefront') ||
                  cat.includes('door')
                if (isOpening) hasOpening = true
              } else {
                flush()
              }
            }
            flush()
          }
        }
      }
    }

    // 2. Loading docks (mb_loading_dock) only on rear/service facades (-Z / -X), never on +Z / +X or next to a storefront run.
    const grid = buildCourtyardTestGrid()
    let totalLoadingDocks = 0
    for (let seed = 1; seed <= 10; seed++) {
      const sol = solveVolumeDetail(grid, compiled, {
        seed,
        enableMultiBlocks: true,
        regionRules: [
          {
            min: [0, 0, 0],
            max: [14, 0, 14],
            facing: ['pz'],
            requireTags: ['storefront'],
            filterMode: 'matching-only'
          }
        ]
      })
      assert.equal(sol.status, 'solved', `courtyard seed=${seed} failed`)
      const [sx, , sz] = sol.spotDims
      const docks = sol.multiBlockPlacements.filter(
        (m) => m.id.includes('loading_dock') || m.tags?.includes('loading') || m.tags?.includes('industrial')
      )
      totalLoadingDocks += docks.length
      for (const dock of docks) {
        const dockFacadePlanes = new Set<string>()
        for (let dy = 0; dy < dock.spotSize[1]; dy++) {
          const y = dock.anchor[1] + dy
          for (let dz = 0; dz < dock.spotSize[2]; dz++) {
            const z = dock.anchor[2] + dz
            for (let dx = 0; dx < dock.spotSize[0]; dx++) {
              const x = dock.anchor[0] + dx
              const byte = sol.spotBytes[x + sx * (z + sz * y)]
              assert.equal(
                spotByteFacesDirection(byte, 'pz'),
                false,
                `seed=${seed}: loading dock ${dock.id} placed on primary +Z street facade at (${x},${y},${z})`
              )
              assert.equal(
                spotByteFacesDirection(byte, 'px'),
                false,
                `seed=${seed}: loading dock ${dock.id} placed on primary +X street facade at (${x},${y},${z})`
              )
              assert.ok(
                spotByteFacesDirection(byte, 'nz') || spotByteFacesDirection(byte, 'nx'),
                `seed=${seed}: loading dock ${dock.id} must face rear/service -Z or -X at (${x},${y},${z})`
              )
              if (y === 0 && (byte === 0xcc || byte === 0xaa)) {
                dockFacadePlanes.add(`${byte}:${byte === 0xcc ? z : x}`)
              }
            }
          }
        }
        // Verify zero storefront tiles exist on the same ground facade plane as any loading dock.
        for (const key of dockFacadePlanes) {
          const [bStr, pStr] = key.split(':')
          const byte = Number(bStr)
          const plane = Number(pStr)
          const alongX = byte === 0xcc
          const innerMax = alongX ? sx : sz
          for (let i = 0; i < innerMax; i++) {
            const x = alongX ? i : plane
            const z = alongX ? plane : i
            const idx = x + sx * z
            if (sol.spotBytes[idx] !== byte || sol.reservedSpots[idx] !== 0 || sol.subtypeIndices[idx] < 0) continue
            const sub = compiled.subtypes[sol.subtypeIndices[idx]]
            assert.equal(
              sub.tagSet.has('storefront'),
              false,
              `seed=${seed}: storefront ${sub.def.id} placed on same ground facade plane as ${dock.id} at (${x},0,${z})`
            )
          }
        }
      }
    }
    assert.ok(
      totalLoadingDocks > 0,
      'Expected at least one loading dock placed on rear/service facades across 10 seeds'
    )
    if (!raw) t.diagnostic('Tested with synthetic configset (real configset.json not present)')
  })
})
