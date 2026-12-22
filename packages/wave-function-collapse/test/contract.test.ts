import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  EMPTY_SOCKET,
  FACES,
  arePrototypesCompatible,
  compileTileset,
  createSyntheticBuildingTileset,
  horizontalSocketsMatch,
  parseVerticalSocket,
  rotateDestinationFace,
  rotateSockets,
  rotateSourceFace,
  rotateVerticalSocket,
  socketsMatch,
  tilesetToCatalog,
  validateTileset,
  verticalSocketsMatch,
  type TileSockets,
  type TilesetManifest
} from '../src/core.ts'

describe('Tileset contract: socket matching', () => {
  it('matches horizontal empty, symmetric (*s), and asymmetric (N <-> Nf) sockets', () => {
    assert.equal(horizontalSocketsMatch('-1', '-1'), true)
    assert.equal(horizontalSocketsMatch('-1', 'wall0s'), false)
    assert.equal(horizontalSocketsMatch('-1', '-1f'), false)

    assert.equal(horizontalSocketsMatch('wall0s', 'wall0s'), true)
    assert.equal(horizontalSocketsMatch('interior_s', 'interior_s'), true)
    assert.equal(horizontalSocketsMatch('wall0s', 'wall0sf'), false)
    assert.equal(horizontalSocketsMatch('wall0s', 'wall1s'), false)

    assert.equal(horizontalSocketsMatch('wall1', 'wall1f'), true)
    assert.equal(horizontalSocketsMatch('wall1f', 'wall1'), true)
    assert.equal(horizontalSocketsMatch('wall1', 'wall1'), false)
    assert.equal(horizontalSocketsMatch('wall1f', 'wall1f'), false)
    // Base name ending in 'f' still mirrors unambiguously via 'Nf'.
    assert.equal(horizontalSocketsMatch('roof', 'rooff'), true)
    assert.equal(horizontalSocketsMatch('rooff', 'roof'), true)
    assert.equal(horizontalSocketsMatch('roof', 'roof'), false)
  })

  it('matches vertical empty, invariant (v<name>_i), and oriented (v<name>_<0..3>) sockets', () => {
    assert.deepEqual(parseVerticalSocket('-1'), { kind: 'empty' })
    assert.deepEqual(parseVerticalSocket('vfloor_i'), { kind: 'invariant', name: 'floor' })
    assert.deepEqual(parseVerticalSocket('vroof_2'), { kind: 'oriented', name: 'roof', rotation: 2 })
    assert.equal(parseVerticalSocket('bad_socket'), null)
    assert.equal(parseVerticalSocket('vroof_4'), null)

    assert.equal(verticalSocketsMatch('-1', '-1'), true)
    assert.equal(verticalSocketsMatch('-1', 'vfloor_i'), false)
    assert.equal(verticalSocketsMatch('vfloor_i', 'vfloor_i'), true)
    assert.equal(verticalSocketsMatch('vfloor_i', 'vfloor_0'), false)
    assert.equal(verticalSocketsMatch('vfloor_2', 'vfloor_2'), true)
    assert.equal(verticalSocketsMatch('vfloor_2', 'vfloor_3'), false)
    assert.equal(verticalSocketsMatch('vfloor_i', 'vroof_i'), false)

    assert.equal(socketsMatch('px', 'facadeA', 'facadeAf'), true)
    assert.equal(socketsMatch('py', 'vwall_1', 'vwall_1'), true)
    assert.equal(socketsMatch('ny', 'vwall_1', 'vwall_2'), false)
  })
})

describe('Tileset contract: quarter-turn Y rotations', () => {
  it('cycles horizontal faces px -> nz -> nx -> pz -> px per CCW quarter-turn about +Y', () => {
    assert.equal(rotateDestinationFace('px', 1), 'nz')
    assert.equal(rotateDestinationFace('nz', 1), 'nx')
    assert.equal(rotateDestinationFace('nx', 1), 'pz')
    assert.equal(rotateDestinationFace('pz', 1), 'px')
    assert.equal(rotateDestinationFace('py', 1), 'py')
    assert.equal(rotateDestinationFace('ny', 3), 'ny')

    for (const face of FACES) {
      for (const r of [0, 1, 2, 3] as const) {
        assert.equal(rotateSourceFace(rotateDestinationFace(face, r), r), face)
      }
    }
  })

  it('rotates horizontal sockets and advances oriented vertical sockets mod 4', () => {
    const base: TileSockets = {
      px: 'E',
      nx: 'W',
      pz: 'S',
      nz: 'N',
      py: 'vcap_1',
      ny: 'vbase_i'
    }

    // r = 1: px->nz, nz->nx, nx->pz, pz->px; py vcap_1 -> vcap_2; ny invariant stays vbase_i.
    const r1 = rotateSockets(base, 1)
    assert.deepEqual(r1, {
      px: 'S',
      nz: 'E',
      nx: 'N',
      pz: 'W',
      py: 'vcap_2',
      ny: 'vbase_i'
    })

    const r3 = rotateSockets(base, 3)
    assert.equal(r3.py, 'vcap_0')
    assert.equal(r3.ny, 'vbase_i')
    assert.equal(rotateVerticalSocket('-1', 2), '-1')
    assert.equal(rotateVerticalSocket('vwall_3', 2), 'vwall_1')
  })
})

describe('Tileset validation & compilation', () => {
  it('validates the built-in synthetic building tileset cleanly', () => {
    const manifest = createSyntheticBuildingTileset()
    const report = validateTileset(manifest)
    assert.equal(report.valid, true, report.errors.map((e) => e.message).join('; '))
    assert.equal(report.errors.length, 0)

    const compiled = compileTileset(manifest)
    assert.equal(compiled.prototypes.length, 59)
    assert.equal(compiled.wordCount, 2)

    // Check wall facing +Z (r=0) stitches to another wall facing +Z (r=0) on px, NOT to flipped wall (r=2).
    const w0 = compiled.protoIndex('upper_wall_window', 0)
    const w2 = compiled.protoIndex('upper_wall_window', 2)
    assert.ok(w0 >= 0 && w2 >= 0)
    assert.equal(arePrototypesCompatible(compiled, 'px', w0, w0), true)
    assert.equal(arePrototypesCompatible(compiled, 'px', w0, w2), false)

    // Check ground wall r=1 supports upper wall r=1 on py, NOT upper wall r=0.
    const g1 = compiled.protoIndex('ground_wall_plain', 1)
    const u1 = compiled.protoIndex('upper_wall_window', 1)
    const u0 = compiled.protoIndex('upper_wall_window', 0)
    assert.equal(arePrototypesCompatible(compiled, 'py', g1, u1), true)
    assert.equal(arePrototypesCompatible(compiled, 'py', g1, u0), false)

    // Catalog adapter preserves all tiles with kind = 'tile'.
    const catalog = tilesetToCatalog(manifest)
    assert.equal(catalog.assets.length, manifest.tiles.length)
    assert.ok(catalog.assets.every((a) => a.kind === 'tile'))
  })

  it('catches contract violations: missing air tile, bad vertical socket, dead socket', () => {
    const bad: TilesetManifest = {
      name: 'broken',
      version: 1,
      cellSize: [3, 3.2, 3],
      tiles: [
        {
          id: 'bad_vert',
          mesh: 'tiles/bad_vert.glb',
          weight: 1,
          rotations: [0],
          sockets: {
            px: EMPTY_SOCKET,
            nx: EMPTY_SOCKET,
            pz: EMPTY_SOCKET,
            nz: EMPTY_SOCKET,
            py: 'not_valid_vertical',
            ny: EMPTY_SOCKET
          },
          tags: ['wall']
        },
        {
          id: 'orphan',
          mesh: 'tiles/orphan.glb',
          weight: 1,
          rotations: [0],
          sockets: {
            px: 'only_one_side',
            nx: EMPTY_SOCKET,
            pz: EMPTY_SOCKET,
            nz: EMPTY_SOCKET,
            py: EMPTY_SOCKET,
            ny: EMPTY_SOCKET
          },
          tags: ['wall']
        }
      ]
    }
    const report = validateTileset(bad)
    assert.equal(report.valid, false)
    assert.ok(report.errors.some((e) => e.message.includes('air')))
    assert.ok(report.errors.some((e) => e.message.includes('vertical socket')))
    assert.ok(report.errors.some((e) => e.message.includes('no compatible neighbor')))
  })
})
