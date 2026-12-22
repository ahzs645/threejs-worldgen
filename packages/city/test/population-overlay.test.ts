import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FrontSide, Mesh, MeshStandardNodeMaterial, PerspectiveCamera, type BufferGeometry } from 'three/webgpu'
import { World } from '../../biomes/src/world.ts'
import { aggregatePopulation } from '../src/population-model.ts'
import { densityT } from '../src/population-map.ts'
import { Population } from '../src/population.ts'
import { PopulationOverlay } from '../src/population-overlay.ts'

const small = { radius: 7000, totalPopulation: 250_000 }

function findMesh(overlay: PopulationOverlay, name: string): Mesh {
  let found: Mesh | null = null
  overlay.object.traverse((obj) => {
    if (!found && obj instanceof Mesh && obj.name === name && obj.visible) found = obj
  })
  assert.ok(found, `expected visible mesh "${name}"`)
  return found
}

function collectNodes(root: unknown): unknown[] {
  const seen = new Set<unknown>()
  const out: unknown[] = []
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object' || seen.has(node)) return
    seen.add(node)
    out.push(node)
    for (const v of Object.values(node as Record<string, unknown>)) {
      if (Array.isArray(v)) for (const item of v) visit(item)
      else if (v && typeof v === 'object' && 'isNode' in v) visit(v)
    }
  }
  visit(root)
  return out
}

function expectedCellTops(population: Population, overlay: PopulationOverlay): Map<string, number> {
  const { data } = population
  const o = overlay.options
  const f = data.grid.frame
  const gap = Math.max(0, Math.min(0.49, o.gap))
  const extrude = Math.max(0, o.extrude)
  const tops = new Map<string, number>()
  for (const cell of aggregatePopulation(data, overlay.resolution).values()) {
    if (cell.landUse === 'water' && o.mode !== 'landUse') continue
    if (cell.population <= 0 && (o.mode === 'density' || o.mode === 'lights')) continue
    const [cx, cz] = data.grid.centerLocal(cell.cell)
    if (!Number.isFinite(cx) || !Number.isFinite(cz)) continue
    const ring = data.grid
      .boundaryLocal(cell.cell)
      .filter(([x, z]) => Number.isFinite(x) && Number.isFinite(z))
      .map(([x, z]): [number, number] => [x + (cx - x) * gap, z + (cz - z) * gap])
    if (ring.length < 3) continue
    let ground = f.height(cx, cz)
    for (const [x, z] of ring) ground = Math.max(ground, f.height(x, z))
    const base = ground + o.offset
    const t = o.mode === 'density' ? densityT(cell.density, o.style) : o.mode === 'lights' ? cell.light : 0
    tops.set(cell.cell, base + extrude * t)
  }
  return tops
}

function worldToLocal(
  wx: number,
  wy: number,
  wz: number,
  anchor: [number, number, number],
  population: Population
): [number, number, number] {
  const f = population.data.grid.frame
  const qx = wx + anchor[0] - f.origin[0]
  const qy = wy + anchor[1] - f.origin[1]
  const qz = wz + anchor[2] - f.origin[2]
  return [
    qx * f.east[0] + qy * f.east[1] + qz * f.east[2],
    qx * f.up[0] + qy * f.up[1] + qz * f.up[2],
    -(qx * f.north[0] + qy * f.north[1] + qz * f.north[2])
  ]
}

function assertValidCellNormalsAndWinding(geometry: BufferGeometry, up: readonly [number, number, number]) {
  const pos = geometry.getAttribute('position')
  const nor = geometry.getAttribute('normal')
  assert.ok(pos && nor, 'cell geometry has position and normal attributes')
  assert.equal(nor.itemSize, 3)
  assert.equal(nor.count, pos.count)
  assert.ok(pos.count >= 18 && pos.count % 3 === 0, 'non-empty triangle soup')

  let topCount = 0
  let sideCount = 0
  for (let i = 0; i < pos.count; i += 3) {
    const ax = pos.getX(i),
      ay = pos.getY(i),
      az = pos.getZ(i)
    const bx = pos.getX(i + 1),
      by = pos.getY(i + 1),
      bz = pos.getZ(i + 1)
    const cx = pos.getX(i + 2),
      cy = pos.getY(i + 2),
      cz = pos.getZ(i + 2)

    const e1x = bx - ax,
      e1y = by - ay,
      e1z = bz - az
    const e2x = cx - ax,
      e2y = cy - ay,
      e2z = cz - az
    const gx = e1y * e2z - e1z * e2y
    const gy = e1z * e2x - e1x * e2z
    const gz = e1x * e2y - e1y * e2x
    const gLen = Math.hypot(gx, gy, gz)

    for (let k = 0; k < 3; k++) {
      const nx = nor.getX(i + k),
        ny = nor.getY(i + k),
        nz = nor.getZ(i + k)
      assert.ok(Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz), 'finite normal')
      const nLen = Math.hypot(nx, ny, nz)
      assert.ok(Math.abs(nLen - 1) < 1e-4, `unit normal length (got ${nLen})`)
      if (gLen > 1e-5) {
        const dotFace = (nx * gx + ny * gy + nz * gz) / gLen
        assert.ok(dotFace > 0.99, `FrontSide CCW winding aligns with normal (dot=${dotFace})`)
      }
    }

    const dotUp = nor.getX(i) * up[0] + nor.getY(i) * up[1] + nor.getZ(i) * up[2]
    if (dotUp > 0.9) topCount++
    else if (Math.abs(dotUp) < 0.15) sideCount++
  }
  assert.ok(topCount > 0 && sideCount > 0, 'both top caps and extruded side walls have valid normals')
}

test('PopulationOverlay uses FrontSide MeshStandardNodeMaterial, unit normals, and depth prepass for translucent sorting', () => {
  for (const world of [new World({ seed: 1 }), new World({ seed: 2, surface: 'sphere', radius: 120_000 })]) {
    const frame = world.options.surface === 'sphere' ? world.frameAt(20, 30) : world.frame
    const pop = new Population(world, small, frame)
    const overlay = new PopulationOverlay({ population: pop })

    const cellMesh = findMesh(overlay, 'population-cells')
    const depthMesh = findMesh(overlay, 'population-cells-depth')

    assert.ok(cellMesh.material instanceof MeshStandardNodeMaterial, 'cells use MeshStandardNodeMaterial')
    assert.equal(cellMesh.material.side, FrontSide, 'cells cull back faces with FrontSide')
    assert.equal(cellMesh.material.transparent, true)
    assert.equal(cellMesh.material.depthWrite, false)
    assert.equal(cellMesh.material.emissiveNode, null, 'non-lights mode does not emit glow')

    assert.equal(depthMesh.geometry, cellMesh.geometry, 'depth prepass shares geometry with cell mesh')
    assert.ok(!Array.isArray(depthMesh.material))
    assert.equal(depthMesh.material.side, FrontSide)
    assert.equal(depthMesh.material.colorWrite, false)
    assert.equal(depthMesh.material.depthWrite, true)
    assert.ok(depthMesh.renderOrder < cellMesh.renderOrder, 'depth prepass executes before translucent color pass')

    assertValidCellNormalsAndWinding(cellMesh.geometry, pop.data.grid.frame.up)

    // Opaque mode disables depth prepass and writes depth directly on the FrontSide PBR mesh.
    overlay.set({ opacity: 1 })
    const opaqueCells = findMesh(overlay, 'population-cells')
    assert.ok(opaqueCells.material instanceof MeshStandardNodeMaterial)
    assert.equal(opaqueCells.material.transparent, false)
    assert.equal(opaqueCells.material.depthWrite, true)
    assert.equal(opaqueCells.material.side, FrontSide)
    let visibleDepth = false
    overlay.object.traverse((obj) => {
      if (obj instanceof Mesh && obj.name === 'population-cells-depth' && obj.visible) visibleDepth = true
    })
    assert.equal(visibleDepth, false, 'opaque mode skips separate depth prepass')

    overlay.dispose()
    pop.dispose()
  }
})

test('mode: lights drives warm sodium-amber HDR emissiveNode instead of flat unlit colors', () => {
  const world = new World({ seed: 1 })
  const pop = new Population(world, small)
  const overlay = new PopulationOverlay({ population: pop, mode: 'lights' })

  const cellMesh = findMesh(overlay, 'population-cells')
  const mat = cellMesh.material as MeshStandardNodeMaterial
  assert.ok(mat instanceof MeshStandardNodeMaterial)
  assert.ok(mat.emissiveNode, 'lights mode wires emissiveNode')
  assert.ok(mat.colorNode, 'lights mode attenuates diffuse albedo to avoid flat muddy yellow/brown hexes')

  const aLight = cellMesh.geometry.getAttribute('aLight')
  assert.ok(aLight, 'geometry carries aLight attribute')
  assert.equal(aLight.itemSize, 2)
  let maxLight = 0
  for (let i = 0; i < aLight.count; i++) {
    const l = aLight.getX(i)
    const mask = aLight.getY(i)
    assert.ok(l >= 0 && l <= 1, 'light intensity normalized to 0..1')
    assert.ok(mask > 0.5 && mask <= 1, 'face mask weights top/side radiance')
    maxLight = Math.max(maxLight, l)
  }
  assert.ok(maxLight > 0.5, 'populated cells carry strong night-light values')

  const graphNodes = collectNodes(mat.emissiveNode)
  const hasLightAttr = graphNodes.some((n) => (n as { _attributeName?: string })._attributeName === 'aLight')
  assert.ok(hasLightAttr, 'emissiveNode reads aLight geometry attribute')

  const vec3Consts = graphNodes
    .filter((n): n is { isConstNode: boolean; value: { isVector3: boolean; x: number; y: number; z: number } } => {
      const rec = n as { isConstNode?: boolean; value?: { isVector3?: boolean } }
      return Boolean(rec.isConstNode && rec.value?.isVector3)
    })
    .map((n) => n.value)
  assert.ok(
    vec3Consts.some((v) => v.x > v.y && v.y > v.z && v.x >= 0.9),
    'emissiveNode includes warm sodium-amber RGB palette (R > G > B)'
  )

  const floatConsts = graphNodes
    .filter((n): n is { isConstNode: boolean; value: number } => {
      const rec = n as { isConstNode?: boolean; value?: unknown }
      return Boolean(rec.isConstNode && typeof rec.value === 'number')
    })
    .map((n) => n.value)
  assert.ok(
    floatConsts.some((v) => v > 1.5),
    'emissiveNode drives HDR emission above 1.0'
  )

  overlay.set({ mode: 'density' })
  assert.equal((findMesh(overlay, 'population-cells').material as MeshStandardNodeMaterial).emissiveNode, null)

  overlay.dispose()
  pop.dispose()
})

test('network corridors conform above max(ground, cellTop) + networkOffset and use anti-aliased ribbons', () => {
  for (const world of [new World({ seed: 1 }), new World({ seed: 2, surface: 'sphere', radius: 120_000 })]) {
    const frame = world.options.surface === 'sphere' ? world.frameAt(20, 30) : world.frame
    const pop = new Population(world, small, frame)
    const overlay = new PopulationOverlay({ population: pop, extrude: 400, networkOffset: 3 })

    const cellMesh = findMesh(overlay, 'population-cells')
    const lineMesh = findMesh(overlay, 'population-networks')
    const lineMat = lineMesh.material as MeshStandardNodeMaterial
    assert.ok(lineMat instanceof MeshStandardNodeMaterial)
    assert.ok(lineMat.opacityNode && lineMat.emissiveNode, 'ribbons use TSL AA opacityNode and emissiveNode')
    assert.ok(lineMesh.renderOrder > cellMesh.renderOrder, 'ribbons render after cells')

    const aaNodes = collectNodes(lineMat.opacityNode)
    assert.ok(
      aaNodes.some((n) => (n as { method?: string }).method === 'fwidth'),
      'ribbon opacityNode uses fwidth anti-aliasing'
    )

    const g = lineMesh.geometry
    const pos = g.getAttribute('position')
    const nor = g.getAttribute('normal')
    const uvAttr = g.getAttribute('uv')
    const idx = g.getIndex()
    assert.ok(pos && nor && uvAttr && idx, 'ribbon geometry has position, normal, uv, and index')
    assert.ok(pos.count > 0 && idx.count > 0)

    const anchor = frame.toWorld(pop.data.options.center[0], 0, pop.data.options.center[1])
    const tops = expectedCellTops(pop, overlay)
    const res = overlay.resolution
    const up = frame.up

    let elevatedAboveTallPrism = 0
    for (let i = 0; i < pos.count; i++) {
      const nx = nor.getX(i),
        ny = nor.getY(i),
        nz = nor.getZ(i)
      assert.ok(Math.abs(Math.hypot(nx, ny, nz) - 1) < 1e-4, 'unit ribbon normal')
      assert.ok(nx * up[0] + ny * up[1] + nz * up[2] > 0.3, 'ribbon normal faces upward')
      assert.ok(Math.abs(Math.abs(uvAttr.getX(i)) - 1.35) < 1e-4, 'ribbon UV carries AA margin')

      const [lx, ly, lz] = worldToLocal(pos.getX(i), pos.getY(i), pos.getZ(i), anchor, pop)
      const ground = frame.height(lx, lz)
      const cellTop = tops.get(pop.data.grid.cellAtLocal(lx, lz, res)) ?? -Infinity
      const minClearance = Math.max(ground, cellTop) + overlay.options.networkOffset
      assert.ok(
        ly >= minClearance - 1e-2,
        `ribbon vertex ${i} clears terrain & prism top (${ly.toFixed(2)} >= ${minClearance.toFixed(2)})`
      )
      if (cellTop > ground + 50) elevatedAboveTallPrism++
    }
    assert.ok(elevatedAboveTallPrism > 0, 'network corridors cross and elevate cleanly over extruded prisms')

    // Check triangle midpoints over tall prisms to ensure ramps never clip through prism roofs/walls.
    for (let t = 0; t < idx.count; t += 3) {
      const i0 = idx.getX(t),
        i1 = idx.getX(t + 1),
        i2 = idx.getX(t + 2)
      const mx = (pos.getX(i0) + pos.getX(i1) + pos.getX(i2)) / 3
      const my = (pos.getY(i0) + pos.getY(i1) + pos.getY(i2)) / 3
      const mz = (pos.getZ(i0) + pos.getZ(i1) + pos.getZ(i2)) / 3
      const [lx, ly, lz] = worldToLocal(mx, my, mz, anchor, pop)
      const cellTop = tops.get(pop.data.grid.cellAtLocal(lx, lz, res)) ?? -Infinity
      if (Number.isFinite(cellTop)) {
        assert.ok(
          ly >= cellTop + overlay.options.networkOffset - 1e-2,
          `ribbon midpoint over cell clears prism top (${ly.toFixed(2)} >= ${(cellTop + overlay.options.networkOffset).toFixed(2)})`
        )
      }
    }

    // Lights mode with extrusion: ribbons also clear light-extruded columns.
    overlay.set({ extrude: 400, mode: 'lights' })
    const lightLines = findMesh(overlay, 'population-networks')
    const lightPos = lightLines.geometry.getAttribute('position')
    const lightTops = expectedCellTops(pop, overlay)
    for (let i = 0; i < lightPos.count; i++) {
      const [lx, ly, lz] = worldToLocal(lightPos.getX(i), lightPos.getY(i), lightPos.getZ(i), anchor, pop)
      const ground = frame.height(lx, lz)
      const cellTop = lightTops.get(pop.data.grid.cellAtLocal(lx, lz, res)) ?? -Infinity
      assert.ok(ly >= Math.max(ground, cellTop) + overlay.options.networkOffset - 1e-2)
    }

    // Flat mode (extrude = 0): corridors drape cleanly at max(ground, cellTop) + networkOffset.
    overlay.set({ extrude: 0, mode: 'density' })
    const flatLines = findMesh(overlay, 'population-networks')
    const flatPos = flatLines.geometry.getAttribute('position')
    const flatTops = expectedCellTops(pop, overlay)
    let huggedCount = 0
    for (let i = 0; i < flatPos.count; i += 2) {
      const [lx0, ly0, lz0] = worldToLocal(flatPos.getX(i), flatPos.getY(i), flatPos.getZ(i), anchor, pop)
      const [lx1, ly1, lz1] = worldToLocal(flatPos.getX(i + 1), flatPos.getY(i + 1), flatPos.getZ(i + 1), anchor, pop)
      const lxc = (lx0 + lx1) * 0.5
      const lzc = (lz0 + lz1) * 0.5
      const ground0 = frame.height(lx0, lz0)
      const ground1 = frame.height(lx1, lz1)
      const groundC = frame.height(lxc, lzc)
      const cellC = pop.data.grid.cellAtLocal(lxc, lzc, res)
      const top0 = flatTops.get(pop.data.grid.cellAtLocal(lx0, lz0, res)) ?? -Infinity
      const top1 = flatTops.get(pop.data.grid.cellAtLocal(lx1, lz1, res)) ?? -Infinity
      const topC = flatTops.get(cellC) ?? -Infinity
      const minClearance0 = Math.max(ground0, top0) + overlay.options.networkOffset
      const minClearance1 = Math.max(ground1, top1) + overlay.options.networkOffset
      let diskMax = Math.max(ground0, ground1, groundC, top0, top1, topC)
      for (const nCell of pop.data.grid.disk(cellC, 1)) {
        const nt = flatTops.get(nCell)
        if (nt !== undefined && nt > diskMax) diskMax = nt
      }
      assert.ok(ly0 >= minClearance0 - 1e-2, 'flat left wing clears terrain/tile')
      assert.ok(ly1 >= minClearance1 - 1e-2, 'flat right wing clears terrain/tile')
      assert.ok(
        ly0 <= diskMax + overlay.options.networkOffset + 1.0,
        'flat ribbon stays bounded by terrain/tile surface without floating'
      )
      if (ly0 <= Math.max(ground0, ground1, groundC, top0, top1, topC) + overlay.options.networkOffset + 1.0)
        huggedCount++
    }
    assert.ok(huggedCount > flatPos.count * 0.4, 'majority of flat stations hug terrain/tile directly')

    overlay.dispose()
    pop.dispose()
  }
})

test('auto resolution LOD rebuilds cells and conforming elevated ribbons cleanly, and handles lifecycle options', () => {
  const world = new World({ seed: 1 })
  const pop = new Population(world, small)
  const camera = new PerspectiveCamera(50, 1.5, 1, 100_000)
  camera.position.set(0, 65_000, 35_000)
  const overlay = new PopulationOverlay({ population: pop, camera, extrude: 400 })

  assert.ok(overlay.resolution < pop.data.resolution, 'distant camera steps to coarser H3 resolution')
  const lineMesh = findMesh(overlay, 'population-networks')
  const pos = lineMesh.geometry.getAttribute('position')
  const anchor = world.frame.toWorld(pop.data.options.center[0], 0, pop.data.options.center[1])
  const tops = expectedCellTops(pop, overlay)
  for (let i = 0; i < pos.count; i++) {
    const [lx, ly, lz] = worldToLocal(pos.getX(i), pos.getY(i), pos.getZ(i), anchor, pop)
    const ground = world.frame.height(lx, lz)
    const cellTop = tops.get(pop.data.grid.cellAtLocal(lx, lz, overlay.resolution)) ?? -Infinity
    assert.ok(ly >= Math.max(ground, cellTop) + overlay.options.networkOffset - 1e-2)
  }

  // Disabling networks removes ribbon meshes cleanly.
  overlay.set({ networks: false })
  let hasNetworks = false
  overlay.object.traverse((obj) => {
    if (obj instanceof Mesh && obj.name === 'population-networks') hasNetworks = true
  })
  assert.equal(hasNetworks, false)

  // Live population updates rebuild without errors, including empty populations.
  pop.set({ totalPopulation: 0 })
  assert.equal(findMesh(overlay, 'population-cells').geometry.getAttribute('position').count, 0)

  overlay.dispose()
  pop.dispose()
})
