import type { CharacterOptions } from 'threejs-character'
import { DEFAULT_APPEARANCE, type AppearanceOptions, type RagdollOptions } from 'threejs-ragdoll'

/** Settings of a {@link Crowd}, plain JSON. */
export interface CrowdOptions {
  /** Seed of the spawning, the goals, the routes and the looks: the same seed and inputs give the same crowd. */
  seed: number
  /** Procedural human body and fantasy outfit appearance (or `'capsules'` debug mode). */
  appearance: AppearanceOptions
  /** Number of agents. */
  count: number
  /** Centre `[x, z]` of the area the agents spawn and wander in (without roads). */
  center: [number, number]
  /** Radius of that area, metres. */
  radius: number
  /** Shortest and tallest agent, metres. */
  heights: [number, number]
  /** Slowest and fastest preferred speed, m/s (about 1.4 walks, 3 and up runs). */
  speeds: [number, number]
  /** Most agents that are ragdolls at once; a hit that would make one more falls back to the next trigger (a stagger). */
  maxRagdolls: number
  /** Radius an agent keeps clear around itself, metres. */
  agentRadius: number
  /** How far an agent looks for neighbours and obstacles to avoid, metres. */
  neighborDistance: number
  /** Most neighbours an agent avoids at once (the nearest ones). */
  maxNeighbors: number
  /** Seconds ahead an agent keeps clear of neighbours and obstacles (longer: earlier, wider swerves). */
  timeHorizon: number
  /** Fastest an agent turns, rad/s. */
  maxTurn: number
  /** Physics, steering and animation rate of the crowd, Hz. */
  physicsHz: number
  /**
   * Agents further than this from {@link threejs-crowd!Crowd.camera} step at `farHz` (ragdolls always at `physicsHz`), their ticks
   * spread over the frames, metres.
   */
  lodDistance: number
  /** Tick rate of far agents, Hz, rounded to a whole fraction of `physicsHz` (60 → 30, 20, 15, …). */
  farHz: number
  /** How many grass interactors follow the agents nearest {@link threejs-crowd!Crowd.camera}. */
  interactors: number
  /** Their radius, metres. */
  interactorRadius: number
  /** Settings of every agent's character (`threejs-character` options). The crowd adds the ragdoll cap to its triggers. */
  character: Partial<CharacterOptions>
  /** Settings of every agent's ragdoll (`threejs-ragdoll` options); `height` comes from `heights`, `physicsHz` from the crowd. */
  ragdoll: Partial<RagdollOptions>
}

/** The defaults: 120 runners in a 30 m circle, at most 8 ragdolls at once, full-rate animation within 20 m. */
export const DEFAULT_CROWD: CrowdOptions = {
  seed: 1,
  appearance: { ...DEFAULT_APPEARANCE },
  count: 120,
  center: [0, 0],
  radius: 30,
  heights: [1.6, 1.9],
  speeds: [2.5, 4.5],
  maxRagdolls: 8,
  agentRadius: 0.35,
  neighborDistance: 5,
  maxNeighbors: 8,
  timeHorizon: 1.5,
  maxTurn: 4,
  physicsHz: 60,
  lodDistance: 20,
  farHz: 20,
  interactors: 8,
  interactorRadius: 0.6,
  character: {},
  ragdoll: {}
}
