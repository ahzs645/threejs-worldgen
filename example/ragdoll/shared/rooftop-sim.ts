import { Vector3 } from 'three/webgpu'
import { ColliderSet, createHumanoid, RagdollSim, RagdollWorld } from 'threejs-ragdoll'
import { WalkCycle } from 'threejs-character'
import { solids } from './rooftop-solids.ts'

export const STEP = 1 / 120
export const PIVOT = new Vector3(0, 11.12, 2.05)
export const LENGTH = 10
export const RADIUS = 0.98
export const RELEASE = 9.35
export const DURATION = 15.6

// The foot targets and the contact solver share the very same treads. No inclined proxy under the stairs.
const surfaces = solids.filter((s) => s.tag !== 'wall' && s.tag !== 'facade')
export function floorAt(x: number, z: number) {
  let height = -Infinity
  for (const { center: c, size: s } of surfaces)
    if (Math.abs(x - c[0]) <= s[0] / 2 + 1e-8 && Math.abs(z - c[2]) <= s[2] / 2 + 1e-8)
      height = Math.max(height, c[1] + s[1] / 2)
  return Number.isFinite(height) ? height : NaN
}

const axis = new Vector3(),
  closest = new Vector3()
function approaching(sim: RagdollSim, ball: RagdollSim) {
  const sphere = ball.bodies[0]
  for (const body of sim.bodies) {
    axis.set(0, 1, 0).applyQuaternion(body.quaternion)
    closest.subVectors(sphere.position, body.position)
    const t = Math.max(-body.halfHeight, Math.min(body.halfHeight, closest.dot(axis)))
    closest.addScaledVector(axis, -t)
    // Give control to the solver one step before contact, preserving the walk velocity.
    const gap = closest.length() - body.radius - sphere.radius
    if (gap <= STEP * (sphere.velocity.length() + body.velocity.length())) return true
  }
  return false
}

class Walker {
  readonly gait: WalkCycle
  readonly velocity = new Vector3()
  readonly bodies
  readonly sim: RagdollSim
  readonly index: number
  readonly height: number
  constructor(sim: RagdollSim, index: number, height: number) {
    this.sim = sim
    this.index = index
    this.height = height
    this.bodies = sim.bodies
    this.gait = new WalkCycle(height)
  }

  walk(time: number) {
    const hero = this.index < 0
    const row = Math.floor(this.index / 2)
    const side = this.index % 2 === 0 ? -1 : 1
    const lane = hero ? 0 : side * 0.83
    const start = hero ? -7.75 : -9.25 - row * 0.72 - (side === 1 ? 0.12 : 0)
    const speed = hero ? 0.86 : 0.81
    // Each file follows an equal-radius turn to a different side of the roof. The front walkers
    // travel farther before stopping, leaving space for the next arrivals.
    const turn = 0.25
    const radius = 1.35
    const end = hero ? 4.5 : turn + (radius * Math.PI) / 2 + 5.2 - row * 0.95
    const d = Math.min(end, start + speed * time)
    const arc = hero ? 0 : Math.max(0, Math.min(Math.PI / 2, (d - turn) / radius))
    const x = lane + side * (radius * (1 - Math.cos(arc)) + (hero ? 0 : Math.max(0, d - turn - (radius * Math.PI) / 2)))
    const z = hero ? d : Math.min(turn, d) + radius * Math.sin(arc)
    const weight = Math.min(1, (end - d) / 0.36)
    const { hips, rotation, pose } = this.gait.sample(x, z, side * arc, d + 6.85, 0.3, floorAt, weight)
    this.velocity.set(Math.sin(arc) * side, 0, Math.cos(arc)).multiplyScalar(speed * weight)
    this.sim.place(hips, rotation, pose, this.velocity)
  }
}

export class RooftopSimulation {
  readonly world = new RagdollWorld()
  readonly colliders = new ColliderSet()
  readonly hero: Walker
  readonly crowd: Walker[] = []
  readonly ball = new RagdollSim(
    {
      bodies: [{ name: 'ball', a: [0, 0, 0], b: [0, 0, 0], radius: RADIUS, mass: 1800 }],
      joints: []
    },
    { substeps: 3 }
  )
  readonly sphere = this.ball.bodies[0]
  private radial = new Vector3()
  time = 0
  impactTime: number | null = null
  impactSpeed = 0

  constructor(player = new RagdollSim(createHumanoid())) {
    for (const box of solids) this.colliders.add({ shape: 'box', ...box })
    this.hero = new Walker(player, -1, 1.75)
    for (let i = 0; i < 10; i++) {
      const height = 1.63 + ((i * 7) % 11) * 0.021
      this.crowd.push(new Walker(new RagdollSim(createHumanoid({ height }), { substeps: 4 }), i, height))
    }
    this.ball.tag = 'pendulum'
    this.ball.colliders = this.colliders
    this.world.add(this.ball)
    for (const person of [this.hero, ...this.crowd]) {
      person.sim.height = null
      person.sim.colliders = this.colliders
      this.world.add(person.sim)
    }
    this.reset()
  }

  reset() {
    this.time = 0
    this.impactTime = null
    this.impactSpeed = 0
    const angle = 1.24
    this.sphere.position
      .set(-0.46 * Math.sin(angle), -Math.cos(angle), -Math.sqrt(1 - 0.46 ** 2) * Math.sin(angle))
      .multiplyScalar(LENGTH)
      .add(PIVOT)
    this.sphere.velocity.set(0, 0, 0)
    this.sphere.angularVelocity.set(0, 0, 0)
    this.sphere.quaternion.identity()
    this.ball.kinematic = true
    for (const walker of [this.hero, ...this.crowd]) {
      walker.sim.kinematic = true
      walker.sim.set({ strength: 0 })
      walker.walk(0)
    }
  }

  step(release = true) {
    this.time += STEP
    if (release && this.time >= RELEASE) this.ball.kinematic = false
    const advance = (walker: Walker) => {
      if (!walker.sim.kinematic) return
      walker.walk(this.time)
      if (approaching(walker.sim, this.ball)) walker.sim.kinematic = false
    }
    advance(this.hero)
    for (const walker of this.crowd) advance(walker)
    this.world.step(STEP)
    // A taut, inextensible suspension removes radial motion only. The solver transfers momentum
    // in both directions at sphere/capsule contacts, including any return swing.
    this.radial.subVectors(this.sphere.position, PIVOT).normalize()
    this.sphere.position.copy(PIVOT).addScaledVector(this.radial, LENGTH)
    this.sphere.velocity.addScaledVector(this.radial, -this.sphere.velocity.dot(this.radial))
    this.ball.drainContacts()
    for (const walker of this.crowd) walker.sim.drainContacts()
    for (const hit of this.hero.sim.drainContacts())
      if (hit.tag === this.ball.tag) {
        this.impactTime ??= this.time
        this.impactSpeed = Math.max(this.impactSpeed, hit.speed)
      }
  }
}
