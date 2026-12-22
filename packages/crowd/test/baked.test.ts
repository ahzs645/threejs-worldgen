import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  GLSLNodeBuilder,
  PerspectiveCamera,
  Quaternion,
  Scene,
  Vector3,
  WGSLNodeBuilder,
  WebGPURenderer
} from 'three/webgpu'
import { CLIPS, sampleClip, type JointAngles } from 'threejs-character'
import { RagdollSim, createHumanoid, createPose, poseFromAngles } from 'threejs-ragdoll'
import { BakedCrowd, bakeClips } from '../src/baked.ts'
import { Crowd } from '../src/index.ts'

const desc = createHumanoid()
const shapes = desc.bodies.map((b) => ({
  radius: b.radius,
  length: Math.hypot(b.b[0] - b.a[0], b.b[1] - b.a[1], b.b[2] - b.a[2]),
  wear: 0
}))
const p = new Vector3()
const q = new Quaternion()
const bakedOf = (c: Crowd) => (c as unknown as { baked: BakedCrowd }).baked
const angle = (a: Quaternion, b: Quaternion) => 2 * Math.acos(Math.min(1, Math.abs(a.dot(b))))

/** The CPU pose of one clip at `phase`, the way a character poses its ragdoll (hips on the origin's ground). */
function cpuPose(clip: (typeof CLIPS)[keyof typeof CLIPS], phase: number) {
  const sim = new RagdollSim(desc)
  const angles: Record<string, JointAngles> = {}
  const root = { y: 0, pitch: 0 }
  sampleClip(clip, phase, angles, root)
  const hips = (desc.bodies[0].a[1] + desc.bodies[0].b[1]) / 2
  sim.place(
    new Vector3(0, hips + root.y, 0),
    new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), (root.pitch * Math.PI) / 180),
    poseFromAngles(desc, angles, createPose(desc))
  )
  return sim.bodies
}

test('bakeClips: a frame is the CPU pose at its phase, and between frames the far shader stays within a centimetre', () => {
  const bake = bakeClips(CLIPS)
  const far = new BakedCrowd(bake, 1, shapes)
  let worst = 0
  let worstAngle = 0
  for (const [name, clip] of Object.entries(CLIPS)) {
    const F = bake.frames
    for (let f = 0; f < F; f++) {
      for (const half of [0, 0.5]) {
        const phase = (f + half) / (clip.loop ? F : F - 1)
        if (phase > 1) continue
        far.write(0, new Vector3(), 0, new Vector3(), 0, 0, 1, [{ clip: name, phase, weight: 1, rate: 0 }])
        cpuPose(clip, phase).forEach((b, i) => {
          far.body(0, i, 0, p, q)
          const d = p.distanceTo(b.position)
          const a = angle(q, b.quaternion)
          if (half === 0) {
            assert.ok(d < 1e-5 && a < 1e-3, `${name} frame ${f} body ${i}: ${d} m, ${a} rad`)
          } else {
            worst = Math.max(worst, d)
            worstAngle = Math.max(worstAngle, a)
          }
        })
      }
    }
  }
  assert.ok(worst < 0.01, `mid-frame body error ${(worst * 100).toFixed(2)} cm`)
  assert.ok(worstAngle < (3 * Math.PI) / 180, `mid-frame rotation error ${((worstAngle * 180) / Math.PI).toFixed(2)}°`)
  far.dispose()
})

test('Crowd: a far agent draws what posing it on the CPU draws, and the swap keeps the phase both ways', () => {
  const crowd = new Crowd({ count: 40, radius: 18, lodDistance: 8, seed: 3 })
  const baked = bakedOf(crowd)
  let toFar = 0
  let toNear = 0
  let swap = 0 // worst body offset at a near → far swap, metres
  let back = 0 // worst body offset at a far → near swap from where the instance plays on to
  let same = 0 // worst offset between a far instance and its CPU pose at the same moment
  const bodiesOf = (c: Crowd) =>
    new Map(c.agents.map((a) => [a.index, a.character.ragdoll.sim.bodies.map((b) => b.position.clone())]))
  let nearPose = bodiesOf(crowd)
  const t0 = baked.mesh.geometry.getAttribute('aTime')
  for (let f = 0; f < 300; f++) {
    crowd.focus.set(Math.sin(f / 50) * 12, 0, Math.cos(f / 70) * 6) // agents cross lodDistance both ways
    const before = crowd.time
    const wasFar = crowd.agents.map((a) => a.far)
    // Where the far instances play on to next frame, to compare with the CPU pose of the ones that go near.
    const farPose = new Map<number, Vector3[]>()
    for (const a of crowd.agents)
      if (a.far)
        farPose.set(
          a.index,
          a.character.ragdoll.sim.bodies.map((_, i) => {
            baked.body(a.index, i, before + 1 / 60, p, q)
            return p.clone()
          })
        )
    crowd.update(1 / 60)
    for (const a of crowd.agents) {
      const bodies = a.character.ragdoll.sim.bodies
      if (a.far && !wasFar[a.index]) {
        // Near → far: its CPU bodies still hold last frame's pose; the instance at last frame's time is that pose.
        toFar++
        bodies.forEach((b, i) => {
          baked.body(a.index, i, before, p, q)
          swap = Math.max(swap, p.distanceTo(b.position), p.distanceTo(nearPose.get(a.index)![i]))
        })
      }
      if (!a.far && wasFar[a.index]) {
        // Far → near: the last far frame showed its instance at its own tick (nothing extrapolated yet), and
        // the CPU pose is one frame on, where the instance would have played on to with its speed and turn.
        toNear++
        assert.ok(Math.abs(t0.getX(a.index) - before) < 1e-5, 'it swaps on the tick after its far tick')
        bodies.forEach((b, i) => {
          back = Math.max(back, b.position.distanceTo(farPose.get(a.index)![i]))
        })
      }
      if (a.far) {
        assert.equal(a.character.posed, false, 'no CPU pose while far')
        assert.equal(a.character.ragdoll.sim.world, null, 'out of the ragdoll world while far')
        // Posing it now (on the CPU) draws exactly the moment its instance holds.
        a.character.posed = true
        bodies.forEach((b, i) => {
          baked.body(a.index, i, a.t0, p, q)
          same = Math.max(same, p.distanceTo(b.position))
        })
        a.character.posed = false
      }
    }
    nearPose = bodiesOf(crowd)
  }
  assert.ok(toFar > 5 && toNear > 5, `agents swap both ways (${toFar} → far, ${toNear} → near)`)
  // Bake error (frames, nlerp blends) plus the agent's height scaling the hips offset: about a centimetre.
  assert.ok(same < 0.02, `far instance vs CPU pose: ${(same * 100).toFixed(2)} cm`)
  assert.ok(swap < 0.02, `near → far offset: ${(swap * 100).toFixed(2)} cm`)
  // Plus one frame of the instance holding its speed and turn while the agent steers (a phase off by one
  // frame would move a running foot 15–20 cm).
  assert.ok(back < 0.06, `far → near offset: ${(back * 100).toFixed(2)} cm`)
  crowd.dispose()
})

test('Crowd: the far tier is deterministic: the same seed and frames give the same instances', () => {
  const play = (seed: number) => {
    const c = new Crowd({ count: 30, radius: 16, lodDistance: 6, farHz: 10, seed })
    for (let f = 0; f < 200; f++) {
      c.focus.set(Math.sin(f / 30) * 8, 0, 0)
      c.update(1 / 60)
    }
    const g = bakedOf(c).mesh.geometry
    const out = ['aRoot', 'aMove', 'aTime', 'aClip0', 'aClip1', 'aClip2', 'aClip3'].map((n) => [
      ...(g.getAttribute(n).array as Float32Array)
    ])
    assert.ok(
      c.agents.some((a) => a.far),
      'some agents are far'
    )
    c.dispose()
    return out
  }
  assert.deepEqual(play(4), play(4))
  assert.notDeepEqual(play(4), play(5))
})

test('BakedCrowd: the far shader builds for WebGPU and WebGL2 within WebGPU vertex buffer limits', () => {
  const far = new BakedCrowd(bakeClips(CLIPS), 4, shapes)
  const buffers = new Set(
    Object.values(far.mesh.geometry.attributes).map((a) => ('data' in a ? (a as { data: unknown }).data : a))
  )
  assert.ok(buffers.size <= 8, `vertex buffer count (${buffers.size}) must fit WebGPU maxVertexBuffers (8)`)
  for (const forceWebGL of [false, true]) {
    const canvas = { width: 64, height: 64, style: {}, addEventListener() {}, removeEventListener() {} }
    const renderer = new WebGPURenderer({ canvas: canvas as unknown as HTMLCanvasElement, forceWebGL })
    renderer.hasFeature = () => true
    renderer.hasCompatibility = () => true
    const builder = (forceWebGL
      ? new GLSLNodeBuilder(far.mesh, renderer)
      : new WGSLNodeBuilder(far.mesh, renderer)) as unknown as {
      scene: Scene
      camera: PerspectiveCamera
      vertexShader: string
      build(): void
    }
    builder.scene = new Scene()
    builder.camera = new PerspectiveCamera()
    builder.build()
    assert.match(builder.vertexShader, forceWebGL ? /texelFetch/ : /textureLoad/, 'reads the baked clips')
  }
  far.dispose()
})
