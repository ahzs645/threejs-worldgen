import { Vector3 } from 'three/webgpu'

/**
 * A contact a ragdoll body made or pressed harder this physics step, from {@link RagdollSim.drainContacts}. One per
 * new or strengthened contact per step: a body resting on something reports once, when it lands.
 */
export interface ContactEvent {
  /** The ragdoll body (its `BodyDesc.name`, such as `chest`). */
  body: string
  /** Tag of what it touched: `ground`, a collider's `tag`, or the other ragdoll's `RagdollSim.tag`. */
  tag: string
  /** Impulse on the body over the step, N·s, world space (pushes and friction). */
  impulse: Vector3
  /** Size of `impulse`, N·s. */
  magnitude: number
  /** How fast the two closed along the contact normal, m/s (the hit speed; 0 for a contact that was only pressed). */
  speed: number
  /** Contact point on the body's surface, world space. */
  point: Vector3
  /** Contact normal, out of the other thing into the body. */
  normal: Vector3
}

/** @internal One contact pair (a body and one other thing) over a step. */
export class Touch {
  readonly impulse = new Vector3()
  readonly point = new Vector3()
  readonly normal = new Vector3()
  speed = 0
  /** Largest single push this step, to pick the point and normal reported. */
  best = -1
  /** Impulse size last step, −1 for a contact that started this step. */
  prev = -1
  step = 0

  readonly body: string
  readonly tag: string

  constructor(body: string, tag: string) {
    this.body = body
    this.tag = tag
  }

  /** Adds an impulse (N·s) at `point` along `normal`, closing at `speed` m/s. */
  add(impulse: Vector3, point: Vector3, normal: Vector3, speed: number): void {
    this.impulse.add(impulse)
    if (speed > this.speed) this.speed = speed
    const size = impulse.dot(normal)
    if (size > this.best) {
      this.best = size
      this.point.copy(point)
      this.normal.copy(normal)
    }
  }

  /** Adds an impulse that leaves the point alone (contact damping, friction). */
  push(impulse: Vector3): void {
    this.impulse.add(impulse)
  }
}

/**
 * @internal Turns the contacts of each physics step into {@link ContactEvent}s: one when a contact pair starts, and
 * one when its impulse grows by more than `threshold` N·s from one step to the next; a steady contact says nothing.
 */
export class ContactTracker {
  private readonly touches = new Map<number, Touch>()
  private step = 0
  threshold: number

  constructor(threshold: number) {
    this.threshold = threshold
  }

  /** Starts a step. */
  begin(): void {
    this.step++
  }

  /** The pair `key` (unique per body and other thing) this step, created if it is new. */
  touch(key: number, body: string, tag: string): Touch {
    let t = this.touches.get(key)
    if (!t) {
      t = new Touch(body, tag)
      this.touches.set(key, t)
    }
    if (t.step !== this.step) {
      t.step = this.step
      t.impulse.set(0, 0, 0)
      t.speed = 0
      t.best = -1
    }
    return t
  }

  /** Ends a step: pushes the events into `out` and forgets the pairs that no longer touch. */
  end(out: ContactEvent[]): void {
    for (const [key, t] of this.touches) {
      if (t.step !== this.step) {
        this.touches.delete(key)
        continue
      }
      const magnitude = t.impulse.length()
      if (t.prev < 0 || magnitude - t.prev > this.threshold)
        out.push({
          body: t.body,
          tag: t.tag,
          impulse: t.impulse.clone(),
          magnitude,
          speed: t.speed,
          point: t.point.clone(),
          normal: t.normal.clone()
        })
      t.prev = magnitude
    }
  }

  /** Forgets every pair (after a teleport). */
  clear(): void {
    this.touches.clear()
  }
}
