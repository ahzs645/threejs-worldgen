import { Vector3 } from 'three/webgpu'
import { dampPair, solveBodies, type PairContact, type RagdollSim } from './sim.ts'

interface Candidate {
  a: RagdollSim
  ia: number
  b: RagdollSim
  ib: number
}

const overlap = (p: Float64Array, i: number, q: Float64Array, k: number) =>
  p[i] <= q[k + 3] &&
  p[i + 3] >= q[k] &&
  p[i + 1] <= q[k + 4] &&
  p[i + 4] >= q[k + 1] &&
  p[i + 2] <= q[k + 5] &&
  p[i + 5] >= q[k + 2]

/**
 * Several ragdolls stepped together, so they collide with each other: two simulated ragdolls push each other apart
 * by their masses (a pile instead of passing through), and a {@link RagdollSim.kinematic} one (an animated character
 * placed every frame) is a moving obstacle that hears what hits it. Each ragdoll still has its own ground and
 * colliders. A sweep along X over the ragdolls' bounds, then over their bodies' bounds, finds the pairs once per step,
 * so a crowd of mostly kinematic ragdolls stays cheap. Deterministic: the same members in the same order give the same
 * result.
 *
 * @example
 * ```ts
 * const world = new RagdollWorld().add(a.sim).add(b.sim)
 * renderer.setAnimationLoop(() => { world.step(1 / 60); a.update(); b.update() }) // update() only draws a member
 * ```
 */
export class RagdollWorld {
  /** The members, in step order. */
  readonly sims: RagdollSim[] = []
  private candidates: Candidate[] = []
  private candidateCount = 0
  private readonly contacts: PairContact[] = []
  private contactCount = 0
  private readonly order: number[] = []
  private readonly boxes: Float64Array[] = []

  /** Adds a ragdoll (leaving any world it was in). */
  add(sim: RagdollSim): this {
    if (sim.world === this) return this
    sim.world?.remove(sim)
    sim.world = this
    this.sims.push(sim)
    return this
  }

  /** Removes a ragdoll; it steps on its own again. */
  remove(sim: RagdollSim): this {
    const i = this.sims.indexOf(sim)
    if (i >= 0) this.sims.splice(i, 1)
    if (sim.world === this) sim.world = null
    return this
  }

  /** @internal Swaps a rebuilt sim in for the old one, in the same place. */
  replace(old: RagdollSim, next: RagdollSim): void {
    const i = this.sims.indexOf(old)
    old.world = null
    if (i < 0) return void this.add(next)
    next.world?.remove(next)
    this.sims[i] = next
    next.world = this
  }

  /**
   * Advances every member by `dt` seconds: simulated ones in lockstep substeps (the most any of them asks for), with
   * the ragdoll-against-ragdoll contacts solved in each substep. Kinematic members don't move; they only collect the
   * contact events of whatever hits them.
   */
  step(dt: number): void {
    const sims = this.sims
    let n = 1
    for (const s of sims) if (!s.kinematic) n = Math.max(n, Math.round(s.options.substeps))
    for (const s of sims) s.beginStep(dt)
    this.broadphase()
    const h = dt / n
    for (let k = 0; k < n; k++) {
      for (const s of sims) if (!s.kinematic) s.solveSubstep(h)
      this.contactCount = 0
      for (let c = 0; c < this.candidateCount; c++) {
        const { a, ia, b, ib } = this.candidates[c]
        const slot = this.contacts[this.contactCount] ?? (this.contacts[this.contactCount] = blank())
        if (solveBodies(a, ia, b, ib, h, slot)) this.contactCount++
      }
      for (const s of sims) if (!s.kinematic) s.finishSubstep(h)
      for (let c = 0; c < this.contactCount; c++) dampPair(this.contacts[c])
    }
    for (const s of sims) s.endStep(dt)
  }

  /** Body pairs of different ragdolls, at least one simulated, whose bounds (grown by their motion) overlap. */
  private broadphase() {
    const sims = this.sims
    this.candidateCount = 0
    const order = this.order
    order.length = 0
    sims.forEach((s, i) => {
      const box = (this.boxes[i] ??= new Float64Array(6))
      box.set([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity])
      const b = s.bounds
      for (let k = 0; k < b.length; k += 6)
        for (let j = 0; j < 3; j++) {
          box[j] = Math.min(box[j], b[k + j])
          box[j + 3] = Math.max(box[j + 3], b[k + j + 3])
        }
      order.push(i)
    })
    order.sort((i, k) => this.boxes[i][0] - this.boxes[k][0])
    for (let x = 0; x < order.length; x++) {
      const i = order[x]
      const bi = this.boxes[i]
      for (let y = x + 1; y < order.length; y++) {
        const k = order[y]
        const bk = this.boxes[k]
        if (bk[0] > bi[3]) break
        // The simulated one first; of two simulated ones, the one added first.
        let a = sims[Math.min(i, k)]
        let b = sims[Math.max(i, k)]
        if (a.kinematic && b.kinematic) continue
        if (!overlap(bi, 0, bk, 0)) continue
        if (a.kinematic) [a, b] = [b, a]
        for (let ia = 0; ia < a.bodies.length; ia++)
          for (let ib = 0; ib < b.bodies.length; ib++) {
            if (!overlap(a.bounds, ia * 6, b.bounds, ib * 6)) continue
            const c = this.candidates[this.candidateCount] ?? (this.candidates[this.candidateCount] = { a, ia, b, ib })
            c.a = a
            c.ia = ia
            c.b = b
            c.ib = ib
            this.candidateCount++
          }
      }
    }
  }
}

function blank(): PairContact {
  return {
    a: null!,
    b: null!,
    ra: new Vector3(),
    rb: new Vector3(),
    n: new Vector3(),
    ta: null!,
    tb: null!
  }
}
