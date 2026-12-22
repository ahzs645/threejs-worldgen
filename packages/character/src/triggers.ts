import type { StrengthCurve, StrengthPreset } from 'threejs-ragdoll'

/** A comparison for {@link VarCondition}. */
export type Compare = '<' | '<=' | '>' | '>=' | '==' | '!='

/** `impact`: a hit this tick at least this hard, on these bodies, from something with this tag. */
export interface ImpactCondition {
  impact: {
    /** Smallest impulse in N·s (the hit's momentum change). */
    minImpulse?: number
    /** Smallest speed of the hit in m/s (how fast the thing that hit was moving relative to the body). */
    minSpeed?: number
    /** Only hits on these bodies (canonical bone names such as `chest`); default any. */
    bones?: string[]
    /** Only hits from things with this tag; default any. */
    tag?: string
  }
}

/** `contact`: anything with the tag touched these bodies this tick, however lightly. */
export interface ContactCondition {
  contact: {
    /** Only contacts from things with this tag; default any. */
    tag?: string
    /** Only contacts on these bodies; default any. */
    bones?: string[]
  }
}

/** `fall`: airborne, and dropped this far below the highest point since leaving the ground. */
export interface FallCondition {
  fall: {
    /** Metres. */
    minHeight: number
  }
}

/** `slope`: the ground under the character is at least this steep. */
export interface SlopeCondition {
  slope: {
    /** Degrees. */
    minDeg: number
  }
}

/** `near`: an object with the tag is within the radius (see {@link TriggerContext.objects}). */
export interface NearCondition {
  near: {
    /** Tag of the objects to look for. */
    tag: string
    /** Metres. */
    radius: number
  }
}

/** `timeInState`: seconds since the current state started, within `[min, max]`. */
export interface TimeInStateCondition {
  timeInState: {
    /** Seconds; default 0. */
    min?: number
    /** Seconds; default no limit. */
    max?: number
  }
}

/** `state`: the current state is one of these. */
export interface StateCondition {
  /** State names. */
  state: string[]
}

/** `ragdoll`: in ragdoll mode; with `settled`, at rest (or not), for at least `minTime`. */
export interface RagdollCondition {
  ragdoll: {
    /** `true`: only while at rest; `false`: only while still moving; left out: either. */
    settled?: boolean
    /** Seconds settled (with `settled: true`) or in ragdoll mode (otherwise); default 0. */
    minTime?: number
  }
}

/** `var`: compares a character variable (`health`, `speed`, any of your own; unset reads 0) with a number. */
export interface VarCondition {
  var: {
    /** Variable name. */
    name: string
    /** Comparison. */
    op: Compare
    /** Right-hand side. */
    value: number
  }
}

/** `chance`: true with this probability, from a seeded draw per trigger and tick (see {@link chance}). */
export interface ChanceCondition {
  /** 0 to 1. */
  chance: number
}

/** `all`: every condition holds (true when empty). */
export interface AllCondition {
  /** The conditions. */
  all: Condition[]
}

/** `any`: at least one condition holds (false when empty). */
export interface AnyCondition {
  /** The conditions. */
  any: Condition[]
}

/** `not`: the condition does not hold. */
export interface NotCondition {
  /** The condition. */
  not: Condition
}

/** A condition of a {@link Trigger} or a state transition: an object with exactly one of these keys. */
export type Condition =
  | ImpactCondition
  | ContactCondition
  | FallCondition
  | SlopeCondition
  | NearCondition
  | TimeInStateCondition
  | StateCondition
  | RagdollCondition
  | VarCondition
  | ChanceCondition
  | AllCondition
  | AnyCondition
  | NotCondition

/** `setState`: change state with the graph's crossfade, whatever the transitions say. While ragdolled, the motors chase the new state. */
export interface SetStateAction {
  /** State name. */
  setState: string
}

/** `ragdoll`: hand the character to physics, keeping its pose and momentum. */
export interface RagdollAction {
  ragdoll: {
    /** `powered`: the motors chase the current (or `target`) state's pose; `limp`: motors off. */
    mode: 'powered' | 'limp'
    /** Motor strength: a constant, a curve or a preset name (`threejs-ragdoll` `STRENGTH_PRESETS`); default `full`. */
    strength?: number | StrengthPreset | StrengthCurve
    /** State whose pose the motors chase from now on; default the current state. */
    target?: string
  }
}

/** `motorStrength`: a new strength curve on some bodies (all by default), from now on. */
export interface MotorStrengthAction {
  motorStrength: {
    /** A constant, a curve or a preset name. */
    curve: number | StrengthPreset | StrengthCurve
    /** Bodies whose joint to their parent takes the curve; default all. */
    bones?: string[]
  }
}

/** `getUp`: from ragdoll mode, play a get-up state chosen by how the body lies, blending from the ragdoll's pose. */
export interface GetUpAction {
  getUp: {
    /** Seconds to blend from the ragdoll's last pose into the get-up clip. */
    blend: number
    /** State to play lying face up; default `getUpBack`. */
    back?: string
    /** State to play lying face down; default `getUpFront`. */
    front?: string
  }
}

/** `setVar`: writes a variable. */
export interface SetVarAction {
  setVar: {
    /** Variable name. */
    name: string
    /** New value. */
    value: number
  }
}

/** `addVar`: adds to a variable (unset reads 0). */
export interface AddVarAction {
  addVar: {
    /** Variable name. */
    name: string
    /** Amount to add (negative subtracts). */
    value: number
  }
}

/** `emit`: calls the character's `on(name)` listeners. */
export interface EmitAction {
  /** Event name. */
  emit: string
}

/** What a {@link Trigger} does when it fires: an object with exactly one of these keys. */
export type Action =
  | SetStateAction
  | RagdollAction
  | MotorStrengthAction
  | GetUpAction
  | SetVarAction
  | AddVarAction
  | EmitAction

/**
 * A rule, as plain JSON: when its condition holds (and it is not cooling down or spent), its actions run, in order.
 * Triggers are evaluated once per fixed tick, by priority (highest first), then list order. Of several triggers firing
 * in one tick, only the first one that changes state (`setState`, `ragdoll`, `getUp`) gets to; variables and events
 * from all of them still apply.
 */
export interface Trigger {
  /** Name, for debugging and `lastTrigger`. */
  name: string
  /** Condition. */
  when: Condition
  /** Actions. */
  do: Action[]
  /** Higher fires first and wins state changes; default 0. */
  priority?: number
  /** Seconds after firing before it may fire again; default 0. */
  cooldown?: number
  /** Fire at most once; default false. */
  once?: boolean
}

/** One hit on the character this tick, as the trigger conditions see it. */
export interface HitEvent {
  /** Body that was hit (canonical bone name). */
  body: string
  /** Impulse magnitude in N·s. */
  impulse: number
  /** Speed of the hit in m/s. */
  speed: number
  /** Tag of what hit it (`''` for none). */
  tag: string
}

/** Something a `near` condition can find: a tagged point in the world. */
export interface TaggedObject {
  /** Tag (`fire`, `downed`, …). */
  tag: string
  /** Position, world space. */
  position: { x: number; y: number; z: number } | [number, number, number]
}

/** Everything the conditions read, gathered once per tick. */
export interface TriggerContext {
  /** Character variables. */
  vars: Record<string, number>
  /** Current state. */
  state: string
  /** Seconds in the current state. */
  timeInState: number
  /** Whether the character is animated or a ragdoll. */
  mode: 'animated' | 'ragdoll'
  /** Seconds in ragdoll mode (0 when animated). */
  ragdollTime: number
  /** Seconds the ragdoll has been at rest (0 when moving or animated). */
  settledFor: number
  /** Metres dropped below the highest point while airborne (0 on the ground). */
  fallHeight: number
  /** Ground slope under the character, degrees. */
  slope: number
  /** Character root, world space. */
  position: { x: number; y: number; z: number }
  /** Tagged objects for `near`. */
  objects: readonly TaggedObject[]
  /** Hits and contacts since the last tick. */
  hits: readonly HitEvent[]
  /** Seed of the `chance` draws. */
  seed: number
  /** Tick number, for the `chance` draws. */
  tick: number
}

const CONDITIONS = new Set([
  'impact',
  'contact',
  'fall',
  'slope',
  'near',
  'timeInState',
  'state',
  'ragdoll',
  'var',
  'chance',
  'all',
  'any',
  'not'
])
const ACTIONS = new Set(['setState', 'ragdoll', 'motorStrength', 'getUp', 'setVar', 'addVar', 'emit'])
/** Actions only the winning trigger of a tick may run. */
const EXCLUSIVE = new Set(['setState', 'ragdoll', 'getUp'])

/** The one key of a condition or action. */
const keyOf = (o: object) => Object.keys(o)[0]

/**
 * A seeded uniform draw in [0, 1) from integers only (`Math.imul` and shifts: the same on every JS engine), for the
 * `chance` condition: `seed`, the trigger (and condition) `key` and the `tick`.
 */
export function chance(seed: number, key: number, tick: number): number {
  let h = Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(key | 0, 0x85ebca77) ^ Math.imul(tick | 0, 0xc2b2ae3d)
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

function compare(a: number, op: Compare, b: number): boolean {
  switch (op) {
    case '<':
      return a < b
    case '<=':
      return a <= b
    case '>':
      return a > b
    case '>=':
      return a >= b
    case '==':
      return a === b
    case '!=':
      return a !== b
  }
}

const matches = (h: HitEvent, bones?: string[], tag?: string) =>
  (!bones || bones.includes(h.body)) && (tag === undefined || tag === '' || h.tag === tag)

/**
 * Whether `cond` holds in `ctx`. `key` seeds its `chance` draws; each nested condition gets its own key from its
 * place in the tree, so two `chance` conditions in one rule draw independently.
 */
export function evaluate(cond: Condition, ctx: TriggerContext, key = 0): boolean {
  if ('impact' in cond) {
    if (ctx.hits.length === 0) return false
    const { minImpulse = 0, minSpeed = 0, bones, tag } = cond.impact
    for (let i = 0; i < ctx.hits.length; i++) {
      const h = ctx.hits[i]
      if (matches(h, bones, tag) && h.impulse >= minImpulse && h.speed >= minSpeed) return true
    }
    return false
  }
  if ('contact' in cond) {
    if (ctx.hits.length === 0) return false
    const { bones, tag } = cond.contact
    for (let i = 0; i < ctx.hits.length; i++) if (matches(ctx.hits[i], bones, tag)) return true
    return false
  }
  if ('fall' in cond) return ctx.fallHeight >= cond.fall.minHeight
  if ('slope' in cond) return ctx.slope >= cond.slope.minDeg
  if ('near' in cond) {
    if (ctx.objects.length === 0) return false
    const { tag, radius } = cond.near
    const r2 = radius * radius
    const p = ctx.position
    for (let i = 0; i < ctx.objects.length; i++) {
      const o = ctx.objects[i]
      if (o.tag !== tag) continue
      const x = Array.isArray(o.position) ? o.position[0] : o.position.x
      const y = Array.isArray(o.position) ? o.position[1] : o.position.y
      const z = Array.isArray(o.position) ? o.position[2] : o.position.z
      if ((x - p.x) ** 2 + (y - p.y) ** 2 + (z - p.z) ** 2 <= r2) return true
    }
    return false
  }
  if ('timeInState' in cond) {
    const { min = 0, max = Infinity } = cond.timeInState
    return ctx.timeInState >= min && ctx.timeInState <= max
  }
  if ('state' in cond) return cond.state.includes(ctx.state)
  if ('ragdoll' in cond) {
    if (ctx.mode !== 'ragdoll') return false
    const { settled, minTime = 0 } = cond.ragdoll
    if (settled === undefined) return ctx.ragdollTime >= minTime
    return settled ? ctx.settledFor > 0 && ctx.settledFor >= minTime : ctx.settledFor === 0
  }
  if ('var' in cond) return compare(ctx.vars[cond.var.name] ?? 0, cond.var.op, cond.var.value)
  if ('chance' in cond) return chance(ctx.seed, key, ctx.tick) < cond.chance
  if ('all' in cond) {
    const arr = cond.all
    for (let i = 0; i < arr.length; i++) if (!evaluate(arr[i], ctx, key * 31 + i + 1)) return false
    return true
  }
  if ('any' in cond) {
    const arr = cond.any
    for (let i = 0; i < arr.length; i++) if (evaluate(arr[i], ctx, key * 31 + i + 1)) return true
    return false
  }
  if ('not' in cond) return !evaluate(cond.not, ctx, key * 31 + 1)
  return false
}

/** What {@link runTriggers} remembers between ticks: when each trigger last fired, and which `once` ones are spent. */
export interface TriggerMemory {
  /** Time each trigger last fired (−∞: never). */
  last: number[]
  /** `once` triggers that have fired. */
  spent: boolean[]
}

/** Fresh {@link TriggerMemory} for a trigger list. */
export function createMemory(triggers: readonly Trigger[]): TriggerMemory {
  return { last: triggers.map(() => -Infinity), spent: triggers.map(() => false) }
}

/**
 * Evaluates every trigger once (at `time` seconds, for cooldowns) and returns the names of those that fired, highest
 * priority first, and their actions in order. Only the first firing trigger with a state change (`setState`, `ragdoll`,
 * `getUp`) keeps it; the other triggers' variables, strength changes and events still run.
 */
const ORDER_CACHE = new WeakMap<readonly Trigger[], number[]>()
const EMPTY_RUN: { fired: string[]; actions: Action[] } = { fired: [], actions: [] }

function triggerOrder(triggers: readonly Trigger[]): number[] {
  let order = ORDER_CACHE.get(triggers)
  if (!order || order.length !== triggers.length) {
    order = triggers.map((_, i) => i).sort((a, b) => (triggers[b].priority ?? 0) - (triggers[a].priority ?? 0))
    ORDER_CACHE.set(triggers, order)
  }
  return order
}

export function runTriggers(
  triggers: readonly Trigger[],
  ctx: TriggerContext,
  memory: TriggerMemory,
  time: number
): { fired: string[]; actions: Action[] } {
  const order = triggerOrder(triggers)
  let fired: string[] | null = null
  let actions: Action[] | null = null
  let claimed = false
  for (let idx = 0; idx < order.length; idx++) {
    const i = order[idx]
    const t = triggers[i]
    if (memory.spent[i] || time - memory.last[i] < (t.cooldown ?? 0)) continue
    if (!evaluate(t.when, ctx, i + 1)) continue
    memory.last[i] = time
    if (t.once) memory.spent[i] = true
    if (!fired) {
      fired = []
      actions = []
    }
    fired.push(t.name)
    const exclusive = t.do.some((a) => EXCLUSIVE.has(keyOf(a)))
    for (const a of t.do) if (!(claimed && EXCLUSIVE.has(keyOf(a)))) actions!.push(a)
    claimed ||= exclusive
  }
  return fired ? { fired, actions: actions! } : EMPTY_RUN
}

/**
 * Checks a trigger list against the grammar and throws an `Error` listing every problem: unknown or several keys in
 * one condition or action, an unknown ragdoll mode, and (given the graph's `states`) state names that don't exist.
 */
export function validateTriggers(triggers: readonly Trigger[], states?: readonly string[]): void {
  const problems: string[] = []
  const state = (where: string, name: string | undefined) => {
    if (name !== undefined && states && !states.includes(name)) problems.push(`${where}: no state "${name}"`)
  }
  const condition = (where: string, c: unknown) => {
    const keys = c && typeof c === 'object' ? Object.keys(c) : []
    if (keys.length !== 1) return problems.push(`${where}: a condition needs exactly one condition key, got ${keys}`)
    const [k] = keys
    if (!CONDITIONS.has(k)) return problems.push(`${where}: unknown condition "${k}"`)
    const v = (c as Record<string, unknown>)[k]
    if (k === 'all' || k === 'any') (v as unknown[]).forEach((x, i) => condition(`${where}.${k}[${i}]`, x))
    else if (k === 'not') condition(`${where}.not`, v)
    else if (k === 'var' && !['<', '<=', '>', '>=', '==', '!='].includes((v as VarCondition['var']).op))
      problems.push(`${where}: unknown comparison "${(v as VarCondition['var']).op}"`)
  }
  triggers.forEach((t, i) => {
    const where = `trigger ${i} (${t.name})`
    condition(`${where}.when`, t.when)
    t.do.forEach((a, j) => {
      const at = `${where}.do[${j}]`
      const keys = Object.keys(a)
      if (keys.length !== 1) return problems.push(`${at}: an action needs exactly one action key, got ${keys}`)
      const [k] = keys
      if (!ACTIONS.has(k)) return problems.push(`${at}: unknown action "${k}"`)
      if ('setState' in a) state(at, a.setState)
      if ('ragdoll' in a) {
        if (a.ragdoll.mode !== 'powered' && a.ragdoll.mode !== 'limp')
          problems.push(`${at}: unknown ragdoll mode "${a.ragdoll.mode}"`)
        state(at, a.ragdoll.target)
      }
      if ('getUp' in a) {
        state(at, a.getUp.back ?? 'getUpBack')
        state(at, a.getUp.front ?? 'getUpFront')
      }
    })
  })
  if (problems.length) throw new Error(`threejs-character: invalid triggers\n  ${problems.join('\n  ')}`)
}
