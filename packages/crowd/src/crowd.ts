import {
  CapsuleGeometry,
  Color,
  Group,
  InstancedMesh,
  Matrix4,
  MeshStandardNodeMaterial,
  Object3D,
  Vector3
} from 'three/webgpu'
import { createHeightSampler, type HeightFn, type Terrain } from 'threejs-heightfield'
import {
  CLIPS,
  Character,
  DEFAULT_CHARACTER,
  type CharacterOptions,
  type Sample,
  type Trigger
} from 'threejs-character'
import {
  CrowdHumanoidRenderer,
  DEFAULT_APPEARANCE,
  Ragdoll,
  RagdollWorld,
  createHumanoid,
  segmentParam,
  type ColliderSet,
  type CrowdRenderAgent
} from 'threejs-ragdoll'
import { BakedCrowd, bakeClips } from './baked.ts'
import { orcaVelocity, type OrcaAgent, type OrcaObstacle } from './orca.ts'
import { DEFAULT_CROWD, type CrowdOptions } from './options.ts'
import { findRoute, nearestNode, roadNode, type RoadNetwork } from './roads.ts'

/** Inputs of a {@link Crowd} that aren't JSON options. */
export interface CrowdDeps {
  /** The ground: a mesh or group (baked once) or an `(x, z) => y` height function. Default: flat ground at y = 0. */
  terrain?: Terrain
  /** Static colliders (props, tree trunks): the agents steer around them, and their ragdolls hit them. */
  colliders?: ColliderSet | null
  /** Streets to walk (a `threejs-city` road graph fits): agents spawn on them and route along them to random nodes. */
  roads?: RoadNetwork | null
  /** Where agents may spawn and wander (say, above the water and off the cliffs). Default: anywhere. */
  walkable?: (x: number, z: number) => boolean
  /** The camera: agents near it animate at full rate and carry the grass interactors. See {@link Crowd.camera}. */
  camera?: Object3D | null
}

/** A grass interactor (`threejs-grass` `Interactor`): an object whose position bends the blades within `radius`. */
export interface CrowdInteractor {
  object: Object3D
  radius: number
}

/** One member of a {@link Crowd}: a `threejs-character` with a goal. */
export class Agent {
  /** Its place in {@link Crowd.agents}. */
  readonly index: number
  /** The character: its graph, triggers, variables and ragdoll. */
  readonly character: Character
  /** Height in metres. */
  readonly height: number
  /** Preferred speed, m/s. */
  readonly speed: number
  /** Where it is heading now (the next road node, or a point in the area). */
  readonly goal = new Vector3()
  /** Road nodes still ahead, by id (empty without roads). */
  route: number[] = []
  /**
   * Far from the camera: drawn from baked clips on the GPU, its character stepping at `farHz` without posing its body
   * (no clip sampling on the CPU).
   */
  far = false
  /** @internal Skin, shirt, trousers and shoes, sRGB hex. */
  readonly look: number[] = []
  /** @internal Crowd time its character's state holds at (the end of its last tick), and its root height then. */
  t0 = 0
  y0 = 0
  /** @internal Vertical speed over its last tick, m/s. */
  vy = 0
  /** @internal Tick before which it stays near (after a hit or a ragdoll). */
  nearUntil = 0
  /** @internal Its own random stream (goals, routes, jitter), so agents don't depend on each other's draws. */
  readonly random: () => number
  /** @internal Seconds spent on the current goal. */
  goalTime = 0
  /** @internal The road node it last reached (−1: none). */
  node = -1

  constructor(index: number, character: Character, height: number, speed: number, random: () => number) {
    this.index = index
    this.character = character
    this.height = height
    this.speed = speed
    this.random = random
  }
}

const REFERENCE = createHumanoid()
const ARRIVE = 2
const RAGDOLL_RADIUS = 0.5
const SKIN = ['#f1c9a5', '#e0ac85', '#c68863', '#8d5a3b', '#5c3a24']
const SHIRT = ['#3f6fb5', '#c94f3d', '#e2b33c', '#4c9a5f', '#7d4fa8', '#e8e4da', '#2b2f36', '#d9774a', '#3aa6a0']
const PANTS = ['#2d3a55', '#3b3b3b', '#6b5a43', '#4a5a3a', '#1f2228', '#857b6c']
/** Which colour each body wears: skin, shirt, pants or shoes. */
const WEAR: Record<string, 0 | 1 | 2 | 3> = {
  hips: 2,
  spine: 1,
  chest: 1,
  neck: 0,
  head: 0,
  leftUpperArm: 1,
  rightUpperArm: 1,
  leftLowerArm: 0,
  rightLowerArm: 0,
  leftUpperLeg: 2,
  rightUpperLeg: 2,
  leftLowerLeg: 2,
  rightLowerLeg: 2,
  leftFoot: 3,
  rightFoot: 3
}
/** Colour slot (skin, shirt, trousers, shoes) of each body, in ragdoll order. */
const SLOT = REFERENCE.bodies.map((b) => WEAR[b.name] ?? 0)
const _m = new Matrix4()
const _s = new Vector3()
const _vel = new Vector3()
const _c = new Color()
const _p = new Vector3()
const _a = new Vector3()
const _b = new Vector3()
const _min = new Vector3()
const _max = new Vector3()
const _out = { x: 0, z: 0 }

/** A seeded random stream in [0, 1) (mulberry32). */
function random(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), a | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
/** Far agents tick once every this many ticks: the whole fraction of `physicsHz` nearest `farHz`. */
const everyOf = (o: CrowdOptions) => Math.max(1, Math.round(o.physicsHz / Math.max(1, o.farHz)))
const mix = (seed: number, i: number) => (Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(i + 1, 0xc2b2ae35)) >>> 0

/**
 * The triggers with the ragdoll cap: every trigger that would make the character a ragdoll also needs a free slot
 * (`ragdollSlots > 0`, a variable the crowd writes before each agent steps), unless it already is one.
 */
export function capTriggers(triggers: readonly Trigger[]): Trigger[] {
  return triggers.map((t) =>
    t.do.some((a) => 'ragdoll' in a)
      ? {
          ...t,
          when: { all: [t.when, { any: [{ var: { name: 'ragdollSlots', op: '>', value: 0 } }, { ragdoll: {} }] }] }
        }
      : t
  )
}

/**
 * A crowd of `threejs-character` agents on the terrain (or a road network). Each agent runs its own state machine and
 * triggers; the crowd spawns them from a seed, gives them goals (random points in the area, or routes along the
 * roads), steers them around each other and the props with ORCA, and steps their ragdolls together in one
 * `RagdollWorld`, so a knocked-down agent tumbles into the others and they feel it. At most `maxRagdolls` are
 * physical at once; a settled one gets up and runs on. Near agents draw in 15 instanced draw calls (one per body
 * part); agents beyond `lodDistance` from {@link Crowd.camera} draw in one GPU-animated instanced draw call from clips
 * baked into a float texture, stepping steering and state transitions at `farHz` without posing on the CPU.
 *
 * Deterministic: everything runs on a fixed tick, and the same options, camera path and hits give the same crowd.
 *
 * @example
 * ```ts
 * const crowd = new Crowd({ count: 150, radius: 40 }, { terrain: heightFn, colliders, camera })
 * scene.add(crowd.object)
 * renderer.setAnimationLoop(() => {
 *   crowd.update(clock.getDelta())
 *   renderer.render(scene, camera)
 * })
 * crowd.hitSphere(ball.position, 0.4, ball.velocity, 20) // knocks down whoever the ball touches
 * ```
 */
export class Crowd {
  /** Add this to the scene: the instanced body parts. */
  readonly object = new Group()
  /** Current settings. Change them with {@link Crowd.set} or {@link Crowd.reset}. */
  readonly options: CrowdOptions
  /** The agents, in spawn order. */
  agents: Agent[] = []
  /** The world their ragdolls collide in (with each other: a ragdoll hits the animated agents too). */
  readonly world = new RagdollWorld()
  /**
   * The camera whose world position, read every {@link Crowd.update}, picks each agent's tier (3D distance against
   * `lodDistance`) and the grass interactors. Swap it any time.
   */
  camera: Object3D | null
  /**
   * Where the camera was at the last update; with no {@link Crowd.camera}, set it by hand.
   * @deprecated Pass a `camera` instead.
   */
  readonly focus = new Vector3()
  /** Grass interactors on the agents nearest the camera; hand this list to a `threejs-grass` field. */
  readonly interactors: CrowdInteractor[] = []
  /** Seconds simulated. */
  time = 0
  /** Fixed ticks simulated. */
  tick = 0
  private readonly deps: CrowdDeps
  private readonly height: HeightFn
  private readonly material = new MeshStandardNodeMaterial({ roughness: 0.75, metalness: 0 })
  private meshes: InstancedMesh[] = []
  private baked: BakedCrowd | null = null
  /** Agent drawn in each slot of the near meshes (−1: none yet), so colours are written only when it changes. */
  private slots: number[] = []
  private readonly playing: Sample[] = []
  private humanoids: CrowdHumanoidRenderer | null = null
  private renderAgents: { index: number; height: number; bodies: CrowdRenderAgent['bodies'] }[] = []
  private farScratch: { position: Vector3; quaternion: import('three/webgpu').Quaternion }[][] = []
  private accumulator = 0
  private active = 0
  /** Far agents tick once every this many ticks. */
  private every = 1
  private readonly orca: OrcaAgent[] = []
  private readonly grid = new Map<number, number[]>()
  private readonly neighbors: OrcaAgent[] = []
  private readonly distances: number[] = []
  private readonly obstacles: OrcaObstacle[] = []
  private readonly ids: number[] = []
  private readonly order: number[] = []

  /**
   * @param input Settings; anything left out uses {@link DEFAULT_CROWD}.
   * @param deps The ground, the props, the roads and where agents may go.
   */
  constructor(input: Partial<CrowdOptions> = {}, deps: CrowdDeps = {}) {
    this.options = structuredClone({
      ...DEFAULT_CROWD,
      ...input,
      appearance: { ...DEFAULT_APPEARANCE, ...input.appearance }
    })
    this.deps = deps
    this.camera = deps.camera ?? null
    this.height = createHeightSampler(deps.terrain)
    this.object.name = 'Crowd'
    this.focus.set(this.options.center[0], 0, this.options.center[1])
    this.every = everyOf(this.options)
    this.spawn()
    this.setInteractors()
  }

  /** Agents that are ragdolls now. */
  get ragdolls(): number {
    return this.active
  }

  /**
   * Changes some settings. `seed`, `count`, `center`, `radius`, `heights` and `speeds` spawn the crowd again;
   * `character` and `ragdoll` go to every agent; the rest apply from the next tick.
   */
  set(input: Partial<CrowdOptions>): this {
    const o = this.options
    const next = structuredClone(input)
    const differs = (k: keyof CrowdOptions) => next[k] !== undefined && JSON.stringify(next[k]) !== JSON.stringify(o[k])
    const respawn = (['seed', 'count', 'center', 'radius', 'heights', 'speeds'] as const).some(differs)
    const appearance = differs('appearance')
    const character = differs('character')
    const ragdoll = differs('ragdoll') || differs('physicsHz') || differs('farHz')
    if (next.appearance) next.appearance = { ...o.appearance, ...next.appearance }
    Object.assign(o, next)
    this.every = everyOf(o)
    if (respawn) this.spawn()
    else {
      if (character) {
        for (const a of this.agents) a.character.reset(this.characterOptions(a.index))
        this.buildFar()
      }
      if (ragdoll) for (const a of this.agents) a.character.ragdoll.reset(this.ragdollOptions(a))
      if (appearance) {
        this.disposeMeshes()
        this.buildMeshes()
      }
    }
    this.setInteractors()
    return this
  }

  /** Sets every setting: the ones left out go back to {@link DEFAULT_CROWD}. */
  reset(input: Partial<CrowdOptions> = {}): this {
    return this.set({ ...DEFAULT_CROWD, ...input })
  }

  /**
   * Advances `dt` seconds in fixed ticks of `1 / physicsHz` (at most two per call, so a slow frame plays slower
   * instead of piling up work): steering, then every agent's triggers and animation (or ragdoll), then the physics;
   * then draws.
   */
  update(dt = 1 / 60): void {
    this.camera?.getWorldPosition(this.focus)
    const step = 1 / Math.max(1, this.options.physicsHz)
    this.accumulator = Math.min(this.accumulator + Math.max(0, dt), 2 * step)
    while (this.accumulator >= step) {
      this.step(step)
      this.accumulator -= step
    }
    this.draw()
  }

  /**
   * Hits every agent a sphere touches (a thrown ball, a boulder, a blast) on the body it touches, as
   * `character.hit` with an impulse of `velocity × mass` and the sphere's speed, tagged `tag`: its triggers decide
   * (the default ones knock it down from 10 m/s, or stagger it). Agents in `skip` are left out, and the ones hit are
   * added to it, so a projectile checked every frame hits each agent once.
   * @returns The agents hit.
   */
  hitSphere(
    center: Vector3,
    radius: number,
    velocity: Vector3,
    mass: number,
    tag = 'projectile',
    skip?: Set<Agent>
  ): Agent[] {
    const hit: Agent[] = []
    const reach = radius + 2.5
    for (const a of this.agents) {
      if (skip?.has(a)) continue
      const root = a.character.position
      if (Math.abs(root.x - center.x) > reach || Math.abs(root.z - center.z) > reach) continue
      // A far agent's bodies aren't posed on the CPU: pose them where it stands, for the test only.
      if (a.far) {
        a.character.posed = true
        a.character.posed = false
      }
      for (const body of a.character.ragdoll.sim.bodies) {
        _p.set(0, body.halfHeight, 0).applyQuaternion(body.quaternion)
        _a.copy(body.position).sub(_p)
        _b.copy(body.position).add(_p)
        _p.copy(_a).lerp(_b, segmentParam(center, _a, _b))
        const d = _p.distanceTo(center)
        if (d > radius + body.radius) continue
        const n = _a.subVectors(center, _p).divideScalar(d || 1)
        a.character.hit({
          body: body.name,
          impulse: velocity.clone().multiplyScalar(mass),
          point: _p.clone().addScaledVector(n, body.radius),
          speed: velocity.length(),
          tag
        })
        hit.push(a)
        skip?.add(a)
        a.nearUntil = this.tick + this.options.physicsHz // its reaction plays on the CPU
        break
      }
    }
    return hit
  }

  /** Frees the GPU resources and the agents' ragdolls. */
  dispose(): void {
    this.clear()
    this.material.dispose()
  }

  /** Removes every agent and its meshes. */
  private clear() {
    for (const a of this.agents) {
      this.world.remove(a.character.ragdoll.sim)
      a.character.dispose()
      a.character.ragdoll.dispose()
    }
    this.agents = []
    this.renderAgents = []
    this.disposeMeshes()
    this.active = 0
  }

  /** Frees the active instanced meshes (skinned humanoids or debug capsules). */
  private disposeMeshes() {
    if (this.humanoids) {
      this.object.remove(this.humanoids.object)
      this.humanoids.dispose()
      this.humanoids = null
    }
    for (const m of this.meshes) {
      this.object.remove(m)
      m.dispose()
      m.geometry.dispose()
    }
    this.meshes = []
    this.slots = []
    this.farScratch = []
    if (this.baked) {
      this.object.remove(this.baked.mesh)
      this.baked.dispose()
      this.baked = null
    }
    this.active = 0
  }

  private characterOptions(i: number): Partial<CharacterOptions> {
    const c = this.options.character
    return {
      ...c,
      seed: mix(this.options.seed, i) % 1000003,
      vars: { ...(c.vars ?? DEFAULT_CHARACTER.vars), speed: 0, turn: 0 },
      triggers: capTriggers(c.triggers ?? DEFAULT_CHARACTER.triggers)
    }
  }

  private ragdollOptions(a: { height: number; far: boolean }) {
    const o = this.options
    return { ...o.ragdoll, height: a.height, physicsHz: a.far ? o.physicsHz / this.every : o.physicsHz }
  }

  /** Spawns the agents and builds their meshes. */
  private spawn() {
    this.clear()
    const o = this.options
    const pick = random(o.seed)
    const roads = this.deps.roads
    const placed: Vector3[] = []
    const gap = 2 * o.agentRadius + 0.2
    for (let i = 0; i < Math.max(0, Math.round(o.count)); i++) {
      const own = random(mix(o.seed, i))
      const height = o.heights[0] + (o.heights[1] - o.heights[0]) * own()
      const speed = o.speeds[0] + (o.speeds[1] - o.speeds[0]) * own()
      // Rejection sampling from the crowd's stream: inside the area (or on a street), walkable, clear of the props
      // and of the agents placed so far; the last try is kept if none fits.
      const at = new Vector3()
      let node = -1
      for (let tries = 0; tries < 60; tries++) {
        node = roads?.edges.length ? this.onRoad(pick, at) : -1
        if (!roads?.edges.length) this.inArea(pick, at)
        if (this.clear2(at, gap, placed)) break
      }
      placed.push(at)
      const ragdoll = new Ragdoll(this.ragdollOptions({ height, far: false }), {
        terrain: this.deps.terrain,
        colliders: this.deps.colliders,
        headless: true
      })
      const character = new Character(this.characterOptions(i), { terrain: this.deps.terrain, ragdoll })
      const agent = new Agent(i, character, height, speed, own)
      agent.node = node
      character.place(at, own() * Math.PI * 2)
      this.world.add(ragdoll.sim)
      this.newGoal(agent)
      this.agents.push(agent)
    }
    this.buildMeshes()
  }

  /** A random point in the area into `out`. */
  private inArea(pick: () => number, out: Vector3) {
    const o = this.options
    const r = o.radius * Math.sqrt(pick())
    const a = pick() * Math.PI * 2
    out.set(o.center[0] + Math.cos(a) * r, 0, o.center[1] + Math.sin(a) * r)
  }

  /** A random point on a random street into `out`; returns the node it walks to first. */
  private onRoad(pick: () => number, out: Vector3): number {
    const { edges } = this.deps.roads!
    const e = edges[Math.floor(pick() * edges.length)]
    const a = roadNode(this.deps.roads!, e.a)!
    const b = roadNode(this.deps.roads!, e.b)!
    const t = pick()
    const side = (pick() - 0.5) * 2
    const len = Math.hypot(b.x - a.x, b.z - a.z) || 1
    out.set(a.x + (b.x - a.x) * t - ((b.z - a.z) / len) * side, 0, a.z + (b.z - a.z) * t + ((b.x - a.x) / len) * side)
    return pick() < 0.5 ? e.a : e.b
  }

  /** Whether an agent fits at `p`: walkable, clear of the props, and `gap` from the agents in `placed`. */
  private clear2(p: Vector3, gap: number, placed: Vector3[]) {
    if (this.deps.walkable && !this.deps.walkable(p.x, p.z)) return false
    for (const q of placed) if ((p.x - q.x) ** 2 + (p.z - q.z) ** 2 < gap * gap) return false
    const colliders = this.deps.colliders
    if (!colliders) return true
    const g = this.ground(p.x, p.z)
    const r = this.options.agentRadius
    _min.set(p.x - r, g, p.z - r)
    _max.set(p.x + r, g + 1.9, p.z + r)
    this.ids.length = 0
    for (const id of colliders.query(_min, _max, this.ids)) {
      const shape = colliders.shape(id)!
      for (const y of [0.3, 1, 1.6]) if (shape.distance(_p.set(p.x, g + y, p.z), _a) < r) return false
    }
    return true
  }

  private ground(x: number, z: number) {
    const g = this.height(x, z)
    return Number.isFinite(g) ? g : 0
  }

  /** Picks the agent's next goal: the next node of its route (a new route at the end), or a point in the area. */
  private newGoal(a: Agent) {
    a.goalTime = 0
    const roads = this.deps.roads
    if (roads?.edges.length) {
      if (!a.route.length) {
        const from = a.node >= 0 ? a.node : nearestNode(roads, a.character.position.x, a.character.position.z)
        const to = roads.nodes[Math.floor(a.random() * roads.nodes.length)].id
        a.route = findRoute(roads, from, to)
        if (a.node < 0 || !a.route.length || a.route[0] !== from) a.route.unshift(from)
      }
      const id = a.route[0]
      const n = roadNode(roads, id)!
      a.goal.set(n.x, 0, n.z)
      return
    }
    for (let tries = 0; tries < 20; tries++) {
      this.inArea(a.random, a.goal)
      if (!this.deps.walkable || this.deps.walkable(a.goal.x, a.goal.z)) break
    }
  }

  /** One fixed tick. */
  private step(h: number) {
    const o = this.options
    this.lod()
    this.steer(h)
    for (const a of this.agents) {
      // A far agent ticks once every `every` ticks, its turn staggered by its index so the work spreads evenly.
      if (!this.due(a)) continue
      const c = a.character
      const was = c.mode
      c.vars.ragdollSlots = Math.max(0, o.maxRagdolls - this.active)
      c.update(a.far ? h * this.every : h)
      if (c.mode !== was) this.active += c.mode === 'ragdoll' ? 1 : -1
      const t = this.time + h
      a.vy = t > a.t0 ? (c.position.y - a.y0) / (t - a.t0) : 0
      a.t0 = t
      a.y0 = c.position.y
      // Knocked down (or off a ledge) while far: near at once, so the ragdoll steps in the world.
      if (a.far) c.mode === 'animated' ? this.writeFar(a) : this.setFar(a, false)
    }
    this.world.step(h)
    this.time += h
    this.tick++
  }

  /** Whether the agent steps this tick (near ones every tick, far ones every `every`th). */
  private due(a: Agent) {
    return !a.far || (this.tick + a.index) % this.every === 0
  }

  /**
   * Agents beyond `lodDistance` (animated, and not hit or a ragdoll in the last second) go far; 10% hysteresis so they
   * don't flip at the edge. An agent changes tier only on the tick after its far tick: a far tick steps `every` ticks
   * at once, so then its clock is the crowd's, and the far instance and the CPU pose show the same moment.
   */
  private lod() {
    const o = this.options
    for (const a of this.agents) {
      const c = a.character
      // Getting up blends the ragdoll's last pose on the CPU, so it stays near a second after.
      if (c.mode !== 'animated') a.nearUntil = this.tick + o.physicsHz
      if ((this.tick + a.index + this.every - 1) % this.every !== 0) continue
      const d = c.position.distanceTo(this.focus)
      const far =
        c.mode === 'animated' &&
        this.tick >= a.nearUntil &&
        (a.far ? d > o.lodDistance * 0.95 : d > o.lodDistance * 1.05)
      if (far !== a.far) this.setFar(a, far)
    }
  }

  /**
   * Moves an agent between the tiers. Far, its character steps at `physicsHz / every` (the whole fraction of
   * `physicsHz` nearest `farHz`) without posing, out of the ragdoll world, drawn by the baked instance from the
   * graph's clips and phases; near, it poses at once from the same graph, so the phase carries over both ways.
   */
  private setFar(a: Agent, far: boolean) {
    const o = this.options
    const c = a.character
    a.far = far
    c.ragdoll.set({ physicsHz: far ? o.physicsHz / this.every : o.physicsHz })
    c.posed = !far
    if (far) {
      this.world.remove(c.ragdoll.sim)
      this.writeFar(a)
    } else {
      this.world.add(c.ragdoll.sim)
      this.baked?.hide(a.index)
    }
  }

  /** Writes a far agent's instance: its root, motion and clips as of its last tick, for the shader to play on. */
  private writeFar(a: Agent) {
    const c = a.character
    const v = c.vars.velocity ?? 0
    const turn = (c.vars.turn ?? 0) * (c.options.graph.states[c.state]?.turn ?? 1)
    _vel.set(Math.sin(c.heading) * v, a.vy, Math.cos(c.heading) * v)
    this.baked?.write(a.index, c.position, c.heading, _vel, turn, a.t0, a.height / 1.75, c.samples(this.playing))
  }

  /** ORCA: each animated agent's velocity toward its goal, clear of its neighbours and the props, as `speed` and `turn`. */
  private steer(h: number) {
    const o = this.options
    const cell = Math.max(0.5, o.neighborDistance)
    const key = (x: number, z: number) => (Math.floor(x / cell) + 0x8000) * 0x10000 + (Math.floor(z / cell) + 0x8000)
    // The agents as ORCA sees them, bucketed in a grid of neighbourDistance cells.
    for (const list of this.grid.values()) list.length = 0
    this.agents.forEach((a, i) => {
      const c = a.character
      const s = (this.orca[i] ??= { x: 0, z: 0, vx: 0, vz: 0, px: 0, pz: 0, radius: 0, maxSpeed: 0 })
      const ragdoll = c.mode === 'ragdoll'
      const p = ragdoll ? c.ragdoll.sim.bodies[0].position : c.position
      const v = ragdoll ? 0 : (c.vars.velocity ?? 0)
      s.x = p.x
      s.z = p.z
      s.vx = Math.sin(c.heading) * v
      s.vz = Math.cos(c.heading) * v
      s.radius = ragdoll ? RAGDOLL_RADIUS : o.agentRadius
      s.maxSpeed = a.speed
      const k = key(p.x, p.z)
      const list = this.grid.get(k)
      if (list) list.push(i)
      else this.grid.set(k, [i])
    })
    const nd2 = o.neighborDistance * o.neighborDistance
    const colliders = this.deps.colliders
    for (const a of this.agents) {
      const c = a.character
      if (c.mode === 'ragdoll' || !this.due(a)) continue
      const self = this.orca[a.index]
      // Goal: the next one when it arrives (or takes far too long to).
      a.goalTime += a.far ? h * this.every : h
      let dx = a.goal.x - self.x
      let dz = a.goal.z - self.z
      let dist = Math.hypot(dx, dz)
      if (dist < ARRIVE || a.goalTime > 10 + (3 * dist) / a.speed) {
        if (a.route.length) a.node = a.route.shift()!
        this.newGoal(a)
        dx = a.goal.x - self.x
        dz = a.goal.z - self.z
        dist = Math.hypot(dx, dz)
      }
      // Preferred velocity with a sliver of seeded jitter: exactly symmetric encounters deadlock ORCA.
      const jitter = a.random() * Math.PI * 2
      self.px = (dx / (dist || 1)) * a.speed + Math.cos(jitter) * 0.02
      self.pz = (dz / (dist || 1)) * a.speed + Math.sin(jitter) * 0.02
      // The nearest maxNeighbors animated agents within reach; ragdolls are obstacles.
      this.neighbors.length = this.distances.length = this.obstacles.length = 0
      const cx = Math.floor(self.x / cell)
      const cz = Math.floor(self.z / cell)
      for (let ix = cx - 1; ix <= cx + 1; ix++)
        for (let iz = cz - 1; iz <= cz + 1; iz++) {
          const list = this.grid.get((ix + 0x8000) * 0x10000 + (iz + 0x8000))
          if (!list) continue
          for (const j of list) {
            if (j === a.index) continue
            const other = this.orca[j]
            const d2 = (other.x - self.x) ** 2 + (other.z - self.z) ** 2
            if (d2 > nd2) continue
            if (this.agents[j].character.mode === 'ragdoll') {
              this.obstacles.push(other)
              continue
            }
            let at = this.neighbors.length
            while (at > 0 && this.distances[at - 1] > d2) at--
            if (at >= o.maxNeighbors) continue
            this.neighbors.splice(at, 0, other)
            this.distances.splice(at, 0, d2)
            if (this.neighbors.length > o.maxNeighbors) {
              this.neighbors.length = o.maxNeighbors
              this.distances.length = o.maxNeighbors
            }
          }
        }
      if (colliders) this.propObstacles(colliders, self, c.position.y)
      orcaVelocity(self, this.neighbors, this.obstacles, o.timeHorizon, h, _out)
      // Turn toward the new velocity; slow down while facing away from it.
      const speed = Math.hypot(_out.x, _out.z)
      let err = speed > 1e-3 ? Math.atan2(_out.x, _out.z) - c.heading : 0
      err -= Math.round(err / (2 * Math.PI)) * 2 * Math.PI
      c.vars.turn = Math.max(-o.maxTurn, Math.min(o.maxTurn, err * 6))
      c.vars.speed = speed * Math.max(0, Math.cos(err))
    }
  }

  /** The props near an agent as ORCA obstacles: spheres and trunks as circles, boxes by their closest point. */
  private propObstacles(colliders: ColliderSet, self: OrcaAgent, g: number) {
    const nd = this.options.neighborDistance
    _min.set(self.x - nd, g, self.z - nd)
    _max.set(self.x + nd, g + 1.9, self.z + nd)
    this.ids.length = 0
    for (const id of colliders.query(_min, _max, this.ids)) {
      const s = colliders.shape(id)!
      _p.set(self.x, g + 1, self.z)
      if (s.kind === 2) {
        // A box: its closest point at hip height, as a point obstacle.
        const d = s.distance(_p, _a)
        if (d > nd) continue
        _p.addScaledVector(_a, -d)
        this.obstacles.push({ x: _p.x, z: _p.z, radius: 0 })
        continue
      }
      _p.copy(s.a).lerp(s.b, segmentParam(_p, s.a, s.b))
      this.obstacles.push({ x: _p.x, z: _p.z, radius: s.radius })
    }
  }

  /**
   * Builds either GPU-skinned instanced humanoids or the 15 debug capsule InstancedMeshes, plus the far tier's
   * baked clip store (`BakedCrowd`).
   */
  private buildMeshes() {
    const n = this.agents.length
    if (this.options.appearance.outfit !== 'capsules') {
      this.humanoids = new CrowdHumanoidRenderer(n, this.options.seed, this.options.appearance)
      this.object.add(this.humanoids.object)
      this.farScratch = this.agents.map((a) =>
        a.character.ragdoll.sim.bodies.map((b) => ({
          position: b.position.clone(),
          quaternion: b.quaternion.clone()
        }))
      )
      this.renderAgents = this.agents.map((a) => ({
        index: a.index,
        height: a.height,
        bodies: a.character.ragdoll.sim.bodies
      }))
      this.buildFar()
      if (this.baked) this.baked.mesh.visible = false
      return
    }
    this.meshes = REFERENCE.bodies.map((body) => {
      const half = Math.hypot(body.b[0] - body.a[0], body.b[1] - body.a[1], body.b[2] - body.a[2]) / 2
      const mesh = new InstancedMesh(new CapsuleGeometry(body.radius, 2 * half, 3, 10), this.material, Math.max(1, n))
      mesh.name = `Crowd.${body.name}`
      mesh.count = 0
      mesh.setColorAt(0, _c.set(1, 1, 1))
      mesh.castShadow = true
      mesh.receiveShadow = true
      mesh.frustumCulled = false // the agents spread over the area; the instance bounds would go stale as they move
      this.object.add(mesh)
      return mesh
    })
    this.slots = new Array(n).fill(-1)
    for (const a of this.agents) {
      const r = random(mix(this.options.seed ^ 0x51ed, a.index))
      const wear = [SKIN, SHIRT, PANTS, PANTS].map((palette) => palette[Math.floor(r() * palette.length)])
      wear[3] = r() < 0.5 ? '#1c1c1f' : '#6b4a32'
      a.look.length = 0
      a.look.push(...wear.map((hex) => parseInt(hex.slice(1), 16)))
    }
    this.buildFar()
  }

  /** The far tier's mesh, baked from the agents' clips and blend trees (again when the character options change). */
  private buildFar() {
    if (this.baked) {
      this.object.remove(this.baked.mesh)
      this.baked.dispose()
    }
    const c = this.options.character
    this.baked = new BakedCrowd(
      bakeClips(c.clips ?? CLIPS, c.graph ?? DEFAULT_CHARACTER.graph),
      this.agents.length,
      REFERENCE.bodies.map((b, k) => ({
        radius: b.radius,
        length: Math.hypot(b.b[0] - b.a[0], b.b[1] - b.a[1], b.b[2] - b.a[2]),
        wear: SLOT[k]
      }))
    )
    if (!this.humanoids) this.object.add(this.baked.mesh)
    for (const a of this.agents) {
      this.baked.setLook(a.index, a.look)
      if (a.far) this.writeFar(a)
    }
    this.draw()
  }

  /**
   * Writes the near agents' bodies into the active renderer, plays the far instances on to the
   * current time, and moves the grass interactors.
   */
  private draw() {
    if (this.humanoids) {
      for (let idx = 0; idx < this.agents.length; idx++) {
        const a = this.agents[idx]
        if (a.far && this.baked) {
          const scratch = this.farScratch[idx]
          for (let b = 0; b < scratch.length; b++) {
            this.baked.body(a.index, b, this.time, scratch[b].position, scratch[b].quaternion)
          }
          this.renderAgents[idx].bodies = scratch
        } else {
          this.renderAgents[idx].bodies = a.character.ragdoll.sim.bodies
        }
      }
      this.humanoids.update(this.renderAgents)
      if (this.baked) {
        this.baked.time.value = this.time
        this.baked.commit()
      }
    } else {
      let n = 0
      let recolor = false
      for (const a of this.agents) {
        if (a.far) continue
        const k = a.height / 1.75
        _s.set(k, k, k)
        const bodies = a.character.ragdoll.sim.bodies
        const fresh = this.slots[n] !== a.index
        this.slots[n] = a.index
        recolor ||= fresh
        for (let i = 0; i < bodies.length; i++) {
          this.meshes[i].setMatrixAt(n, _m.compose(bodies[i].position, bodies[i].quaternion, _s))
          if (fresh) this.meshes[i].setColorAt(n, _c.setHex(a.look[SLOT[i]]))
        }
        n++
      }
      for (const m of this.meshes) {
        m.count = n
        m.instanceMatrix.needsUpdate = true
        if (recolor) m.instanceColor!.needsUpdate = true
      }
      if (this.baked) {
        this.baked.time.value = this.time // the near tier shows the last tick too
        this.baked.commit()
      }
    }
    const k = this.interactors.length
    if (!k) return
    // Interactors: the agents nearest the camera (ties by index), at their root or their pelvis while ragdolls.
    const order = this.order
    const d = this.distances
    order.length = d.length = 0
    for (let i = 0; i < this.agents.length; i++) {
      const di = this.agents[i].character.position.distanceToSquared(this.focus)
      let at = order.length
      while (at > 0 && d[at - 1] > di) at--
      if (at >= k) continue
      order.splice(at, 0, i)
      d.splice(at, 0, di)
      if (order.length > k) order.length = d.length = k
    }
    this.interactors.forEach((it, i) => {
      const a = this.agents[order[i]]
      if (!a) {
        it.object.position.set(0, -1e5, 0)
        return
      }
      it.object.position.copy(
        a.character.mode === 'ragdoll' ? a.character.ragdoll.sim.bodies[0].position : a.character.position
      )
      it.radius = this.options.interactorRadius
    })
  }

  /** Grows or shrinks the interactor list to `interactors`. */
  private setInteractors() {
    const n = Math.max(0, Math.round(this.options.interactors))
    while (this.interactors.length > n) this.interactors.pop()
    while (this.interactors.length < n)
      this.interactors.push({ object: new Object3D(), radius: this.options.interactorRadius })
    this.draw()
  }
}
