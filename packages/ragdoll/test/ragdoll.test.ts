import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Quaternion, Vector3 } from 'three/webgpu'
import {
  DEFAULT_RAGDOLL,
  HUMANOID_BODIES,
  HUMANOID_JOINTS,
  Ragdoll,
  RagdollSim,
  STRENGTH_PRESETS,
  clampSwingTwist,
  createHumanoid,
  createPose,
  jointRotation,
  poseFromAngles,
  sampleCurve,
  swingTwist,
  type JointLimits,
  type RagdollDesc
} from '../src/index.ts'

const DEG = Math.PI / 180
const Y = new Vector3(0, 1, 0)

// Seeded rotations for the property tests (an LCG: the package itself never draws random numbers).
function rotations(n: number, seed = 1): Quaternion[] {
  let s = seed >>> 0
  const next = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32) * 2 - 1
  return Array.from({ length: n }, () => new Quaternion(next(), next(), next(), next()).normalize())
}

const near = (a: number, b: number, eps: number, msg?: string) =>
  assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} ${a} is not within ${eps} of ${b}`)
/** Same rotation (q and -q are the same rotation). */
const sameRotation = (a: Quaternion, b: Quaternion, eps = 1e-6) => near(Math.abs(a.dot(b)), 1, eps, 'rotation')

/** Swing rotation vector (on X and Z) and twist angle of a joint-frame rotation. */
function angles(q: Quaternion) {
  const swing = new Quaternion()
  const twist = new Quaternion()
  const tw = swingTwist(q, Y, swing, twist)
  if (swing.w < 0) swing.set(-swing.x, -swing.y, -swing.z, -swing.w)
  const s = Math.hypot(swing.x, swing.y, swing.z)
  const k = s < 1e-12 ? 2 : (2 * Math.atan2(s, swing.w)) / s
  return { r1: swing.x * k, r2: swing.z * k, tw }
}

const lim = (s1: [number, number], s2: [number, number], tw: [number, number]): JointLimits => ({
  swing1: s1,
  swing2: s2,
  twist: tw
})

// ---------- swing-twist decomposition ----------

test('swingTwist: swing · twist rebuilds q, twist is about the axis and swing is perpendicular to it', () => {
  const swing = new Quaternion()
  const twist = new Quaternion()
  for (const q of rotations(5000)) {
    const angle = swingTwist(q, Y, swing, twist)
    sameRotation(swing.clone().multiply(twist), q, 1e-9)
    near(twist.x, 0, 1e-9)
    near(twist.z, 0, 1e-9)
    near(swing.y, 0, 1e-9)
    assert.ok(angle > -Math.PI && angle <= Math.PI)
    near(Math.abs(angle), 2 * Math.acos(Math.min(1, Math.abs(twist.w))), 1e-6)
  }
})

test('swingTwist: a 180° swing has an identity twist and no NaN', () => {
  const swing = new Quaternion()
  const twist = new Quaternion()
  const q = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI)
  const angle = swingTwist(q, Y, swing, twist)
  assert.equal(angle, 0)
  assert.deepEqual(twist.toArray(), [0, 0, 0, 1])
  assert.ok(swing.toArray().every(Number.isFinite))
})

test('jointRotation builds swing (X, Z) then twist (Y), and angles() reads them back', () => {
  const q = jointRotation(0.4, -0.3, 0.7, new Quaternion())
  const a = angles(q)
  near(a.r1, 0.4, 1e-9)
  near(a.r2, -0.3, 1e-9)
  near(a.tw, 0.7, 1e-9)
})

// ---------- limit clamping ----------

test('clampSwingTwist: rotations inside the limits are unchanged', () => {
  const out = new Quaternion()
  const limits = lim([-0.8, 0.8], [-0.8, 0.8], [-0.8, 0.8])
  for (const [s1, s2, tw] of [
    [0.2, -0.1, 0.3],
    [0, 0, 0],
    [-0.5, 0.2, -0.7]
  ]) {
    const q = jointRotation(s1, s2, tw, new Quaternion())
    assert.equal(clampSwingTwist(q, limits, out), false)
    sameRotation(out, q)
  }
})

test('clampSwingTwist: an elliptical cone clamps radially onto the ellipse', () => {
  const out = new Quaternion()
  const limits = lim([-0.6, 0.6], [-0.4, 0.4], [-1, 1])
  for (const [s1, s2] of [
    [1.2, 0.9],
    [-1.4, 0.2],
    [0.1, -1.3],
    [2.5, 0]
  ]) {
    const q = jointRotation(s1, s2, 0.25, new Quaternion())
    assert.equal(clampSwingTwist(q, limits, out), true)
    const a = angles(out)
    near((a.r1 / 0.6) ** 2 + (a.r2 / 0.4) ** 2, 1, 1e-6, 'on the ellipse')
    near(Math.atan2(a.r2, a.r1), Math.atan2(s2, s1), 1e-6, 'same swing direction')
    near(a.tw, 0.25, 1e-9, 'twist kept')
  }
})

test('clampSwingTwist: asymmetric cones clamp to each side (hip flexion 110°, extension 20°)', () => {
  // The cone is centred between each pair of ends (flexion −45°, abduction 10°); along a line through that centre the
  // radial clamp lands exactly on the far end of the range.
  const out = new Quaternion()
  const hip = lim([-110 * DEG, 20 * DEG], [-25 * DEG, 45 * DEG], [-35 * DEG, 45 * DEG])
  const clampTo = (s1: number, s2: number) => {
    clampSwingTwist(jointRotation(s1 * DEG, s2 * DEG, 0, new Quaternion()), hip, out)
    return angles(out)
  }
  near(clampTo(-150, 10).r1, -110 * DEG, 1e-9)
  near(clampTo(40, 10).r1, 20 * DEG, 1e-9)
  near(clampTo(-45, 60).r2, 45 * DEG, 1e-9)
  near(clampTo(-45, -60).r2, -25 * DEG, 1e-9)
  // Off that line it still lands on the ellipse.
  const a = clampTo(-150, -50)
  near(((a.r1 + 45 * DEG) / (65 * DEG)) ** 2 + ((a.r2 - 10 * DEG) / (35 * DEG)) ** 2, 1, 1e-6)
})

test('clampSwingTwist: twist clamps to its range and keeps the swing', () => {
  const out = new Quaternion()
  const limits = lim([-1, 1], [-1, 1], [-0.5, 0.3])
  assert.equal(clampSwingTwist(jointRotation(0.3, -0.2, 1.0, new Quaternion()), limits, out), true)
  const a = angles(out)
  near(a.tw, 0.3, 1e-9)
  near(a.r1, 0.3, 1e-9)
  near(a.r2, -0.2, 1e-9)
  clampSwingTwist(jointRotation(0, 0, -2, new Quaternion()), limits, out)
  near(angles(out).tw, -0.5, 1e-9)
})

test('clampSwingTwist: a hinge keeps only its flexion axis, inside its range', () => {
  const out = new Quaternion()
  const knee = lim([0, 140 * DEG], [0, 0], [0, 0])
  const X = new Vector3(1, 0, 0)
  clampSwingTwist(new Quaternion().setFromAxisAngle(X, 170 * DEG), knee, out)
  sameRotation(out, new Quaternion().setFromAxisAngle(X, 140 * DEG))
  clampSwingTwist(new Quaternion().setFromAxisAngle(X, -20 * DEG), knee, out)
  sameRotation(out, new Quaternion())
  // Off-axis swing and twist are removed; the flexion survives.
  clampSwingTwist(jointRotation(60 * DEG, 10 * DEG, 15 * DEG, new Quaternion()), knee, out)
  const a = angles(out)
  near(a.r1, 60 * DEG, 1e-9)
  near(a.r2, 0, 1e-12)
  near(a.tw, 0, 1e-12)
})

// ---------- motors ----------

/** A static anchor and a 1.1 kg forearm hanging from an elbow hinge (flexion is negative about X, like the humanoid's). */
function forearm(maxTorque = 60): RagdollDesc {
  return {
    bodies: [
      { name: 'anchor', a: [0, 1, 0], b: [0, 1, 0], radius: 0.05, mass: 0 },
      { name: 'forearm', a: [0, 0.97, 0], b: [0, 0.71, 0], radius: 0.04, mass: 1.1 }
    ],
    joints: [
      {
        name: 'elbow',
        parent: 0,
        child: 1,
        anchor: [0, 1, 0],
        frame: [1, 0, 0, 0], // joint Y (twist) points down the forearm, X is the hinge axis
        limits: lim([-150 * DEG, 0], [0, 0], [0, 0]),
        maxTorque,
        strength: 1
      }
    ]
  }
}

/** The elbow's flexion after `seconds` with the motor driving to 90° (forearm horizontal), as a fraction of 90°. */
function reached(strength: number, maxTorque = 60, seconds = 4) {
  const desc = forearm(maxTorque)
  const sim = new RagdollSim(desc, { strength, selfCollision: false })
  sim.setTarget(poseFromAngles(desc, { elbow: [-90, 0, 0] }))
  for (let i = 0; i < seconds * 60; i++) sim.step(1 / 60)
  const q = sim.jointRotation(0, new Quaternion())
  return (-2 * Math.atan2(q.x, q.w)) / (Math.PI / 2)
}

test('motor: a strong motor plays the target pose, a weak one only gets part of the way, none hangs', () => {
  const strong = reached(1)
  const weak = reached(0.05)
  const none = reached(0)
  assert.ok(strong > 0.9 && strong < 1.02, `strong motor reached ${strong}`)
  assert.ok(weak > 0.15 && weak < 0.75, `weak motor reached ${weak}`)
  assert.ok(Math.abs(none) < 0.05, `no motor reached ${none}`)
})

test('motor: torque is capped, so a motor weaker than gravity gives in', () => {
  // Gravity needs m·g·l = 1.1 · 9.81 · 0.13 ≈ 1.4 N·m to hold the forearm level; 0.5 N·m holds it near 21°.
  const capped = reached(1, 0.5)
  assert.ok(capped > 0.1 && capped < 0.4, `capped motor reached ${capped}`)
})

test('motor: a motor blocked by the ground presses on it instead of passing through', () => {
  // A level arm on a static anchor 0.2 m above flat ground (y = 0.3); the motor swings it straight down.
  const desc: RagdollDesc = {
    bodies: [
      { name: 'anchor', a: [0, 0.5, 0], b: [0, 0.5, 0], radius: 0.05, mass: 0 },
      { name: 'arm', a: [0, 0.5, 0.03], b: [0, 0.5, 0.29], radius: 0.04, mass: 1.1 }
    ],
    joints: [
      {
        name: 'hinge',
        parent: 0,
        child: 1,
        anchor: [0, 0.5, 0],
        frame: [Math.SQRT1_2, 0, 0, Math.SQRT1_2], // joint Y along the arm (+Z), hinge axis X
        limits: lim([-150 * DEG, 150 * DEG], [0, 0], [0, 0]),
        maxTorque: 60,
        strength: 1
      }
    ]
  }
  const sim = new RagdollSim(desc, { strength: 1, selfCollision: false }, () => 0.3)
  sim.setTarget(poseFromAngles(desc, { hinge: [90, 0, 0] }))
  for (let i = 0; i < 240; i++) sim.step(1 / 60)
  const arm = sim.bodies[1]
  const axis = new Vector3(0, arm.halfHeight, 0).applyQuaternion(arm.quaternion)
  const lowest = Math.min(arm.position.y + axis.y, arm.position.y - axis.y) - arm.radius
  assert.ok(lowest > 0.29, `arm went ${(0.3 - lowest) * 1000} mm into the ground`)
  const q = sim.jointRotation(0, new Quaternion())
  const angle = (2 * Math.atan2(q.x, q.w)) / DEG
  assert.ok(angle > 25 && angle < 45, `arm rests on the ground at ${angle}°`)
})

test('strength curves: linear between keys, last value held, presets', () => {
  near(
    sampleCurve(
      [
        [0, 0],
        [1, 1]
      ],
      0.25
    ),
    0.25,
    1e-12
  )
  near(
    sampleCurve(
      [
        [0, 0],
        [1, 1]
      ],
      5
    ),
    1,
    1e-12
  )
  near(sampleCurve([[0.5, 0.2]], 0), 0.2, 1e-12)
  near(sampleCurve(STRENGTH_PRESETS.stunned, 1.3), 0.02 + ((1.3 - 0.6) / 1.4) * 0.23, 1e-12)
  assert.equal(sampleCurve(STRENGTH_PRESETS.limp, 3), 0)
  assert.equal(sampleCurve(STRENGTH_PRESETS.full, 3), 1)
})

// ---------- humanoid ----------

test('humanoid: 15 bodies, 14 joints, masses sum to the body mass, neutral pose is every joint at rest', () => {
  const desc = createHumanoid({ height: 1.75, mass: 70 })
  assert.deepEqual(
    desc.bodies.map((b) => b.name),
    [...HUMANOID_BODIES]
  )
  assert.deepEqual(
    desc.joints.map((j) => j.name),
    [...HUMANOID_JOINTS]
  )
  near(
    desc.bodies.reduce((s, b) => s + b.mass, 0),
    70,
    1e-9
  )
  assert.ok(desc.bodies.every((b) => b.mass >= 0.5))
  const sim = new RagdollSim(desc)
  const q = new Quaternion()
  for (let j = 0; j < desc.joints.length; j++) sameRotation(sim.jointRotation(j, q), new Quaternion(), 1e-9)
  // Every joint has its parent before it, so pose forward kinematics can run in order.
  for (const j of desc.joints) assert.ok(j.parent < j.child)
})

test('humanoid: left and right limbs mirror (hip abduction is outward on both sides)', () => {
  const desc = createHumanoid({ height: 1.75, mass: 70 })
  const sim = new RagdollSim(desc, { strength: 0 })
  const pose = poseFromAngles(desc, { leftHip: [0, 40, 0], rightHip: [0, 40, 0] })
  sim.place(new Vector3(0, 0.95, 0), new Quaternion(), pose)
  const left = sim.bodies[HUMANOID_BODIES.indexOf('leftLowerLeg')].position
  const right = sim.bodies[HUMANOID_BODIES.indexOf('rightLowerLeg')].position
  assert.ok(left.x > 0.2 && right.x < -0.2, `left shin x ${left.x}, right shin x ${right.x}`)
  near(left.x, -right.x, 1e-9)
  near(left.y, right.y, 1e-9)
})

// ---------- stability ----------

function drop(strength: number, steps = 600, target?: Float32Array) {
  const desc = createHumanoid({ height: 1.75, mass: 70 })
  const sim = new RagdollSim(desc, { strength }, () => 0)
  // Tipped 70° forward and 20° sideways from 1 m up, so it lands on its limbs and the joints get loaded.
  const rot = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 70 * DEG)
  rot.premultiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 20 * DEG))
  sim.place(new Vector3(0, 2, 0), rot)
  if (target) sim.setTarget(target)
  const energy = () => sim.kineticEnergy() + sim.potentialEnergy()
  const e0 = energy()
  let maxEnergy = e0
  let maxKinetic = 0
  for (let i = 0; i < steps; i++) {
    sim.step(1 / 60)
    maxEnergy = Math.max(maxEnergy, energy())
    maxKinetic = Math.max(maxKinetic, sim.kineticEnergy())
  }
  return { sim, desc, e0, maxEnergy, maxKinetic }
}

test('stability: a limp ragdoll dropped from 1 m never gains energy and comes to rest', () => {
  const { sim, e0, maxEnergy } = drop(0)
  for (const b of sim.bodies) assert.ok([...b.position.toArray(), ...b.quaternion.toArray()].every(Number.isFinite))
  assert.ok(maxEnergy <= e0 + 1, `energy rose from ${e0} J to ${maxEnergy} J`)
  assert.ok(sim.kineticEnergy() < 0.5, `still moving with ${sim.kineticEnergy()} J`)
  // Resting on the ground, not in it.
  for (const b of sim.bodies) assert.ok(b.position.y > b.radius * 0.5, `${b.name} sank to ${b.position.y}`)
  assert.ok(sim.settled, 'settled')
})

test('stability: ground that jumps under the contacts (rough or badly sampled terrain) does not launch it', () => {
  // ±15 cm of height every few millimetres: sampled at every contact (groundCell 0), each substep finds the ground
  // somewhere else; on the default 10 cm grid it is a fixed bumpy surface the ragdoll comes to rest on.
  const rough = (x: number, z: number) => 0.15 * Math.sin(x * 900) * Math.cos(z * 700)
  for (const groundCell of [0, 0.1]) {
    const sim = new RagdollSim(createHumanoid(), { groundCell }, rough)
    sim.place(new Vector3(0, 2, 0), new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0.3).normalize(), 1.1))
    let maxKinetic = 0
    for (let i = 0; i < 300; i++) {
      sim.step(1 / 60)
      maxKinetic = Math.max(maxKinetic, sim.kineticEnergy())
    }
    // Falling 2 m gives at most ~1400 J; launches off the bumps give tens of kJ.
    assert.ok(maxKinetic < 1600, `groundCell ${groundCell}: max kinetic ${maxKinetic.toFixed(0)} J`)
    if (groundCell) assert.ok(sim.kineticEnergy() < 5, `still moving: ${sim.kineticEnergy().toFixed(1)} J`)
  }
})

test('stability: after the fall every joint is within its limits + 2°', () => {
  const { sim, desc } = drop(0)
  const q = new Quaternion()
  const out = new Quaternion()
  desc.joints.forEach((j, i) => {
    sim.jointRotation(i, q)
    clampSwingTwist(q, j.limits, out)
    const off = 2 * Math.acos(Math.min(1, Math.abs(q.dot(out))))
    assert.ok(off < 2 * DEG, `${j.name} is ${off / DEG}° past its limits`)
  })
})

test('stability: full-strength motors chasing a pose on the ground stay bounded and settle', () => {
  const desc = createHumanoid({ height: 1.75, mass: 70 })
  const tuck = poseFromAngles(desc, {
    leftHip: [-90, 0, 0],
    rightHip: [-90, 0, 0],
    leftKnee: [110, 0, 0],
    rightKnee: [110, 0, 0],
    leftElbow: [-100, 0, 0],
    rightElbow: [-100, 0, 0]
  })
  const { sim, maxKinetic } = drop(1, 900, tuck)
  for (const b of sim.bodies) assert.ok(b.position.toArray().every(Number.isFinite))
  assert.ok(maxKinetic < 1500, `kinetic energy peaked at ${maxKinetic} J`)
  assert.ok(sim.kineticEnergy() < 2, `still moving with ${sim.kineticEnergy()} J`)
})

test('motor: on the humanoid, full strength lifts the arms off the ground, low strength only part of the way', () => {
  // Lying on its back, the motors raise both arms to point at the sky and bend the elbows: gravity loads the shoulders.
  const desc = createHumanoid({ height: 1.75, mass: 70 })
  const target = poseFromAngles(desc, {
    leftShoulder: [-90, 0, 0],
    rightShoulder: [-90, 0, 0],
    leftElbow: [-90, 0, 0],
    rightElbow: [-90, 0, 0]
  })
  const arms = ['leftShoulder', 'rightShoulder', 'leftElbow', 'rightElbow'] as const
  const error = (strength: number) => {
    const sim = new RagdollSim(desc, { strength }, () => 0)
    sim.place(new Vector3(0, 0.15, 0), new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -90 * DEG))
    sim.setTarget(target)
    for (let i = 0; i < 240; i++) sim.step(1 / 60)
    const q = new Quaternion()
    const t = new Quaternion()
    let sum = 0
    for (const name of arms) {
      const j = HUMANOID_JOINTS.indexOf(name)
      sim.jointRotation(j, q)
      sim.jointTarget(j, t)
      sum += 2 * Math.acos(Math.min(1, Math.abs(q.dot(t))))
    }
    return sum / arms.length / DEG
  }
  const strong = error(1)
  const weak = error(0.03)
  const limp = error(0)
  assert.ok(strong < 5, `full strength is ${strong}° off on average`)
  assert.ok(weak > 10 && weak < 60, `low strength is ${weak}° off`)
  assert.ok(limp > 75, `limp is only ${limp}° off`)
})

test('determinism: the same inputs give bit-identical bodies', () => {
  const a = drop(0.5, 240).sim
  const b = drop(0.5, 240).sim
  a.bodies.forEach((body, i) => {
    assert.deepEqual(body.position.toArray(), b.bodies[i].position.toArray())
    assert.deepEqual(body.quaternion.toArray(), b.bodies[i].quaternion.toArray())
  })
})

test('options: the defaults are plain JSON and createPose is the neutral pose', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(DEFAULT_RAGDOLL)), DEFAULT_RAGDOLL)
  const desc = createHumanoid({ height: 1.75, mass: 70 })
  const pose = createPose(desc)
  assert.equal(pose.length, desc.bodies.length * 4)
  for (let i = 0; i < pose.length; i += 4) assert.deepEqual([...pose.subarray(i, i + 4)], [0, 0, 0, 1])
})

test('Ragdoll: set() reaches the physics; a new height rebuilds the bodies where the ragdoll is', () => {
  const ragdoll = new Ragdoll({}, { terrain: () => 0 })
  ragdoll.place(new Vector3(3, 1, -2), new Quaternion())
  ragdoll.set({ strength: 0.25, limitScale: 0.5 })
  assert.equal(ragdoll.sim.options.strength, 0.25)
  assert.equal(ragdoll.sim.options.limitScale, 0.5)
  const sim = ragdoll.sim
  ragdoll.set({ height: 1.5 })
  assert.notEqual(ragdoll.sim, sim)
  assert.equal(ragdoll.sim.options.strength, 0.25)
  assert.ok(ragdoll.sim.bodies[0].position.distanceTo(new Vector3(3, 1, -2)) < 1e-6)
  ragdoll.reset()
  assert.deepEqual(ragdoll.sim.options, DEFAULT_RAGDOLL)
  ragdoll.dispose()
})
