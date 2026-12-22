import { Group, Quaternion, Vector3 } from 'three/webgpu'
import { createHeightSampler, slopeAt, type HeightFn, type Terrain } from 'threejs-heightfield'
import { Ragdoll, createPose, poseFromAngles, type ColliderSet } from 'threejs-ragdoll'
import { createRuntime, enterState, graphSamples, stepGraph, type GraphRuntime, type Sample } from './graph.ts'
import { DEFAULT_CHARACTER, type CharacterOptions } from './options.ts'
import { blendPoses, getUpHeading, lyingSide, sampleClip, type JointAngles, type Pose } from './pose.ts'
import {
  createMemory,
  evaluate,
  runTriggers,
  validateTriggers,
  type Action,
  type GetUpAction,
  type HitEvent,
  type RagdollAction,
  type TaggedObject,
  type TriggerContext,
  type TriggerMemory
} from './triggers.ts'

/** Inputs of a {@link Character} that aren't JSON options. */
export interface CharacterDeps {
  /** The ground: a mesh or group (baked once) or an `(x, z) => y` height function. Default: flat ground at y = 0. */
  terrain?: Terrain
  /**
   * The ragdoll that draws the character and takes over when it goes physical. Default: a new `threejs-ragdoll`
   * `Ragdoll` on the same terrain, disposed with the character.
   */
  ragdoll?: Ragdoll
  /** Static colliders (props, tree trunks) the default ragdoll hits besides the ground; see `threejs-ragdoll`. */
  colliders?: ColliderSet | null
}

/** A hit on the character, for the `impact` and `contact` trigger conditions (see {@link Character.hit}). */
export interface Hit {
  /** Body that was hit, by canonical bone name (`chest`, `leftUpperArm`, …: the ragdoll's body names). */
  body: string
  /** Impulse in N·s, world space; applied to the body while it is a ragdoll. Left out: a touch (a `contact`). */
  impulse?: Vector3
  /** Where it hit, world space; default the body's centre. */
  point?: Vector3
  /** How fast the thing that hit was moving relative to the body, m/s; default the impulse over the body's mass. */
  speed?: number
  /** Tag of what hit it, for conditions that filter by tag. */
  tag?: string
}

const DEG = Math.PI / 180
const UP = new Vector3(0, 1, 0)
const RIGHT = new Vector3(1, 0, 0)
const IDENTITY = new Quaternion()
const _q = new Quaternion()
const _p = new Quaternion()
const _v = new Vector3()
const _hips = new Vector3()

/**
 * An animated humanoid whose clips are states of a graph. Transitions crossfade between states on conditions over its
 * variables; triggers (environmental and personal reasons for change: a hit, a fall, a timer, a variable, a seeded
 * chance) change state, write variables, or hand the body to physics: a powered ragdoll that keeps the momentum it
 * had, whose motors chase a state's pose, and that blends back into animation when it gets up. Drawn by a
 * `threejs-ragdoll` {@link Ragdoll} (capsules in one draw call), posed from the animation while animated.
 *
 * Everything runs on a fixed tick (the ragdoll's `physicsHz`): triggers, then the graph and the root (or the
 * physics), so the same options and inputs play out the same way every time.
 *
 * @example
 * ```ts
 * const hero = new Character({ vars: { speed: 3, turn: 0.5, health: 100 } }, { terrain: heightFn })
 * scene.add(hero.object)
 * hero.on('recovered', () => console.log('back on its feet'))
 * renderer.setAnimationLoop(() => { hero.update(clock.getDelta()); renderer.render(scene, camera) })
 * // A ball at 14 m/s: the default `knockdown` trigger (10 m/s and up) drops it into a powered ragdoll.
 * hero.hit({ body: 'chest', impulse: new Vector3(0, 2, -14), speed: 14, tag: 'ball' })
 * ```
 */
export class Character {
  /** Add this to the scene. */
  readonly object = new Group()
  /** Current settings. Change them with {@link Character.set} or {@link Character.reset}. */
  readonly options: CharacterOptions
  /** The ragdoll that draws the character and simulates it in ragdoll mode. */
  readonly ragdoll: Ragdoll
  /** Root position: on the ground under the hips (or falling, when airborne). */
  readonly position = new Vector3()
  /** Heading in radians about +Y; 0 faces +Z. */
  heading = 0
  /** Variables: `speed` and `turn` steer it, `velocity`, `turnRate` and `grounded` it writes, the rest are yours. */
  readonly vars: Record<string, number>
  /** Tagged objects the `near` condition looks for; update it as things move. */
  objects: TaggedObject[] = []
  /** Name of the last trigger that fired. */
  lastTrigger = ''
  /** Seconds simulated. */
  time = 0
  /** Fixed ticks simulated. */
  tick = 0
  private _mode: 'animated' | 'ragdoll' = 'animated'
  private _posed = true
  private readonly height: HeightFn
  private readonly owned: boolean
  private rt: GraphRuntime
  private memory: TriggerMemory
  private hits: { event: HitEvent; impulse?: Vector3; point?: Vector3 }[] = []
  private accumulator = 0
  private speed = 0
  private vy = 0
  private grounded = true
  private peak = 0
  private ragdollTime = 0
  private settledFor = 0
  /** Share of the frozen ragdoll pose still blended in while getting up (1 → 0), and how fast it goes. */
  private getUp = 0
  private getUpRate = 0
  private frozen: Pose = new Float32Array(0)
  private readonly frozenHips = new Vector3()
  /** Current animated pose (model space), its hips offset, the world pose drawn, and scratch. */
  private anim: Pose = new Float32Array(0)
  private rest: Pose = new Float32Array(0)
  private world: Pose = new Float32Array(0)
  private tmp: Pose = new Float32Array(0)
  private readonly root = { y: 0, pitch: 0 }
  private readonly sampleRoot = { y: 0, pitch: 0 }
  private readonly angles: Record<string, JointAngles> = {}
  private readonly scratch: Sample[] = []
  private readonly hitEvents: HitEvent[] = []
  private readonly ctx: TriggerContext
  private readonly listeners = new Map<string, Set<(character: Character) => void>>()

  /**
   * @param input Settings; anything left out uses {@link DEFAULT_CHARACTER}.
   * @param deps The ground and, optionally, the ragdoll to draw with.
   * @throws If the graph or the triggers are invalid (unknown keys, states or clips).
   */
  constructor(input: Partial<CharacterOptions> = {}, deps: CharacterDeps = {}) {
    this.options = structuredClone({
      ...DEFAULT_CHARACTER,
      ...input,
      appearance: { ...DEFAULT_CHARACTER.appearance, ...input.appearance }
    })
    validate(this.options)
    this.vars = { ...this.options.vars }
    this.height = createHeightSampler(deps.terrain)
    this.owned = !deps.ragdoll
    this.ragdoll =
      deps.ragdoll ??
      new Ragdoll({ appearance: this.options.appearance }, { terrain: deps.terrain, colliders: deps.colliders })
    this.object.name = 'Character'
    this.object.add(this.ragdoll.object)
    this.rt = createRuntime(this.options.graph)
    this.memory = createMemory(this.options.triggers)
    const self = this
    this.ctx = {
      vars: this.vars,
      state: this.rt.current.state,
      timeInState: 0,
      mode: this._mode,
      ragdollTime: 0,
      settledFor: 0,
      fallHeight: 0,
      get slope() {
        return Math.atan(slopeAt(self.height, self.position.x, self.position.z)) / DEG
      },
      position: this.position,
      objects: this.objects,
      hits: this.hitEvents,
      seed: this.options.seed,
      tick: 0
    }
    this.place(new Vector3(), 0)
  }

  /** The current state of the graph (while a ragdoll: the state whose pose the motors chase). */
  get state(): string {
    return this.rt.current.state
  }

  /** `animated` (the graph poses the body) or `ragdoll` (physics does). */
  get mode(): 'animated' | 'ragdoll' {
    return this._mode
  }

  /**
   * Whether the animated pose is sampled and drawn every tick (default true). Off, the triggers, the root and the
   * graph still step ({@link Character.samples} stays current) but the clips aren't sampled and the ragdoll's bodies
   * stay where they were: for a character drawn some other way, such as a crowd's baked far agents. A ragdoll always
   * poses its motor targets, and turning this back on poses and draws the body at once.
   */
  get posed(): boolean {
    return this._posed
  }

  set posed(on: boolean) {
    const was = this._posed
    this._posed = on
    if (on && !was && this._mode === 'animated') {
      this.pose()
      this.draw()
    }
  }

  /** Every clip the graph plays now, with its phase, weight (summing to 1) and phase rate, into `out`. */
  samples(out: Sample[] = []): Sample[] {
    const { graph, clips } = this.options
    return graphSamples(this.rt, graph, clips, this.vars, out)
  }

  /**
   * Changes some settings. Variables in `vars` are written only where they differ from the previous `vars` option,
   * so passing the full options again (as a React wrapper does on every render) leaves the live ones alone.
   * @throws If the new graph or triggers are invalid; nothing changes then.
   */
  set(input: Partial<CharacterOptions>): this {
    const o = this.options
    const next = structuredClone(input)
    const changed = (k: 'graph' | 'triggers' | 'clips') =>
      next[k] !== undefined && JSON.stringify(next[k]) !== JSON.stringify(o[k])
    const graph = changed('graph')
    const triggers = changed('triggers')
    const appearance = next.appearance !== undefined && JSON.stringify(next.appearance) !== JSON.stringify(o.appearance)
    if (graph || triggers || changed('clips')) validate({ ...o, ...next })
    if (next.vars) for (const [k, v] of Object.entries(next.vars)) if (o.vars[k] !== v) this.vars[k] = v
    if (next.appearance) next.appearance = { ...o.appearance, ...next.appearance }
    Object.assign(o, next)
    if (appearance && this.owned) this.ragdoll.set({ appearance: o.appearance })
    if (graph) {
      if (!o.graph.states[this.rt.current.state]) this.rt = createRuntime(o.graph)
      else if (this.rt.previous && !o.graph.states[this.rt.previous.state]) this.rt.previous = null
    }
    if (triggers) this.memory = createMemory(o.triggers)
    return this
  }

  /** Sets every setting: the ones left out go back to {@link DEFAULT_CHARACTER}. */
  reset(input: Partial<CharacterOptions> = {}): this {
    return this.set({ ...DEFAULT_CHARACTER, ...input })
  }

  /** Writes a variable (`speed`, `turn`, or one of your own). */
  setParam(name: string, value: number): this {
    this.vars[name] = value
    return this
  }

  /** Puts the character at `position` (on the ground there), facing `heading`, animated and at rest. */
  place(position: Vector3, heading = this.heading): this {
    const g = this.height(position.x, position.z)
    this.position.set(position.x, Number.isFinite(g) ? g : position.y, position.z)
    this.heading = heading
    this.speed = this.vy = 0
    this.grounded = true
    this.peak = this.position.y
    this._mode = 'animated'
    this.ragdoll.sim.kinematic = true // an obstacle, not simulated, in a RagdollWorld
    this.getUp = 0
    this.hits.length = 0
    this.pose()
    this.draw()
    return this
  }

  /**
   * Reports a hit (or, without an impulse, a touch) on one body, for the `impact` and `contact` conditions of the next
   * tick. While the character is a ragdoll, or once a trigger makes it one, the impulse also pushes the body. The
   * physics reports its own contacts (the ground, colliders, other ragdolls in a `RagdollWorld`) the same way, so this
   * is for hits it does not simulate: a bullet, a spell, a scripted shove.
   * @throws If the body name is not one of the ragdoll's bodies.
   */
  hit(hit: Hit): this {
    const body = this.ragdoll.sim.bodies.find((b) => b.name === hit.body)
    if (!body) throw new Error(`threejs-character: no body "${hit.body}"`)
    const impulse = hit.impulse?.length() ?? 0
    const speed = hit.speed ?? (body.mass > 0 ? impulse / body.mass : 0)
    this.hits.push({
      event: { body: hit.body, impulse, speed, tag: hit.tag ?? '' },
      impulse: hit.impulse?.clone(),
      point: hit.point?.clone()
    })
    return this
  }

  /** Calls `fn` when an `emit` action fires `event`. Returns a function that stops it. */
  on(event: string, fn: (character: Character) => void): () => void {
    const set = this.listeners.get(event) ?? new Set()
    this.listeners.set(event, set.add(fn))
    return () => void set.delete(fn)
  }

  /**
   * Advances `dt` seconds in fixed ticks of `1 / ragdoll.options.physicsHz` (at most four per call, so a long frame
   * plays slower instead of piling up work), then draws.
   */
  update(dt = 1 / 60): void {
    const step = 1 / Math.max(1, this.ragdoll.options.physicsHz)
    this.accumulator = Math.min(this.accumulator + Math.max(0, dt), 4 * step)
    while (this.accumulator >= step) {
      this.step(step)
      this.accumulator -= step
    }
    if (this._mode === 'animated' && this._posed) this.draw()
  }

  /** Frees the ragdoll (unless it was passed in) and drops the listeners. */
  dispose(): void {
    if (this.owned) this.ragdoll.dispose()
    this.object.remove(this.ragdoll.object)
    this.listeners.clear()
  }

  /** One fixed tick: triggers, then the root and the graph (animated) or the physics (ragdoll). */
  private step(h: number) {
    const o = this.options
    // The physics' contact events since the last tick (this ragdoll's steps, or its world's) become hits.
    for (const e of this.ragdoll.sim.drainContacts())
      this.hits.push({ event: { body: e.body, impulse: e.magnitude, speed: e.speed, tag: e.tag } })
    const { fired, actions } = runTriggers(o.triggers, this.context(), this.memory, this.time)
    if (fired.length) this.lastTrigger = fired[0]
    for (const a of actions) this.apply(a)
    if (this._mode === 'ragdoll') {
      const sim = this.ragdoll.sim
      for (const { event, impulse, point } of this.hits) {
        const body = sim.bodies.find((b) => b.name === event.body)
        if (impulse && body) sim.applyImpulse(body.name, impulse, point ?? body.position)
      }
      this.advanceGraph(h)
      this.ragdoll.setTarget(this.anim)
      this.ragdoll.update(h)
      this.ragdollTime += h
      this.settledFor = sim.settled || this.ragdollTime >= o.maxRagdollTime ? this.settledFor + h : 0
      const p = sim.bodies[0].position
      const g = this.height(p.x, p.z)
      this.position.set(p.x, Number.isFinite(g) ? g : p.y, p.z)
    } else {
      this.steer(h)
      this.advanceGraph(h)
      if (this.getUp > 0) this.getUp = Math.max(0, this.getUp - h * this.getUpRate)
    }
    this.hits.length = 0
    this.time += h
    this.tick++
  }

  private context(): TriggerContext {
    const c = this.ctx
    c.state = this.rt.current.state
    c.timeInState = this.rt.current.time
    c.mode = this._mode
    c.ragdollTime = this._mode === 'ragdoll' ? this.ragdollTime : 0
    c.settledFor = this._mode === 'ragdoll' ? this.settledFor : 0
    c.fallHeight = this.grounded || this._mode === 'ragdoll' ? 0 : this.peak - this.position.y
    c.objects = this.objects
    c.seed = this.options.seed
    c.tick = this.tick
    this.hitEvents.length = this.hits.length
    for (let i = 0; i < this.hits.length; i++) this.hitEvents[i] = this.hits[i].event
    return c
  }

  private apply(a: Action) {
    const { graph, clips } = this.options
    if ('setState' in a) {
      if (graph.states[a.setState]) enterState(this.rt, graph, clips, a.setState, graph.crossfade)
    } else if ('ragdoll' in a) this.goRagdoll(a.ragdoll)
    else if ('motorStrength' in a) this.ragdoll.setStrength(a.motorStrength.curve, a.motorStrength.bones)
    else if ('getUp' in a) this.startGetUp(a.getUp)
    else if ('setVar' in a) this.vars[a.setVar.name] = a.setVar.value
    else if ('addVar' in a) this.vars[a.addVar.name] = (this.vars[a.addVar.name] ?? 0) + a.addVar.value
    else if ('emit' in a) for (const fn of this.listeners.get(a.emit) ?? []) fn(this)
  }

  /** Hands the body to physics in the pose it is drawn in, moving as the root was. */
  private goRagdoll({ mode, strength, target }: RagdollAction['ragdoll']) {
    const { graph, clips } = this.options
    this.ragdoll.setStrength(mode === 'limp' ? 'limp' : (strength ?? 'full'))
    if (target && graph.states[target] && target !== this.state)
      enterState(this.rt, graph, clips, target, graph.crossfade)
    if (this._mode === 'ragdoll') return
    if (!this._posed) this.pose()
    this.worldPose(_hips)
    _v.set(Math.sin(this.heading) * this.speed, this.vy, Math.cos(this.heading) * this.speed)
    this.ragdoll.place(_hips, IDENTITY, this.world, _v)
    this.ragdoll.sim.kinematic = false
    this._mode = 'ragdoll'
    this.ragdollTime = this.settledFor = 0
    this.getUp = 0
  }

  /**
   * Leaves ragdoll mode into a get-up state picked by how the body lies, its root under the hips and turned so the
   * clip's first frame lies the way the body does; the frozen ragdoll pose blends into the clip over `blend` seconds.
   */
  private startGetUp({ blend, back = 'getUpBack', front = 'getUpFront' }: GetUpAction['getUp']) {
    if (this._mode !== 'ragdoll') return
    const { graph, clips } = this.options
    const sim = this.ragdoll.sim
    this.frozen = sim.readPose(this.frozen.length === sim.bodies.length * 4 ? this.frozen : undefined)
    const name = lyingSide(this.frozen) === 'back' ? back : front
    const def = graph.states[name]
    if (!def) return
    const hips = sim.bodies[0].position
    const head = sim.bodies.find((b) => b.name === 'head') ?? sim.bodies[sim.bodies.length - 1]
    const pitch = (def.clip && clips[def.clip]?.keys[0]?.pitch) || 0
    this.frozenHips.copy(hips)
    this.place(hips, getUpHeading(head.position.x - hips.x, head.position.z - hips.z, pitch))
    enterState(this.rt, graph, clips, name, 0, 'none')
    this.pose()
    this.getUp = 1
    this.getUpRate = blend > 0 ? 1 / blend : Infinity
  }

  /** Moves the root by the `speed` and `turn` variables (scaled by the state), on the ground or falling. */
  private steer(h: number) {
    const o = this.options
    const def = o.graph.states[this.rt.current.state] ?? {}
    const want = (this.vars.speed ?? 0) * (def.speed ?? 1)
    const a = o.acceleration * h
    this.speed += Math.min(a, Math.max(-a, want - this.speed))
    const yawRate = (this.vars.turn ?? 0) * (def.turn ?? 1)
    this.heading += yawRate * h
    const p = this.position
    p.x += Math.sin(this.heading) * this.speed * h
    p.z += Math.cos(this.heading) * this.speed * h
    const g = this.height(p.x, p.z)
    const ground = Number.isFinite(g) ? g : p.y
    if (this.grounded && p.y - ground <= o.stepDown) {
      p.y = ground
      this.vy = 0
      this.peak = p.y
    } else {
      this.grounded = false
      this.vy += o.gravity * h
      p.y += this.vy * h
      this.peak = Math.max(this.peak, p.y)
      if (p.y <= ground) {
        p.y = this.peak = ground
        this.vy = 0
        this.grounded = true
      }
    }
    this.vars.velocity = this.speed
    this.vars.turnRate = Math.abs(yawRate)
    this.vars.grounded = this.grounded ? 1 : 0
  }

  private advanceGraph(h: number) {
    const { graph, clips } = this.options
    const ctx = this.context()
    stepGraph(this.rt, graph, clips, this.vars, h, (cond, cur) => {
      ctx.state = cur.state
      ctx.timeInState = cur.time
      return evaluate(cond, ctx)
    })
    if (this._posed || this._mode === 'ragdoll') this.pose()
  }

  /** Samples the graph into the animated pose and hips offset. */
  private pose() {
    const { graph, clips } = this.options
    const desc = this.ragdoll.sim.desc
    const n = desc.bodies.length * 4
    if (this.anim.length !== n) {
      this.rest = createPose(desc)
      this.anim = createPose(desc)
      this.world = createPose(desc)
      this.tmp = createPose(desc)
    }
    graphSamples(this.rt, graph, clips, this.vars, this.scratch)
    this.anim.set(this.rest)
    this.root.y = this.root.pitch = 0
    let total = 0
    for (const s of this.scratch) {
      sampleClip(clips[s.clip], s.phase, this.angles, this.sampleRoot)
      poseFromAngles(desc, this.angles, this.tmp)
      total += s.weight
      const w = total > 0 ? s.weight / total : 1
      blendPoses(this.anim, this.tmp, w, this.anim)
      this.root.y += (this.sampleRoot.y - this.root.y) * w
      this.root.pitch += (this.sampleRoot.pitch - this.root.pitch) * w
    }
  }

  /** The drawn pose in world space (heading and pitch on the animated pose, blended with the frozen ragdoll while getting up) and the hips position. */
  private worldPose(hips: Vector3) {
    const b = this.ragdoll.sim.desc.bodies[0]
    _q.setFromAxisAngle(UP, this.heading).multiply(_p.setFromAxisAngle(RIGHT, this.root.pitch * DEG))
    for (let i = 0; i < this.anim.length; i += 4) _p.fromArray(this.anim, i).premultiply(_q).toArray(this.world, i)
    hips.set(this.position.x, this.position.y + (b.a[1] + b.b[1]) / 2 + this.root.y, this.position.z)
    if (this.getUp > 0 && this.frozen.length === this.world.length) {
      const w = this.getUp * this.getUp * (3 - 2 * this.getUp)
      blendPoses(this.world, this.frozen, w, this.world)
      hips.lerp(this.frozenHips, w)
    }
  }

  private draw() {
    this.worldPose(_hips)
    this.ragdoll.place(_hips, IDENTITY, this.world)
  }
}

/** Throws if the graph, the clips and the triggers don't fit together. */
function validate({ graph, clips, triggers }: Pick<CharacterOptions, 'graph' | 'clips' | 'triggers'>) {
  const problems: string[] = []
  const states = Object.keys(graph.states)
  if (!graph.states[graph.initial]) problems.push(`initial state "${graph.initial}" does not exist`)
  for (const [name, s] of Object.entries(graph.states)) {
    for (const clip of [s.clip, ...(s.blend?.motions.map((c) => c[0]) ?? [])])
      if (clip !== undefined && !clips[clip]) problems.push(`state "${name}" plays no clip "${clip}"`)
  }
  for (const t of graph.transitions) {
    if (t.from !== '*' && !graph.states[t.from]) problems.push(`transition from no state "${t.from}"`)
    if (!graph.states[t.to]) problems.push(`transition to no state "${t.to}"`)
  }
  if (problems.length) throw new Error(`threejs-character: invalid graph\n  ${problems.join('\n  ')}`)
  validateTriggers(triggers, states)
  validateTriggers(
    graph.transitions.flatMap((t) => (t.when ? [{ name: `${t.from} → ${t.to}`, when: t.when, do: [] }] : [])),
    states
  )
}
