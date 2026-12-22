import { Vector3 } from 'three/webgpu'
import { WalkCycle } from 'threejs-character'
import type { Ragdoll } from 'threejs-ragdoll'

const cycles = new WeakMap<Ragdoll, WalkCycle>()
const velocity = new Vector3()

/** Blend idle and walking while keeping the feet on the ground and carrying velocity into a fall. */
export function sampleGait(
  ragdoll: Ragdoll,
  x: number,
  z: number,
  distance: number,
  height: (x: number, z: number) => number,
  weight: number,
  speed = 1.3
): void {
  let gait = cycles.get(ragdoll)
  if (!gait || gait.height !== ragdoll.options.height) {
    gait = new WalkCycle(ragdoll.options.height)
    cycles.set(ragdoll, gait)
  }
  const { hips, rotation, pose } = gait.sample(
    x,
    z + distance,
    0,
    distance,
    (0.54 * gait.height) / 1.75,
    height,
    weight
  )
  ragdoll.place(hips, rotation, pose, velocity.set(0, 0, speed))
}

/** Walk across the dry patch, then leave the current pose and velocity to the solver. */
export class SandboxWalk {
  private distance = 0

  start(ragdoll: Ragdoll) {
    this.distance = 0
    ragdoll.sim.kinematic = true
  }

  update(ragdoll: Ragdoll, dt: number, x: number, z: number, height: (x: number, z: number) => number, blend: number) {
    if (!ragdoll.sim.kinematic) return
    const speed = 1.3 * blend
    this.distance += Math.min(dt, 0.1) * speed
    sampleGait(ragdoll, x, z - 2, this.distance, height, blend, speed)
    if (this.distance >= 4) ragdoll.sim.kinematic = false
  }
}
