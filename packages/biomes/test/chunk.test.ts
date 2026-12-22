import { test } from 'node:test'
import assert from 'node:assert/strict'
import { World } from '../src/world.ts'
import {
  CURVATURE_NORMAL_SCALE,
  buildChunk,
  chunkSize,
  cubeToSphere,
  sphereToFace,
  type ChunkData,
  type ChunkKey
} from '../src/chunk.ts'

const settings = { resolution: 9, rootSize: 2048, skirt: 0.02 }

// Same walk as chunk.ts's border ring: the k-th skirt vertex copies the k-th border vertex.
function borderLoop(n: number): number[] {
  const loop: number[] = []
  for (let i = 0; i < n - 1; i++) loop.push(i)
  for (let j = 0; j < n - 1; j++) loop.push(j * n + n - 1)
  for (let i = n - 1; i > 0; i--) loop.push((n - 1) * n + i)
  for (let j = n - 1; j > 0; j--) loop.push(j * n)
  return loop
}

const worldPos = (d: ChunkData, v: number): [number, number, number] => [
  d.center[0] + d.positions[v * 3],
  d.center[1] + d.positions[v * 3 + 1],
  d.center[2] + d.positions[v * 3 + 2]
]

// The morph offset must land every vertex on the parent level's *rendered* surface (not just near it):
// that is what makes a split or merge morph instead of snapping. Both levels sample the same world
// function, so even vertices already sit on the parent grid; odd ones sit on a parent edge, or on the
// diagonal shared by the parent quad's two triangles.
test('geomorph offset lands every vertex on the parent level surface', () => {
  const n = settings.resolution
  for (const planet of [false, true]) {
    const world = planet ? new World({ seed: 11, surface: 'sphere', radius: 50_000 }) : new World({ seed: 11 })
    const parentKey: ChunkKey = { face: planet ? 0 : -1, level: 4, x: 3, y: 2 }
    const parent = buildChunk(world, parentKey, settings)
    const at = (x: number, y: number) => worldPos(parent, y * n + x)
    const mid = (a: [number, number, number], b: [number, number, number]): [number, number, number] => [
      (a[0] + b[0]) / 2,
      (a[1] + b[1]) / 2,
      (a[2] + b[2]) / 2
    ]
    let max = 0,
      maxOffset = 0
    for (let oy = 0; oy < 2; oy++)
      for (let ox = 0; ox < 2; ox++) {
        const child = buildChunk(
          world,
          { face: parentKey.face, level: parentKey.level + 1, x: parentKey.x * 2 + ox, y: parentKey.y * 2 + oy },
          settings
        )
        for (let j = 0; j < n; j++)
          for (let i = 0; i < n; i++) {
            const p = (ox * (n - 1) + i) / 2,
              q = (oy * (n - 1) + j) / 2
            const surface =
              p % 1 === 0 && q % 1 === 0
                ? at(p, q)
                : p % 1 === 0
                  ? mid(at(p, q - 0.5), at(p, q + 0.5))
                  : q % 1 === 0
                    ? mid(at(p - 0.5, q), at(p + 0.5, q))
                    : mid(at(p - 0.5, q + 0.5), at(p + 0.5, q - 0.5))
            const v = j * n + i
            const coarse = worldPos(child, v)
            for (let k = 0; k < 3; k++) coarse[k] += child.morph[v * 3 + k]
            for (let k = 0; k < 3; k++) max = Math.max(max, Math.abs(coarse[k] - surface[k]))
            maxOffset = Math.max(
              maxOffset,
              Math.hypot(child.morph[v * 3], child.morph[v * 3 + 1], child.morph[v * 3 + 2])
            )
          }
      }
    assert.ok(maxOffset > 0.01, `${planet ? 'planet' : 'plane'} morph is not a no-op (${maxOffset} m)`)
    assert.ok(max < 0.01, `${planet ? 'planet' : 'plane'} parent-surface error ${max} m`)
  }
})

// A finer neighbour cracks against this chunk by its own deviation from this surface. The skirt must hang
// deeper than that, at every neighbouring level, so a level seam never opens a hole.
test('skirt hangs deeper than the crack a finer neighbouring level opens', () => {
  const n = settings.resolution
  for (const planet of [false, true]) {
    const world = planet ? new World({ seed: 5, surface: 'sphere', radius: 50_000 }) : new World({ seed: 5 })
    const parentKey: ChunkKey = { face: planet ? 0 : -1, level: 3, x: 2, y: 3 }
    const parent = buildChunk(world, parentKey, settings)
    const border = borderLoop(n)
    const depth = Math.hypot(
      ...[0, 1, 2].map((k) => parent.positions[n * n * 3 + k] - parent.positions[border[0] * 3 + k])
    )
    assert.ok(
      depth >= chunkSize(world, parentKey, settings.rootSize) * settings.skirt,
      `${planet ? 'planet' : 'plane'} skirt fraction`
    )
    let crack = 0
    for (let oy = 0; oy < 2; oy++)
      for (let ox = 0; ox < 2; ox++) {
        const child = buildChunk(
          world,
          { face: parentKey.face, level: parentKey.level + 1, x: parentKey.x * 2 + ox, y: parentKey.y * 2 + oy },
          settings
        )
        for (let v = 0; v < n * n; v++)
          crack = Math.max(crack, Math.hypot(child.morph[v * 3], child.morph[v * 3 + 1], child.morph[v * 3 + 2]))
      }
    assert.ok(depth > crack, `${planet ? 'planet' : 'plane'} skirt ${depth} m vs crack ${crack} m`)
    // The skirt keeps the border's morph offset, so the wall stays attached while the chunk morphs.
    for (let k = 0; k < border.length; k++)
      for (let c = 0; c < 3; c++) assert.equal(parent.morph[(n * n + k) * 3 + c], parent.morph[border[k] * 3 + c])
  }
})

// Every main-grid triangle faces up/out; every skirt triangle faces away from the chunk centre.
function checkWinding(world: World, face: number) {
  const c = buildChunk(world, { face, level: face < 0 ? 3 : 4, x: face < 0 ? -2 : 5, y: face < 0 ? 1 : 7 }, settings)
  const p = c.positions,
    idx = c.index,
    n = settings.resolution
  const up =
    face < 0
      ? [0, 1, 0]
      : (() => {
          const l = Math.hypot(...c.center)
          return c.center.map((v) => v / l)
        })()
  let mainBad = 0,
    skirtBad = 0
  for (let t = 0; t < idx.length; t += 3) {
    const [a, b, d] = [idx[t], idx[t + 1], idx[t + 2]]
    const e1 = [0, 1, 2].map((k) => p[b * 3 + k] - p[a * 3 + k]),
      e2 = [0, 1, 2].map((k) => p[d * 3 + k] - p[a * 3 + k])
    const nrm = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]
    const skirt = a >= n * n || b >= n * n || d >= n * n
    if (!skirt) {
      if (nrm[0] * up[0] + nrm[1] * up[1] + nrm[2] * up[2] <= 0) mainBad++
    } else {
      const mid = [0, 1, 2].map((k) => (p[a * 3 + k] + p[b * 3 + k] + p[d * 3 + k]) / 3)
      if (nrm[0] * mid[0] + nrm[1] * mid[1] + nrm[2] * mid[2] <= 0) skirtBad++
    }
  }
  return { mainBad, skirtBad }
}

test('plane chunk triangles face up and skirts face out', () => {
  assert.deepEqual(checkWinding(new World({ seed: 3 }), -1), { mainBad: 0, skirtBad: 0 })
})

test('planet chunk triangles face out on all six cube faces', () => {
  const world = new World({ seed: 3, surface: 'sphere', radius: 50_000 })
  for (let f = 0; f < 6; f++) assert.deepEqual(checkWinding(world, f), { mainBad: 0, skirtBad: 0 }, `face ${f}`)
})

test('cube projection round-trips through sphereToFace', () => {
  for (let f = 0; f < 6; f++)
    for (const [u, v] of [
      [0, 0],
      [0.5, -0.3],
      [-0.9, 0.9]
    ]) {
      const d = cubeToSphere(f, u, v)
      assert.ok(Math.abs(Math.hypot(...d) - 1) < 1e-9)
      assert.equal(sphereToFace(...d).face, f)
    }
})

test('neighbouring plane chunks share border heights exactly', () => {
  const world = new World({ seed: 9 })
  const a = buildChunk(world, { face: -1, level: 2, x: 0, y: 0 }, settings)
  const b = buildChunk(world, { face: -1, level: 2, x: 1, y: 0 }, settings)
  const n = settings.resolution
  for (let j = 0; j < n; j++) {
    const ya = a.positions[(j * n + n - 1) * 3 + 1] + a.center[1],
      yb = b.positions[j * n * 3 + 1] + b.center[1]
    assert.ok(Math.abs(ya - yb) < 1e-3, `row ${j}: ${ya} vs ${yb}`)
  }
})

test('invalid options from GUIs or URLs are sanitised instead of producing NaN', () => {
  const world = new World({
    seed: 7,
    continents: { scale: 0, octaves: 0 },
    mountains: { scale: Number.NaN },
    rules: { maxBiomes: 0 }
  })
  const s = world.sampleAt(100, 0, 100)
  assert.ok(Number.isFinite(s.elevation) && s.count > 0)
  world.set({ hills: { scale: -5 } })
  assert.ok(Number.isFinite(world.sampleAt(5, 0, 5).elevation))
})

// The same area at two levels must agree at every world position both levels sample: the level only
// changes tessellation. Before the fix each chunk filtered noise by its own spacing, so shared vertices
// sampled different terrain (coarse peaks flattened, biome weights and colours changed).
test('chunk elevation, biome weights and colour do not depend on the LOD level', () => {
  const settings = { resolution: 9, rootSize: 2048, skirt: 0.02 }
  const n = settings.resolution
  for (const planet of [false, true]) {
    const world = planet ? new World({ seed: 11, surface: 'sphere', radius: 50_000 }) : new World({ seed: 11 })
    const R = world.options.radius
    const coarse = { face: planet ? 0 : -1, level: 4, x: 3, y: 2 }
    const coarseSize = chunkSize(world, coarse, settings.rootSize)
    const step = planet ? 2 / 2 ** coarse.level : 0
    const c = buildChunk(world, coarse, settings)
    const elevation = (d: typeof c, v: number) =>
      planet
        ? Math.hypot(
            d.center[0] + d.positions[v * 3],
            d.center[1] + d.positions[v * 3 + 1],
            d.center[2] + d.positions[v * 3 + 2]
          ) - R
        : d.center[1] + d.positions[v * 3 + 1]
    let shared = 0,
      maxElevation = 0,
      maxColor = 0,
      maxDirect = 0
    const p: [number, number, number] = [0, 0, 0]
    const s = world.sampleAt(0, 0, 0)
    for (let oy = 0; oy < 2; oy++)
      for (let ox = 0; ox < 2; ox++) {
        const f = buildChunk(
          world,
          { face: coarse.face, level: coarse.level + 1, x: coarse.x * 2 + ox, y: coarse.y * 2 + oy },
          settings
        )
        for (let j = 0; j < n; j += 2)
          for (let i = 0; i < n; i += 2) {
            // Fine vertices that coincide with the coarse grid (children sit 2×2 inside the parent).
            const ci = (ox * (n - 1)) / 2 + i / 2,
              cj = (oy * (n - 1)) / 2 + j / 2
            const cv = cj * n + ci,
              fv = j * n + i
            shared++
            maxElevation = Math.max(maxElevation, Math.abs(elevation(c, cv) - elevation(f, fv)))
            for (let k = 0; k < 3; k++) {
              maxColor = Math.max(
                maxColor,
                Math.abs(c.colors[cv * 3 + k] - f.colors[fv * 3 + k]),
                Math.abs(c.biomeColors[cv * 3 + k] - f.biomeColors[fv * 3 + k])
              )
            }
            // ...and both match the world's authoritative (unfiltered) sample at that point.
            if (planet) {
              const u = -1 + (coarse.x + ci / (n - 1)) * step,
                v = -1 + (coarse.y + cj / (n - 1)) * step
              cubeToSphere(coarse.face, u, v, p)
              p[0] *= R
              p[1] *= R
              p[2] *= R
            } else {
              p[0] = (coarse.x + ci / (n - 1)) * coarseSize
              p[1] = 0
              p[2] = (coarse.y + cj / (n - 1)) * coarseSize
            }
            maxDirect = Math.max(maxDirect, Math.abs(elevation(c, cv) - world.sampleAt(p[0], p[1], p[2], s).elevation))
          }
      }
    assert.equal(shared, 4 * 5 * 5)
    assert.ok(
      maxElevation < (planet ? 0.02 : 0.002),
      `${planet ? 'planet' : 'plane'} elevation delta ${maxElevation} m`
    )
    assert.ok(
      maxDirect < (planet ? 0.02 : 0.002),
      `${planet ? 'planet' : 'plane'} filtered-vs-authoritative delta ${maxDirect} m`
    )
    assert.ok(maxColor < 1e-4, `${planet ? 'planet' : 'plane'} colour delta ${maxColor}`)
  }
})

test('buildChunk packs bounded heightfield curvature / cavity AO into normal length', () => {
  const n = settings.resolution
  // Completely flat terrain produces exact unit normals (curvature = 0 -> normalScale = 1).
  const flatWorld = new World({
    seed: 1,
    continents: {
      curve: [
        [-1, 12],
        [1, 12]
      ]
    },
    mountains: { height: 0 },
    hills: { height: 0 },
    detail: { height: 0 },
    micro: { height: 0 },
    rivers: { enabled: false },
    volcanoes: { chance: 0 }
  })
  const flat = buildChunk(flatWorld, { face: -1, level: 2, x: 0, y: 0 }, settings)
  for (let v = 0; v < flat.normals.length / 3; v++) {
    const len = Math.hypot(flat.normals[v * 3], flat.normals[v * 3 + 1], flat.normals[v * 3 + 2])
    assert.ok(Math.abs(len - 1) < 1e-5, `flat vertex ${v} expected unit normal, got ${len}`)
  }

  // Rugged plane and spherical planet produce concave cavities (< 1) and convex ridges (> 1) within bounds.
  const border = borderLoop(n)
  for (const planet of [false, true]) {
    const world = planet
      ? new World({ seed: 7, surface: 'sphere', radius: 60_000, mountains: { height: 2200, threshold: 0.1 } })
      : new World({ seed: 7, mountains: { height: 1400, threshold: 0.1 } })
    const m = 17
    const chunk = buildChunk(world, { face: planet ? 0 : -1, level: 3, x: 1, y: 1 }, { ...settings, resolution: m })
    const b17 = borderLoop(m)
    let minLen = Infinity,
      maxLen = -Infinity
    for (let v = 0; v < m * m; v++) {
      const len = Math.hypot(chunk.normals[v * 3], chunk.normals[v * 3 + 1], chunk.normals[v * 3 + 2])
      assert.ok(Number.isFinite(len), 'normal length must be finite')
      assert.ok(
        len >= 1 - CURVATURE_NORMAL_SCALE - 1e-5 && len <= 1 + CURVATURE_NORMAL_SCALE + 1e-5,
        `normal length ${len} out of bounds`
      )
      minLen = Math.min(minLen, len)
      maxLen = Math.max(maxLen, len)
    }
    assert.ok(minLen < 0.9, `${planet ? 'planet' : 'plane'} expected concave valleys (< 0.9), min=${minLen}`)
    assert.ok(maxLen > 1.1, `${planet ? 'planet' : 'plane'} expected convex ridges (> 1.1), max=${maxLen}`)

    // Verify interior vertex normal lengths match the sign of (center - neighborAverage).
    if (!planet) {
      let checked = 0
      for (let j = 1; j < m - 1; j++) {
        for (let i = 1; i < m - 1; i++) {
          const v = j * m + i
          const h = (ii: number, jj: number) => chunk.center[1] + chunk.positions[(jj * m + ii) * 3 + 1]
          const avg =
            0.2 * (h(i - 1, j) + h(i + 1, j) + h(i, j - 1) + h(i, j + 1)) +
            0.05 * (h(i - 1, j - 1) + h(i + 1, j - 1) + h(i - 1, j + 1) + h(i + 1, j + 1))
          const diff = h(i, j) - avg
          const len = Math.hypot(chunk.normals[v * 3], chunk.normals[v * 3 + 1], chunk.normals[v * 3 + 2])
          if (diff > 1) {
            assert.ok(len > 1, `convex vertex (${i},${j}) diff=${diff} should have len > 1, got ${len}`)
            checked++
          } else if (diff < -1) {
            assert.ok(len < 1, `concave vertex (${i},${j}) diff=${diff} should have len < 1, got ${len}`)
            checked++
          }
        }
      }
      assert.ok(checked > 20, `expected >20 curved interior vertices checked, got ${checked}`)
    }

    // Skirts must inherit their border vertex's exact packed normal length.
    for (let k = 0; k < b17.length; k++) {
      const si = m * m + k
      const vi = b17[k]
      const sLen = Math.hypot(chunk.normals[si * 3], chunk.normals[si * 3 + 1], chunk.normals[si * 3 + 2])
      const vLen = Math.hypot(chunk.normals[vi * 3], chunk.normals[vi * 3 + 1], chunk.normals[vi * 3 + 2])
      assert.ok(Math.abs(sLen - vLen) < 1e-6, 'skirt copies border packed normal length')
    }
  }
  assert.ok(border.length > 0)
})

test('neighbouring plane chunks agree on curvature-packed normals across seams', () => {
  const world = new World({ seed: 9, mountains: { height: 1200 } })
  const a = buildChunk(world, { face: -1, level: 2, x: 0, y: 0 }, settings)
  const b = buildChunk(world, { face: -1, level: 2, x: 1, y: 0 }, settings)
  const n = settings.resolution
  for (let j = 0; j < n; j++) {
    const va = j * n + n - 1
    const vb = j * n
    for (let c = 0; c < 3; c++) {
      assert.ok(
        Math.abs(a.normals[va * 3 + c] - b.normals[vb * 3 + c]) < 1e-5,
        `seam normal component ${c} mismatch at row ${j}`
      )
    }
  }
})

test('near chunks carry the forest floor: biome litter colour and the canopy cover over it (common 125)', () => {
  const world = new World({ seed: 11 })
  const n = settings.resolution
  // 128 m chunks at resolution 9 put every vertex on a 16 m cover lattice point: the floor holds coverAt there.
  let forest = 0
  for (const x of [0, 6, 12]) {
    const d = buildChunk(world, { face: -1, level: 4, x, y: 0 }, settings)
    for (let v = 0; v < n * n; v++) {
      const [wx, , wz] = worldPos(d, v)
      assert.equal(d.floor[v * 4 + 3], Math.fround(world.coverAt(wx, wz).cover))
      for (let c = 0; c < 3; c++) assert.ok(d.floor[v * 4 + c] > 0 && d.floor[v * 4 + c] < 0.5, 'dark litter tone')
      assert.ok(d.floor[v * 4] > d.floor[v * 4 + 2], 'brown or olive, not blue')
      if (d.floor[v * 4 + 3] > 0.9) forest++
    }
    // Skirts copy their border vertex.
    borderLoop(n).forEach((b, k) => {
      for (let c = 0; c < 4; c++) assert.equal(d.floor[(n * n + k) * 4 + c], d.floor[b * 4 + c])
    })
  }
  assert.ok(forest > 50, `expected stands in this corner of seed 11, got ${forest} covered vertices`)
  // Far chunks carry no cover: the material has faded the floor out before they are drawn.
  const far = buildChunk(world, { face: -1, level: 3, x: 0, y: 0 }, settings)
  for (let v = 0; v < far.floor.length / 4; v++) assert.equal(far.floor[v * 4 + 3], 0)

  // On a planet the cover is read in the world's local frame, where its tangent plane meets each vertex's direction.
  const planet = new World({ seed: 11, surface: 'sphere', radius: 50_000, origin: [0, 0] })
  const f = planet.frame
  let err = 0
  for (const x of [255, 256]) {
    const d = buildChunk(planet, { face: 4, level: 9, x, y: 256 }, settings)
    for (let v = 0; v < n * n; v++) {
      const p = worldPos(d, v)
      const t = 50_000 / (p[0] * f.up[0] + p[1] * f.up[1] + p[2] * f.up[2])
      const q = p.map((c, i) => c * t - f.origin[i])
      const lx = q[0] * f.east[0] + q[1] * f.east[1] + q[2] * f.east[2]
      const lz = -(q[0] * f.north[0] + q[1] * f.north[1] + q[2] * f.north[2])
      err += Math.abs(d.floor[v * 4 + 3] - planet.coverAt(lx, lz).cover) / (2 * n * n)
    }
  }
  assert.ok(err < 0.03, `planet floor cover should follow coverAt in the frame, mean error ${err}`)
})

// Forest from orbit (common 128): the vertex data the canopy is shaded from must not step where two cube faces meet.
test('chunks on neighbouring cube faces agree on every vertex they share: position, climate, colour, canopy, floor', () => {
  const world = new World({ seed: 11, surface: 'sphere', radius: 50_000, origin: [0, 45] })
  const n = settings.resolution
  const last = 2 ** 9 - 1
  // +z face's east edge is +x face's west edge (u = x / z = 1 there, u = -z / x = -1 here; v = y / |x| on both).
  let shared = 0
  for (const y of [255, 256]) {
    const a = buildChunk(world, { face: 4, level: 9, x: last, y }, settings)
    const b = buildChunk(world, { face: 0, level: 9, x: 0, y }, settings)
    for (let v = 0; v < n * n; v++) {
      const pa = worldPos(a, v)
      for (let w = 0; w < n * n; w++) {
        const pb = worldPos(b, w)
        if (Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]) > 0.01) continue
        shared++
        for (let c = 0; c < 4; c++) {
          assert.equal(a.floor[v * 4 + c], b.floor[w * 4 + c], `floor ${c} at vertex ${v}`)
          assert.equal(a.canopy[v * 4 + c], b.canopy[w * 4 + c], `canopy ${c} at vertex ${v}`)
        }
        for (let c = 0; c < 3; c++) {
          assert.equal(a.climate[v * 4 + c], b.climate[w * 4 + c], `climate ${c} at vertex ${v}`)
          assert.equal(a.colors[v * 3 + c], b.colors[w * 3 + c], `colour ${c} at vertex ${v}`)
          // Slope and normals come from each face's own grid neighbours: equal to a fraction of a percent.
          assert.ok(Math.abs(a.normals[v * 3 + c] - b.normals[w * 3 + c]) < 1e-3, `normal ${c} at vertex ${v}`)
        }
        const slope = a.climate[v * 4 + 3]
        assert.ok(Math.abs(slope - b.climate[w * 4 + 3]) < 0.01 * slope + 1e-4, `slope at vertex ${v}`)
      }
    }
  }
  assert.equal(shared, 2 * n, 'one column of each chunk lies on the face edge')
})
