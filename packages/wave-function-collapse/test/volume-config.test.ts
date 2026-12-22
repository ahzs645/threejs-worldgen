import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { Euler, Matrix4, Quaternion, Vector3 } from 'three/webgpu'
import {
  CANONICAL_BYTES,
  CONFIG_TABLE,
  ConfigurationLayer,
  ROTATION_ONLY_CANONICAL_BYTES,
  VolumeGrid,
  bitIndexToCorner,
  composeTransform,
  cornerBitIndex,
  formatConfigAssetName,
  formatConfigBits,
  getCosmeticTransformsForByte,
  invertTransform,
  parseConfigAssetName,
  parseConfigBits,
  transformByte,
  transformByteById,
  transformToEulerAndScale,
  type TransformId
} from '../src/core.ts'

describe('ConfigTable: 256 -> 55 canonical classes, round trip & symmetries', () => {
  it('precomputes exactly 55 canonical classes (and 70 under rotations only)', () => {
    assert.equal(CONFIG_TABLE.length, 256)
    assert.equal(CANONICAL_BYTES.length, 55)
    assert.equal(ROTATION_ONLY_CANONICAL_BYTES.length, 70)

    const uniqueCanonicals = new Set(CONFIG_TABLE.map((e) => e.canonical))
    assert.equal(uniqueCanonicals.size, 55)
    for (const c of CANONICAL_BYTES) {
      assert.equal(CONFIG_TABLE[c].canonical, c)
      assert.equal(CONFIG_TABLE[c].k, 0)
      assert.equal(CONFIG_TABLE[c].mirror, false)
    }
  })

  it('satisfies transform(canonical, k, mirror) === byte for all 256 bytes', () => {
    for (let byte = 0; byte < 256; byte++) {
      const entry = CONFIG_TABLE[byte]
      assert.equal(entry.byte, byte)
      assert.equal(
        transformByte(entry.canonical, entry.k, entry.mirror),
        byte,
        `Round-trip failed for byte ${byte} (${formatConfigBits(byte)})`
      )
      assert.equal(transformByteById(entry.canonical, entry.transformId), byte)
      // Verify canonical is truly the minimum across all 8 group elements.
      let minVal = 256
      for (let t = 0; t < 8; t++) {
        const v = transformByteById(byte, t as TransformId)
        if (v < minVal) minVal = v
      }
      assert.equal(entry.canonical, minVal)
    }
  })

  it('computes exact symmetry masks for 00001111 (all 8) and 00110011 (2: I and M)', () => {
    const roofByte = parseConfigBits('00001111')
    assert.equal(roofByte, 0x0f)
    assert.equal(CONFIG_TABLE[roofByte].canonical, roofByte)
    assert.equal(CONFIG_TABLE[roofByte].symmetryMask, 0xff)
    assert.equal(CONFIG_TABLE[roofByte].canonicalSymmetryMask, 0xff)

    const wallByte = parseConfigBits('00110011')
    assert.equal(wallByte, 0x33)
    assert.equal(CONFIG_TABLE[wallByte].canonical, wallByte)
    // Identity (bit 0) and X-mirror M (bit 4) preserve z=0 full / z=1 empty.
    assert.equal(CONFIG_TABLE[wallByte].symmetryMask, (1 << 0) | (1 << 4))
    assert.equal(CONFIG_TABLE[wallByte].canonicalSymmetryMask, (1 << 0) | (1 << 4))

    // Every cosmetic transform for every byte preserves the byte's corner occupancy.
    for (let byte = 0; byte < 256; byte++) {
      const entry = CONFIG_TABLE[byte]
      const cosmetics = getCosmeticTransformsForByte(byte)
      assert.ok(cosmetics.length >= 1)
      for (const h of cosmetics) {
        assert.equal(transformByteById(entry.canonical, h), byte)
      }
    }
  })

  it('satisfies D4 group composition & inversion and matches three.js Matrix4.compose for all 256 bytes', () => {
    // Verify group axioms over all 8×8 pairs on an asymmetric test byte.
    const asym = parseConfigBits('01001011')
    for (let a = 0; a < 8; a++) {
      const inv = invertTransform(a as TransformId)
      assert.equal(composeTransform(a as TransformId, inv), 0)
      assert.equal(composeTransform(inv, a as TransformId), 0)
      for (let b = 0; b < 8; b++) {
        const ab = composeTransform(a as TransformId, b as TransformId)
        assert.equal(
          transformByteById(asym, ab),
          transformByteById(transformByteById(asym, b as TransformId), a as TransformId)
        )
      }
    }

    // Verify three.js Matrix4.compose(0, Euler(rotation), scale) maps canonical corner positions
    // to the exact occupied corners of every byte 0..255.
    const pos = new Vector3()
    const quat = new Quaternion()
    const euler = new Euler(0, 0, 0, 'XYZ')
    const scale = new Vector3()
    const mat = new Matrix4()
    const pt = new Vector3()

    for (let byte = 0; byte < 256; byte++) {
      const entry = CONFIG_TABLE[byte]
      const { rotation, scale: sc } = transformToEulerAndScale(entry.k, entry.mirror)
      euler.set(rotation[0], rotation[1], rotation[2], 'XYZ')
      quat.setFromEuler(euler)
      scale.set(sc[0], sc[1], sc[2])
      mat.compose(pos, quat, scale)

      let reconstructed = 0
      for (let b = 0; b < 8; b++) {
        if (((entry.canonical >>> b) & 1) === 0) continue
        const [cx, cy, cz] = bitIndexToCorner(b)
        pt.set(cx - 0.5, cy, cz - 0.5).applyMatrix4(mat)
        const tx = Math.round(pt.x + 0.5) as 0 | 1
        const ty = Math.round(pt.y) as 0 | 1
        const tz = Math.round(pt.z + 0.5) as 0 | 1
        reconstructed |= 1 << cornerBitIndex(tx, ty, tz)
      }
      assert.equal(reconstructed, byte, `Matrix4 mismatch for byte ${byte} (k=${entry.k}, mirror=${entry.mirror})`)
    }
  })

  it('parses and formats cfg_<bits8>__<category>_<index> names', () => {
    const name = formatConfigAssetName(0x33, 'wall_window', 0)
    assert.equal(name, 'cfg_00110011__wall_window_0')
    const parsed = parseConfigAssetName(name)
    assert.deepEqual(parsed, { bits: '00110011', byte: 0x33, category: 'wall_window', index: 0 })
    assert.equal(parseConfigAssetName('not_a_config'), null)
  })
})

describe('VolumeGrid & ConfigurationLayer: occupancy, importers & incremental <=8-spot updates', () => {
  it('supports get/set, fillBox, carve, fromField, fromFootprint, and dirty-region tracking', () => {
    const grid = new VolumeGrid([8, 6, 8])
    assert.equal(grid.hasDirty, false)

    const filled = grid.fillBox([1, 0, 1], [5, 3, 5])
    assert.equal(filled, 5 * 4 * 5)
    assert.equal(grid.hasDirty, true)
    assert.deepEqual(grid.dirtyBounds, { min: [1, 0, 1], max: [5, 3, 5] })

    const carved = grid.carve([2, 1, 2], [4, 3, 4])
    assert.equal(carved, 3 * 3 * 3)
    assert.equal(grid.isOccupied(3, 2, 3), false)
    assert.equal(grid.isOccupied(1, 0, 1), true)

    const dirty = grid.consumeDirty()
    assert.ok(dirty !== null)
    assert.equal(grid.hasDirty, false)

    // fromField
    const field = new Float32Array(4 * 3 * 4)
    for (let y = 0; y < 3; y++) {
      for (let z = 0; z < 4; z++) {
        for (let x = 0; x < 4; x++) {
          field[x + 4 * (z + 4 * y)] = y < 2 && x >= 1 && x <= 2 ? 0.8 : 0.2
        }
      }
    }
    const fromF = VolumeGrid.fromField(field, [4, 3, 4], 0.5)
    assert.equal(fromF.isOccupied(1, 0, 0), true)
    assert.equal(fromF.isOccupied(0, 0, 0), false)
    assert.equal(fromF.isOccupied(1, 2, 0), false)

    // fromFootprint
    const poly: readonly (readonly [number, number])[] = [
      [1.5, 1.5],
      [6.5, 1.5],
      [6.5, 6.5],
      [1.5, 6.5]
    ]
    const fromPoly = VolumeGrid.fromFootprint(poly, (x) => (x < 4 ? 3 : 5), [8, 6, 8])
    assert.equal(fromPoly.isOccupied(2, 2, 2), true)
    assert.equal(fromPoly.isOccupied(2, 3, 2), false)
    assert.equal(fromPoly.isOccupied(5, 4, 5), true)
    assert.equal(fromPoly.isOccupied(0, 0, 0), false)
  })

  it('recomputes <= 8 spots on a 1-point edit and matches a full recomputation identically', () => {
    const grid = new VolumeGrid([10, 6, 10])
    grid.fillBox([2, 0, 2], [6, 3, 6])
    const layer = new ConfigurationLayer(grid)

    // Spot (3, 3, 3) has bottom 4 corners full (y=3) and top 4 corners empty (y=4) -> 00001111.
    assert.equal(layer.getByte(3, 3, 3), parseConfigBits('00001111'))
    // Spot (3, 1, 6) has z=0 corners (pz=6) full and z=1 corners (pz=7) empty -> 00110011.
    assert.equal(layer.getByte(3, 1, 6), parseConfigBits('00110011'))

    // Interior 1-point edit: touches exactly 8 spots.
    grid.set(4, 4, 4, 1)
    const interiorUpdate = layer.syncFromGrid()
    assert.equal(interiorUpdate.recomputedCount, 8)
    assert.equal(interiorUpdate.changedSpots.length, 8)

    // Corner 1-point edit at (0, 0, 0): touches exactly 1 spot.
    grid.set(0, 0, 0, 1)
    const cornerUpdate = layer.syncFromGrid()
    assert.equal(cornerUpdate.recomputedCount, 1)
    assert.equal(cornerUpdate.changedSpots.length, 1)

    // Edge 1-point edit at (0, 2, 0): touches exactly 2 spots.
    grid.set(0, 2, 0, 1)
    const edgeUpdate = layer.syncFromGrid()
    assert.equal(edgeUpdate.recomputedCount, 2)

    // Compare incrementally maintained spots against a fresh full recomputation.
    const fresh = new ConfigurationLayer(grid)
    assert.deepEqual(layer.spots, fresh.spots)
  })
})
