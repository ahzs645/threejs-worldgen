import type { Condition } from './triggers.ts'

/** What the graph needs to know about a clip: its length and whether it loops. */
export interface ClipTiming {
  /** Seconds. */
  duration: number
  /** Loops (a cycle) or plays once and holds its last frame. */
  loop: boolean
}

/**
 * A 1D blend tree: clips placed along a graph variable (locomotion by speed: idle at 0, walk at 1.4 m/s, run at
 * 4.5 m/s). The two clips around the variable's value blend linearly, at one shared phase.
 */
export interface BlendTree {
  /** The variable that picks the blend (`velocity`). */
  param: string
  /** `[clip, value]` pairs (the tree's motions), sorted by value. */
  motions: [clip: string, at: number][]
}

/** A state of the graph: one clip or a blend tree, and how the character moves while in it. */
export interface StateDef {
  /** The clip it plays (or use `blend`). */
  clip?: string
  /** The blend tree it plays (instead of `clip`). */
  blend?: BlendTree
  /** Playback rate; default 1. */
  rate?: number
  /** Loops; default the clip's own setting (blend trees loop). */
  loop?: boolean
  /** Share of the asked-for speed (`speed` variable) the character moves at in this state; default 1. */
  speed?: number
  /** Share of the asked-for turn rate (`turn` variable) it turns at in this state; default 1. */
  turn?: number
}

/** An edge of the graph: leave `from` for `to` when `when` holds, with a crossfade. */
export interface Transition {
  /** Source state, or `*` for any state. */
  from: string
  /** Target state. */
  to: string
  /** Condition (the trigger grammar); left out, the transition fires as soon as `exitTime` allows. */
  when?: Condition
  /** Crossfade seconds; default the graph's `crossfade`. */
  duration?: number
  /**
   * `phase`: the target starts at the source's phase, so looping gaits keep their feet in step (every built-in gait
   * has its left foot down at phase 0 and its right foot at 0.5); `none`: from the start. Default `phase`.
   */
  sync?: 'phase' | 'none'
  /** Earliest phase (0 to 1) of the source state the transition may fire at, such as 0.85 to finish a get-up. */
  exitTime?: number
  /** Whether another transition may cut this one's crossfade short; default true. */
  interrupt?: boolean
}

/** The animation graph, as plain JSON: states, transitions between them, and the default crossfade. */
export interface GraphOptions {
  /** State the character starts in. */
  initial: string
  /** Default crossfade seconds (transitions without `duration`, and `setState` actions). */
  crossfade: number
  /** States by name. */
  states: Record<string, StateDef>
  /** Transitions, checked in order each tick; the first that fires wins. */
  transitions: Transition[]
}

/** Where a state is playing. */
export interface Playback {
  /** State name. */
  state: string
  /** Normalised time in its clip or blend tree, 0 to 1 (a loop wraps; a one-shot holds at 1). */
  phase: number
  /** Seconds since it started. */
  time: number
}

/** The graph's running state: the state playing, and the one fading out. */
export interface GraphRuntime {
  /** State playing. */
  current: Playback
  /** State fading out, or null. */
  previous: Playback | null
  /** Seconds into the crossfade. */
  fade: number
  /** Crossfade length in seconds. */
  duration: number
  /** Whether another transition may cut the crossfade short. */
  interrupt: boolean
}

/** One clip to sample and its share of the pose. */
export interface Sample {
  /** Clip name. */
  clip: string
  /** Normalised time in it. */
  phase: number
  /** Weight; a graph's samples sum to 1. */
  weight: number
  /** Phase per second it plays at now (a looping clip wraps past 1; a one-shot holds there). */
  rate: number
}

/** A runtime at the start of the graph's initial state. */
export function createRuntime(graph: GraphOptions): GraphRuntime {
  return { current: { state: graph.initial, phase: 0, time: 0 }, previous: null, fade: 0, duration: 0, interrupt: true }
}

/** Crossfade weight of the incoming state `t` seconds into a crossfade of `duration`: a smoothstep from 0 to 1. */
export function fadeWeight(t: number, duration: number): number {
  if (!(duration > 0)) return 1
  const x = Math.min(1, Math.max(0, t / duration))
  return x * x * (3 - 2 * x)
}

/**
 * Weights of a 1D blend at `value`, into `out` (one per sample point in `at`, sorted ascending): the two points around
 * it share it linearly, so the weights sum to 1 and are exact at each point. Past the last point (or before the first)
 * it plays that point alone, and the returned playback rate stretches by `value / at` (at most ±20%) so a clip stays in
 * step with a speed a little beyond it. Returns 1 otherwise.
 */
export function blend1D(at: readonly number[], value: number, out: number[]): number {
  out.length = at.length
  out.fill(0)
  const n = at.length
  if (n === 0) return 1
  const end = value <= at[0] ? 0 : value >= at[n - 1] ? n - 1 : -1
  if (end >= 0) {
    out[end] = 1
    return at[end] > 0 ? Math.min(1.2, Math.max(0.8, value / at[end])) : 1
  }
  let i = 0
  while (value > at[i + 1]) i++
  const t = (value - at[i]) / (at[i + 1] - at[i])
  out[i] = 1 - t
  out[i + 1] = t
  return 1
}

const _w: number[] = []

/** The clips a state plays and their weights (summing to 1), into `out`; returns the playback rate. */
function stateClips(def: StateDef, vars: Record<string, number>, out: { clip: string; weight: number }[]): number {
  out.length = 0
  const rate = def.rate ?? 1
  if (!def.blend) {
    if (def.clip) out.push({ clip: def.clip, weight: 1 })
    return rate
  }
  const k = blend1D(
    def.blend.motions.map((c) => c[1]),
    vars[def.blend.param] ?? 0,
    _w
  )
  def.blend.motions.forEach(([clip], i) => {
    if (_w[i] > 0) out.push({ clip, weight: _w[i] })
  })
  return rate * k
}

const _clips: { clip: string; weight: number }[] = []

/** Whether a state loops. */
function loops(def: StateDef | undefined, clips: Record<string, ClipTiming>): boolean {
  if (!def) return true
  return def.loop ?? (def.clip ? (clips[def.clip]?.loop ?? true) : true)
}

/** Phase per second a state plays at: its rate over its cycle, a blend tree's being the weighted mean of its clips' lengths. */
function phaseRate(def: StateDef, clips: Record<string, ClipTiming>, vars: Record<string, number>): number {
  const rate = stateClips(def, vars, _clips)
  let duration = 0
  for (const c of _clips) duration += c.weight * (clips[c.clip]?.duration ?? 1)
  return duration > 0 ? rate / duration : 0
}

/** Advances one playback by `dt`. */
function advance(
  p: Playback,
  graph: GraphOptions,
  clips: Record<string, ClipTiming>,
  vars: Record<string, number>,
  dt: number
) {
  p.time += dt
  const def = graph.states[p.state]
  if (!def) return
  p.phase += dt * phaseRate(def, clips, vars)
  if (loops(def, clips)) p.phase -= Math.floor(p.phase)
  else p.phase = Math.min(1, p.phase)
}

/**
 * Switches to state `name` with a crossfade of `duration` seconds. With `sync: 'phase'` and both states looping, the
 * new state starts at the old one's phase; otherwise at 0.
 */
export function enterState(
  rt: GraphRuntime,
  graph: GraphOptions,
  clips: Record<string, ClipTiming>,
  name: string,
  duration: number,
  sync: 'phase' | 'none' = 'phase',
  interrupt = true
): void {
  const from = rt.current
  const phase =
    sync === 'phase' && loops(graph.states[from.state], clips) && loops(graph.states[name], clips) ? from.phase : 0
  rt.previous = duration > 0 ? from : null
  rt.current = { state: name, phase, time: 0 }
  rt.fade = 0
  rt.duration = duration
  rt.interrupt = interrupt
}

/**
 * Advances the graph by `dt` seconds, then takes the first transition out of the current state whose `exitTime` has
 * passed and whose condition `test` accepts (unless a crossfade that may not be interrupted is still running).
 * @returns The new state's name if a transition fired, else null.
 */
export function stepGraph(
  rt: GraphRuntime,
  graph: GraphOptions,
  clips: Record<string, ClipTiming>,
  vars: Record<string, number>,
  dt: number,
  test: (cond: Condition, current: Playback) => boolean
): string | null {
  advance(rt.current, graph, clips, vars, dt)
  if (rt.previous) {
    advance(rt.previous, graph, clips, vars, dt)
    rt.fade += dt
    if (rt.fade >= rt.duration) rt.previous = null
  }
  if (rt.previous && !rt.interrupt) return null
  const cur = rt.current
  for (const t of graph.transitions) {
    if ((t.from !== '*' && t.from !== cur.state) || t.to === cur.state || !graph.states[t.to]) continue
    if (t.exitTime !== undefined && cur.phase < t.exitTime) continue
    if (t.when && !test(t.when, cur)) continue
    enterState(rt, graph, clips, t.to, t.duration ?? graph.crossfade, t.sync ?? 'phase', t.interrupt ?? true)
    return t.to
  }
  return null
}

/** Every clip the graph plays now with its phase, weight (summing to 1) and phase rate, into `out`. */
export function graphSamples(
  rt: GraphRuntime,
  graph: GraphOptions,
  clips: Record<string, ClipTiming>,
  vars: Record<string, number>,
  out: Sample[]
): Sample[] {
  out.length = 0
  const w = rt.previous ? fadeWeight(rt.fade, rt.duration) : 1
  const add = (p: Playback, share: number) => {
    const def = graph.states[p.state]
    if (!def || share <= 0) return
    const rate = phaseRate(def, clips, vars)
    stateClips(def, vars, _clips)
    for (const c of _clips)
      if (clips[c.clip]) out.push({ clip: c.clip, phase: p.phase, weight: c.weight * share, rate })
  }
  if (rt.previous) add(rt.previous, 1 - w)
  add(rt.current, w)
  return out
}
