import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BatchedMesh, Matrix4, Quaternion, SkinnedMesh, Vector3 } from 'three/webgpu'
import {
  BONE_INDEX,
  DEFAULT_APPEARANCE,
  DEFAULT_RAGDOLL,
  HAIR_STYLES,
  HUMANOID_BODIES,
  HUMANOID_REST_INVERSES,
  OUTFIT_PRESETS,
  Ragdoll,
  RagdollSim,
  SURFACE_ZONE,
  buildHumanoidGeometry,
  createHumanoid,
  poseFromAngles,
  resolveAppearance,
  validateSkinWeights
} from '../src/index.ts'

/** CPU linear-blend skins every vertex of `geometry` using the live body transforms of `sim`. */
function skinPositions(geometry: ReturnType<typeof buildHumanoidGeometry>, sim: RagdollSim): Float32Array {
  const pos = geometry.getAttribute('position')
  const si = geometry.getAttribute('skinIndex')
  const sw = geometry.getAttribute('skinWeight')
  const s = new Vector3(1, 1, 1)
  const boneMats = sim.bodies.map((b, i) =>
    new Matrix4().compose(b.position, b.quaternion, s).multiply(HUMANOID_REST_INVERSES[i])
  )
  const out = new Float32Array(pos.count * 3)
  const v = new Vector3()
  const acc = new Vector3()
  const tmp = new Vector3()
  for (let i = 0; i < pos.count; i++) {
    v.set(pos.getX(i), pos.getY(i), pos.getZ(i))
    acc.set(0, 0, 0)
    const ids = [si.getX(i), si.getY(i), si.getZ(i), si.getW(i)]
    const ws = [sw.getX(i), sw.getY(i), sw.getZ(i), sw.getW(i)]
    for (let k = 0; k < 4; k++) {
      if (ws[k] <= 1e-6) continue
      tmp.copy(v).applyMatrix4(boneMats[ids[k]])
      acc.addScaledVector(tmp, ws[k])
    }
    out[i * 3] = acc.x
    out[i * 3 + 1] = acc.y
    out[i * 3 + 2] = acc.z
  }
  return out
}

test('every outfit preset and hair style builds finite geometry with valid adjacent skin weights summing to 1', () => {
  for (const outfit of OUTFIT_PRESETS) {
    for (const hair of HAIR_STYLES) {
      for (const seed of [1, 2, 7, 19]) {
        const g = buildHumanoidGeometry({ outfit, hair, seed })
        const check = validateSkinWeights(g)
        assert.equal(check.valid, true, `${outfit}/${hair}/seed=${seed}: ${check.firstError}`)
        assert.ok(check.vertexCount > 500, `${outfit} has enough vertices (${check.vertexCount})`)
        const index = g.getIndex()
        assert.ok(index && index.count >= 1500 && index.count % 3 === 0, `${outfit} has valid triangle index`)

        // All numeric attributes must be finite and normals unit length.
        for (const name of ['position', 'normal', 'uv', 'color', 'skinIndexF', 'skinWeight', 'surface']) {
          const attr = g.getAttribute(name)
          assert.ok(attr, `${outfit} has ${name}`)
          for (let i = 0; i < attr.array.length; i++) {
            assert.ok(Number.isFinite(attr.array[i]), `${outfit} ${name}[${i}] is finite`)
          }
        }
        const nrm = g.getAttribute('normal')
        for (let i = 0; i < nrm.count; i++) {
          const len = Math.hypot(nrm.getX(i), nrm.getY(i), nrm.getZ(i))
          assert.ok(Math.abs(len - 1) < 1e-3, `${outfit} normal ${i} length ${len}`)
        }
        // Triangle indices in bounds.
        for (let i = 0; i < index.count; i++) {
          const vi = index.getX(i)
          assert.ok(vi >= 0 && vi < check.vertexCount, `${outfit} index ${vi} out of bounds`)
        }
        g.dispose()
      }
    }
  }
})

test('determinism: identical seeds give bit-identical geometry and traits; different seeds vary colours and traits', () => {
  for (const outfit of [...OUTFIT_PRESETS, 'random'] as const) {
    const a = buildHumanoidGeometry({ outfit, seed: 42, hair: 'random' })
    const b = buildHumanoidGeometry({ outfit, seed: 42, hair: 'random' })
    assert.deepEqual(a.getAttribute('position').array, b.getAttribute('position').array)
    assert.deepEqual(a.getAttribute('color').array, b.getAttribute('color').array)
    assert.deepEqual(a.getAttribute('skinIndex').array, b.getAttribute('skinIndex').array)
    assert.deepEqual(a.getAttribute('skinWeight').array, b.getAttribute('skinWeight').array)
    a.dispose()
    b.dispose()
  }

  // Across 24 seeds of one preset, skin tones, hair tones, primary colours and trims all vary.
  const skins = new Set<string>()
  const hairs = new Set<string>()
  const primaries = new Set<string>()
  const outfits = new Set<string>()
  const skirts = new Set<boolean>()
  const beards = new Set<boolean>()
  for (let seed = 1; seed <= 24; seed++) {
    const r = resolveAppearance({ outfit: 'villager', seed, hair: 'random' })
    skins.add(r.skin.map((v) => v.toFixed(3)).join(','))
    hairs.add(r.hairColor.map((v) => v.toFixed(3)).join(','))
    primaries.add(r.primary.map((v) => v.toFixed(3)).join(','))
    skirts.add(r.skirt)
    beards.add(r.beard)
    outfits.add(resolveAppearance({ outfit: 'random', seed, hair: 'random' }).outfit)
  }
  assert.ok(skins.size >= 12, `skin tone variety (${skins.size})`)
  assert.ok(hairs.size >= 8, `hair colour variety (${hairs.size})`)
  assert.ok(primaries.size >= 8, `outfit colour variety (${primaries.size})`)
  assert.deepEqual(outfits, new Set(['villager', 'ranger', 'knight', 'mage']), 'courier uniforms are opt-in')
  assert.equal(skirts.size, 2, 'villager seeds include both trousers and skirt')
  assert.equal(beards.size, 2, 'seeds include both bearded and clean-shaven')
})

test('proportions and height scaling: feet rest at y = 0 and crown scales linearly with height', () => {
  const base = buildHumanoidGeometry({ outfit: 'villager', hair: 'bald', seed: 1 }, { height: 1.75 })
  const tall = buildHumanoidGeometry({ outfit: 'villager', hair: 'bald', seed: 1 }, { height: 2.1 })
  const pos = base.getAttribute('position')
  let minY = Infinity
  let maxY = -Infinity
  for (let i = 0; i < pos.count; i++) {
    minY = Math.min(minY, pos.getY(i))
    maxY = Math.max(maxY, pos.getY(i))
  }
  assert.ok(Math.abs(minY) < 0.005, `sole rests at y = ${minY}`)
  assert.ok(maxY > 1.73 && maxY < 1.78, `bald crown height = ${maxY}`)

  const tallPos = tall.getAttribute('position')
  const ratio = 2.1 / 1.75
  for (let i = 0; i < pos.count; i++) {
    assert.ok(Math.abs(tallPos.getY(i) - pos.getY(i) * ratio) < 1e-5)
  }
  base.dispose()
  tall.dispose()
})

test('joint continuity and lower cloth clearance through walk, sit, tuck and starfish poses', () => {
  const desc = createHumanoid({ height: 1.75 })
  const poses: Record<string, Partial<Record<string, [number, number, number]>>> = {
    neutral: {},
    walk: {
      leftHip: [-35, 0, 0],
      rightHip: [20, 0, 0],
      leftKnee: [25, 0, 0],
      rightKnee: [35, 0, 0],
      leftShoulder: [25, 0, 0],
      rightShoulder: [-30, 0, 0],
      leftElbow: [-30, 0, 0],
      rightElbow: [-45, 0, 0]
    },
    sit: {
      leftHip: [-90, 0, 0],
      rightHip: [-90, 0, 0],
      leftKnee: [90, 0, 0],
      rightKnee: [90, 0, 0],
      leftShoulder: [-35, 0, 0],
      rightShoulder: [-35, 0, 0],
      leftElbow: [-70, 0, 0],
      rightElbow: [-70, 0, 0]
    },
    tuck: {
      lumbar: [30, 0, 0],
      thoracic: [25, 0, 0],
      leftHip: [-95, 0, 0],
      rightHip: [-95, 0, 0],
      leftKnee: [120, 0, 0],
      rightKnee: [120, 0, 0],
      leftShoulder: [-70, 20, 0],
      rightShoulder: [-70, 20, 0],
      leftElbow: [-130, 0, 0],
      rightElbow: [-130, 0, 0]
    },
    starfish: {
      leftShoulder: [0, 90, 0],
      rightShoulder: [0, 90, 0],
      leftHip: [0, 45, 0],
      rightHip: [0, 45, 0]
    }
  }

  // Test mage robe and villager skirt specifically for lower-cloth leg clearance and no detached edges.
  const testCases = [
    { label: 'mage', appearance: { outfit: 'mage' as const, seed: 1, hair: 'cropped' as const } },
    { label: 'villager-skirt', appearance: { ...resolveAppearance({ outfit: 'villager', seed: 1 }), skirt: true } },
    { label: 'ranger', appearance: { outfit: 'ranger' as const, seed: 2, hair: 'cropped' as const } },
    { label: 'knight', appearance: { outfit: 'knight' as const, seed: 3, hair: 'cropped' as const } }
  ]

  for (const tc of testCases) {
    const g = buildHumanoidGeometry(tc.appearance)
    const restPos = g.getAttribute('position')
    const idx = g.getIndex()!
    const surf = g.getAttribute('surface')
    const si = g.getAttribute('skinIndex')
    const sw = g.getAttribute('skinWeight')

    for (const [poseName, angles] of Object.entries(poses)) {
      const sim = new RagdollSim(desc)
      const q = new Quaternion()
      sim.place(new Vector3(0, 0.95, 0), q, poseFromAngles(desc, angles))
      const skinned = skinPositions(g, sim)

      // 1. Check no triangle tears wildly (all skinned edge lengths stay bounded vs rest).
      let maxStretch = 0
      for (let t = 0; t < idx.count; t += 3) {
        const tri = [idx.getX(t), idx.getX(t + 1), idx.getX(t + 2)]
        for (let e = 0; e < 3; e++) {
          const a = tri[e],
            b = tri[(e + 1) % 3]
          const rLen = Math.hypot(
            restPos.getX(a) - restPos.getX(b),
            restPos.getY(a) - restPos.getY(b),
            restPos.getZ(a) - restPos.getZ(b)
          )
          const sLen = Math.hypot(
            skinned[a * 3] - skinned[b * 3],
            skinned[a * 3 + 1] - skinned[b * 3 + 1],
            skinned[a * 3 + 2] - skinned[b * 3 + 2]
          )
          if (rLen > 0.01) maxStretch = Math.max(maxStretch, sLen / rLen)
        }
      }
      assert.ok(maxStretch < 6.0, `${tc.label} in ${poseName}: max edge stretch ${maxStretch.toFixed(2)}`)

      // 2. For lower cloth vertices on the mage robe / villager skirt weighted to a leg bone,
      // verify every cloth vertex stays radially outside the skinned body skin in the same angular sector!
      if (tc.label === 'mage' || tc.label === 'villager-skirt') {
        const legBones = [
          BONE_INDEX.leftUpperLeg,
          BONE_INDEX.leftLowerLeg,
          BONE_INDEX.rightUpperLeg,
          BONE_INDEX.rightLowerLeg
        ]
        const bodyAxes = legBones.map((bi) => new Vector3(0, 1, 0).applyQuaternion(sim.bodies[bi].quaternion))
        const bodyRight = legBones.map((bi) => new Vector3(1, 0, 0).applyQuaternion(sim.bodies[bi].quaternion))
        const bodyFwd = legBones.map((bi) => new Vector3(0, 0, 1).applyQuaternion(sim.bodies[bi].quaternion))
        const sectorAndRad = (i: number, bIdx: number, lb: number) => {
          const body = sim.bodies[bIdx]
          const px = skinned[i * 3] - body.position.x
          const py = skinned[i * 3 + 1] - body.position.y
          const pz = skinned[i * 3 + 2] - body.position.z
          const axis = bodyAxes[lb]
          const along = px * axis.x + py * axis.y + pz * axis.z
          const rx = px - along * axis.x
          const ry = py - along * axis.y
          const rz = pz - along * axis.z
          const rad = Math.hypot(rx, ry, rz)
          const u = rx * bodyRight[lb].x + ry * bodyRight[lb].y + rz * bodyRight[lb].z
          const v = rx * bodyFwd[lb].x + ry * bodyFwd[lb].y + rz * bodyFwd[lb].z
          const sector = Math.floor(((Math.atan2(u, v) + Math.PI) / (2 * Math.PI)) * 8) & 7
          return { sector, rad }
        }
        // Measure max skinned body-skin radius per (bone, 4 cm Y slice, octant).
        const skinRad = new Map<string, number>()
        for (let i = 0; i < restPos.count; i++) {
          if (surf.getZ(i) !== SURFACE_ZONE.skin) continue
          const b0 = si.getX(i)
          const lb = legBones.indexOf(b0)
          if (lb < 0 || sw.getX(i) < 0.5) continue
          const { sector, rad } = sectorAndRad(i, b0, lb)
          const key = `${b0}:${Math.round(restPos.getY(i) * 25)}:${sector}`
          skinRad.set(key, Math.max(skinRad.get(key) ?? 0, rad))
        }
        for (let i = 0; i < restPos.count; i++) {
          const zone = surf.getZ(i)
          if (zone !== SURFACE_ZONE.primary && zone !== SURFACE_ZONE.secondary) continue
          const ry = restPos.getY(i)
          if (ry > 0.68 || ry < 0.2) continue
          const b0 = si.getX(i)
          const lb = legBones.indexOf(b0)
          if (lb < 0 || sw.getX(i) < 0.5) continue
          const { sector, rad } = sectorAndRad(i, b0, lb)
          const key = `${b0}:${Math.round(ry * 25)}:${sector}`
          const maxSkin = skinRad.get(key)
          if (!maxSkin) continue
          assert.ok(
            rad >= maxSkin - 0.004,
            `${tc.label} in ${poseName}: cloth vertex ${i} (rest y=${ry.toFixed(2)}, sec ${sector}) radial ${rad.toFixed(3)} < skinned leg ${maxSkin.toFixed(3)}`
          )
        }
      }
    }
    g.dispose()
  }
})

test('Ragdoll renders as 1 SkinnedMesh by default, switches cleanly to capsules debug mode without resetting physics', () => {
  const ragdoll = new Ragdoll(
    { appearance: { ...DEFAULT_APPEARANCE, outfit: 'knight', seed: 5 } },
    { terrain: () => 0 }
  )
  assert.equal(ragdoll.object.children.length, 1, 'single draw call SkinnedMesh')
  assert.ok(ragdoll.object.children[0] instanceof SkinnedMesh)
  const skinned = ragdoll.object.children[0] as SkinnedMesh
  assert.equal(skinned.skeleton.bones.length, HUMANOID_BODIES.length)

  // Switching to capsules keeps the same physics sim & pose.
  const simBefore = ragdoll.sim
  ragdoll.place(new Vector3(2, 1.5, -1), new Quaternion())
  ragdoll.set({ appearance: { outfit: 'capsules', seed: 5, hair: 'random' }, debugLimits: true })
  assert.equal(ragdoll.sim, simBefore, 'appearance switch does not reset physics')
  assert.equal(ragdoll.object.children.length, 1)
  assert.ok(ragdoll.object.children[0] instanceof BatchedMesh)
  assert.ok(ragdoll.sim.bodies[0].position.distanceTo(new Vector3(2, 1.5, -1)) < 1e-6)

  // Switching back to a fantasy outfit restores SkinnedMesh.
  ragdoll.set({ appearance: { outfit: 'mage', seed: 11, hair: 'long' } })
  assert.equal(ragdoll.sim, simBefore)
  assert.ok(ragdoll.object.children[0] instanceof SkinnedMesh)

  ragdoll.reset()
  assert.deepEqual(ragdoll.options, DEFAULT_RAGDOLL)
  ragdoll.dispose()
})
