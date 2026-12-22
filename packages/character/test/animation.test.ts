import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Quaternion, Vector3 } from 'three/webgpu'
import { createHumanoid, createPose } from 'threejs-ragdoll'
import {
  blend1D,
  createRuntime,
  enterState,
  fadeWeight,
  graphSamples,
  stepGraph,
  type GraphOptions,
  type Sample
} from '../src/graph.ts'
import { CLIPS, blendPoses, getUpHeading, lyingSide, sampleClip, type Clip, type JointAngles } from '../src/pose.ts'
import type { Condition } from '../src/triggers.ts'

const near = (a: number, b: number, eps: number, msg = '') =>
  assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} is not within ${eps} of ${b}`)

test('blend1D: exact at the samples, linear between, weights sum to 1, rate stretches past the ends', () => {
  const at = [0, 1.4, 4.5]
  const w: number[] = []
  for (const [v, want] of [
    [0, [1, 0, 0]],
    [1.4, [0, 1, 0]],
    [4.5, [0, 0, 1]],
    [0.7, [0.5, 0.5, 0]],
    [-1, [1, 0, 0]]
  ] as const) {
    assert.equal(blend1D(at, v, w), 1)
    want.forEach((x, i) => near(w[i], x, 1e-9, `${v}: weight ${i}`))
  }
  for (let v = 0; v <= 4.5; v += 0.1) {
    blend1D(at, v, w)
    near(
      w.reduce((a, b) => a + b),
      1,
      1e-9,
      `sum at ${v}`
    )
    near(
      w.reduce((a, x, i) => a + x * at[i], 0),
      v,
      1e-9,
      `blended speed at ${v}`
    )
  }
  near(blend1D(at, 5, w), 5 / 4.5, 1e-9, 'a little faster than the fastest sample plays it faster')
  near(blend1D(at, 9, w), 1.2, 1e-9, 'at most 20% faster')
  assert.deepEqual(w, [0, 0, 1])
})

test('fadeWeight: smoothstep from 0 to 1 over the duration', () => {
  assert.equal(fadeWeight(0, 0.25), 0)
  assert.equal(fadeWeight(0.25, 0.25), 1)
  assert.equal(fadeWeight(1, 0.25), 1)
  near(fadeWeight(0.125, 0.25), 0.5, 1e-12)
  assert.equal(fadeWeight(0, 0), 1, 'zero duration cuts')
  let last = 0
  for (let t = 0; t <= 0.25; t += 0.01) {
    const w = fadeWeight(t, 0.25)
    assert.ok(w >= last)
    last = w
  }
})

const clips: Record<string, Clip> = {
  idle: { duration: 2, loop: true, speed: 0, keys: [{ t: 0, angles: {} }] },
  walk: { duration: 1, loop: true, speed: 1.4, keys: [{ t: 0, angles: {} }] },
  run: { duration: 0.5, loop: true, speed: 4.5, keys: [{ t: 0, angles: {} }] },
  hop: { duration: 1, loop: false, speed: 0, keys: [{ t: 0, angles: {} }] }
}
const graph: GraphOptions = {
  initial: 'move',
  crossfade: 0.2,
  states: {
    move: {
      blend: {
        param: 'velocity',
        motions: [
          ['idle', 0],
          ['walk', 1.4],
          ['run', 4.5]
        ]
      }
    },
    hop: { clip: 'hop' },
    stuck: { clip: 'idle' }
  },
  transitions: [
    { from: 'move', to: 'hop', when: { var: { name: 'jump', op: '>', value: 0 } }, duration: 0.2 },
    { from: 'hop', to: 'move', exitTime: 0.8, duration: 0.1 },
    { from: '*', to: 'stuck', when: { var: { name: 'stuck', op: '>', value: 0 } }, interrupt: false, duration: 0.5 }
  ]
}
const vars: Record<string, number> = {}
const varTest = (c: Condition) => 'var' in c && (vars[c.var.name] ?? 0) > c.var.value

const total = (s: Sample[]) => s.reduce((a, x) => a + x.weight, 0)

test('graph: a blend tree plays its clips at a shared phase, at the blended cycle length', () => {
  const rt = createRuntime(graph)
  vars.velocity = 1.4
  const out: Sample[] = []
  graphSamples(rt, graph, clips, vars, out)
  assert.deepEqual(
    out.map((s) => [s.clip, s.weight]),
    [['walk', 1]]
  )
  stepGraph(rt, graph, clips, vars, 0.25, varTest)
  near(rt.current.phase, 0.25, 1e-9, 'walk cycle is 1 s')
  vars.velocity = (1.4 + 4.5) / 2
  stepGraph(rt, graph, clips, vars, 0.25, varTest)
  near(rt.current.phase, 0.25 + 0.25 / 0.75, 1e-9, 'half walk, half run: 0.75 s cycle')
  graphSamples(rt, graph, clips, vars, out)
  assert.equal(out.length, 2)
  near(total(out), 1, 1e-9)
  assert.ok(out.every((s) => s.phase === rt.current.phase))
})

test('graph: each sample carries its phase rate, so phase + rate · dt is where stepping dt puts it', () => {
  const rt = createRuntime(graph)
  const out: Sample[] = []
  for (const v of [0, 0.7, 1.4, 3, 4.5, 5]) {
    vars.velocity = v
    graphSamples(rt, graph, clips, vars, out)
    const { phase, rate } = out[0]
    assert.ok(
      out.every((s) => s.rate === rate && s.phase === phase),
      'a blend tree shares one playback'
    )
    stepGraph(rt, graph, clips, vars, 0.05, varTest)
    near(rt.current.phase, (phase + rate * 0.05) % 1, 1e-9, `velocity ${v}`)
  }
  vars.velocity = 0
})

test('graph: transitions fire on their condition and crossfade with weights summing to 1', () => {
  const rt = createRuntime(graph)
  vars.velocity = 1.4
  vars.jump = 0
  assert.equal(stepGraph(rt, graph, clips, vars, 0.1, varTest), null)
  vars.jump = 1
  assert.equal(stepGraph(rt, graph, clips, vars, 0.1, varTest), 'hop')
  assert.equal(rt.current.state, 'hop')
  assert.equal(rt.current.phase, 0, 'a one-shot clip starts at 0')
  vars.jump = 0
  const out: Sample[] = []
  for (let i = 0; i < 4; i++) {
    graphSamples(rt, graph, clips, vars, out)
    near(total(out), 1, 1e-9, `fade step ${i}`)
    if (i > 0)
      assert.ok(
        out.some((s) => s.clip === 'hop'),
        'the new state fades in'
      )
    stepGraph(rt, graph, clips, vars, 0.05, varTest)
  }
  graphSamples(rt, graph, clips, vars, out)
  assert.deepEqual(
    out.map((s) => s.clip),
    ['hop'],
    'the old state drops out after the crossfade'
  )
})

test('graph: exitTime holds a transition until the clip is that far through', () => {
  const rt = createRuntime(graph)
  enterState(rt, graph, clips, 'hop', 0, 'none')
  for (let i = 0; i < 7; i++) assert.equal(stepGraph(rt, graph, clips, vars, 0.1, varTest), null, `t ${i}`)
  assert.equal(stepGraph(rt, graph, clips, vars, 0.15, varTest), 'move', 'past 0.8')
})

test('graph: "*" leaves any state, and a non-interruptible crossfade blocks other transitions', () => {
  const g: GraphOptions = {
    ...graph,
    transitions: [
      ...graph.transitions,
      { from: 'stuck', to: 'move', when: { var: { name: 'jump', op: '>', value: 0 } } }
    ]
  }
  const rt = createRuntime(g)
  enterState(rt, g, clips, 'hop', 0, 'none')
  vars.stuck = 1
  assert.equal(stepGraph(rt, g, clips, vars, 0.01, varTest), 'stuck', 'from a one-shot, before its exit time')
  vars.stuck = 0
  vars.jump = 1
  for (let t = 0.1; t < 0.5; t += 0.1) assert.equal(stepGraph(rt, g, clips, vars, 0.1, varTest), null, `fading ${t}`)
  assert.equal(stepGraph(rt, g, clips, vars, 0.1, varTest), 'move', 'once the fade is over')
  vars.jump = 0
})

test('graph: phase sync starts the target at the source phase; none starts it at 0', () => {
  const g: GraphOptions = { ...graph, states: { ...graph.states, walk: { clip: 'walk' }, run: { clip: 'run' } } }
  const rt = createRuntime(g)
  enterState(rt, g, clips, 'walk', 0, 'none')
  stepGraph(rt, g, clips, vars, 0.3, () => false)
  enterState(rt, g, clips, 'run', 0.2, 'phase')
  near(rt.current.phase, 0.3, 1e-9)
  assert.equal(rt.previous?.state, 'walk')
  enterState(rt, g, clips, 'walk', 0.2, 'none')
  assert.equal(rt.current.phase, 0)
})

test('sampleClip: keys are exact at their times, loops wrap smoothly, one-shots hold the ends', () => {
  const clip: Clip = {
    duration: 1,
    loop: true,
    speed: 0,
    keys: [
      { t: 0, angles: { leftKnee: [10, 0, 0] }, y: 0 },
      { t: 0.25, angles: { leftKnee: [40, 0, 0] }, y: -0.1 },
      { t: 0.5, angles: { leftKnee: [20, 0, 0] }, y: 0 },
      { t: 0.75, angles: {}, pitch: 10 }
    ]
  }
  const a: Record<string, JointAngles> = {}
  const root = { y: 0, pitch: 0 }
  sampleClip(clip, 0.25, a, root)
  near(a.leftKnee[0], 40, 1e-9)
  near(root.y, -0.1, 1e-9)
  sampleClip(clip, 0.75, a, root)
  near(a.leftKnee[0], 0, 1e-9, 'a joint left out of a key is neutral there')
  near(root.pitch, 10, 1e-9)
  const b: Record<string, JointAngles> = {}
  sampleClip(clip, 0, a, root)
  sampleClip(clip, 1, b, root)
  near(a.leftKnee[0], b.leftKnee[0], 1e-9, 'phase 1 is phase 0')
  sampleClip(clip, 0.999, b, root)
  near(a.leftKnee[0], b.leftKnee[0], 0.5, 'no jump across the wrap')
  const once: Clip = { ...clip, loop: false }
  sampleClip(once, 1, a, root)
  near(a.leftKnee[0], 0, 1e-9, 'a one-shot ends on its last key')
})

test('blendPoses: slerps each body, the short way round, staying unit length', () => {
  const desc = createHumanoid()
  const a = createPose(desc)
  const b = createPose(desc)
  const q = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 1)
  q.toArray(b, 4)
  // The same rotation written as -q: still blends the short way.
  new Quaternion(-q.x, -q.y, -q.z, -q.w).toArray(b, 8)
  const out = createPose(desc)
  blendPoses(a, b, 0, out)
  assert.deepEqual([...out], [...a])
  blendPoses(a, b, 1, out)
  near(Math.abs(new Quaternion().fromArray(out, 4).dot(q)), 1, 1e-6)
  blendPoses(a, b, 0.5, out)
  const half = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 0.5)
  near(Math.abs(new Quaternion().fromArray(out, 4).dot(half)), 1, 1e-6)
  near(Math.abs(new Quaternion().fromArray(out, 8).dot(half)), 1, 1e-6)
  for (let i = 0; i < out.length; i += 4) near(Math.hypot(out[i], out[i + 1], out[i + 2], out[i + 3]), 1, 1e-6)
})

test('lyingSide and getUpHeading: face up or down from the pelvis, heading lines the clip up with the body', () => {
  const desc = createHumanoid()
  const pose = createPose(desc)
  const set = (q: Quaternion) => q.toArray(pose, 0)
  set(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -Math.PI / 2)) // tipped backwards: lying face up
  assert.equal(lyingSide(pose), 'back')
  set(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 2)) // tipped forwards
  assert.equal(lyingSide(pose), 'front')
  // A body lying face up with its head toward +X: the clip lies with its head toward -Z (pitch -90°), so it turns
  // by -90° about Y.
  near(getUpHeading(1, 0, -90), -Math.PI / 2, 1e-9)
  const head = new Vector3(0, 0, -1).applyAxisAngle(new Vector3(0, 1, 0), getUpHeading(1, 0, -90))
  near(head.x, 1, 1e-9)
  // Face down, head toward +Z: the clip already lies that way.
  near(getUpHeading(0, 1, 90), 0, 1e-9)
})

test('the built-in clips: loops and speeds of the locomotion set, every angle inside the joint limits', () => {
  assert.equal(CLIPS.walk.loop && CLIPS.run.loop && CLIPS.idle.loop, true)
  assert.ok(CLIPS.walk.speed > 1 && CLIPS.walk.speed < 2)
  assert.ok(CLIPS.run.speed > 3)
  assert.equal(CLIPS.getUpBack.loop || CLIPS.getUpFront.loop || CLIPS.flinch.loop, false)
  const desc = createHumanoid()
  const DEG = 180 / Math.PI
  const limits = Object.fromEntries(desc.joints.map((j) => [j.name, j.limits]))
  for (const [name, clip] of Object.entries(CLIPS)) {
    for (const key of clip.keys) {
      assert.ok(key.t >= 0 && key.t <= clip.duration, `${name}: key at ${key.t}`)
      for (const [joint, [s1, s2, tw]] of Object.entries(key.angles) as [string, JointAngles][]) {
        // Angles are anatomical (right-side signs) on both sides; the limits of the right side apply.
        const l = limits[joint.replace(/^left/, 'right')]
        assert.ok(l, `${name}: unknown joint ${joint}`)
        const inside = (v: number, [lo, hi]: [number, number]) => v >= lo * DEG - 0.5 && v <= hi * DEG + 0.5
        assert.ok(inside(s1, l.swing1), `${name} ${joint} swing1 ${s1}`)
        assert.ok(inside(s2, l.swing2), `${name} ${joint} swing2 ${s2}`)
        assert.ok(inside(tw, l.twist), `${name} ${joint} twist ${tw}`)
      }
    }
  }
})
