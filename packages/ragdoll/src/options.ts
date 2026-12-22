/** Keep seeded fantasy crowds stable when adding modern, opt-in uniforms. */
export const RANDOM_OUTFITS = ['villager', 'ranger', 'knight', 'mage'] as const

/** Outfit presets, in deterministic order. */
export const OUTFIT_PRESETS = [...RANDOM_OUTFITS, 'courier'] as const

/** One of the procedural outfit presets. */
export type OutfitPreset = (typeof OUTFIT_PRESETS)[number]

/** Outfit choice: a preset, `'random'` (picked from `seed`), or `'capsules'` (debug capsule look). */
export type AppearanceOutfit = OutfitPreset | 'random' | 'capsules'

/** Procedural hair shapes. */
export const HAIR_STYLES = ['cropped', 'long', 'tied', 'bald'] as const

/** One of the procedural hair shapes. */
export type HairStyle = (typeof HAIR_STYLES)[number]

/** Hair choice: a specific style, or `'random'` (picked from `seed`). */
export type AppearanceHair = HairStyle | 'random'

/** Visual appearance of a humanoid ragdoll, character or crowd, as plain JSON. */
export interface AppearanceOptions {
  /** Outfit preset, `'random'` (derived from `seed`), or `'capsules'` for the debug capsule view. */
  outfit: AppearanceOutfit
  /** Seed for skin tone, hair colour, beard, clothing colours, trim and `'random'` picks. */
  seed: number
  /** Hair shape, or `'random'` (derived from `seed`). */
  hair: AppearanceHair
}

/** Default {@link AppearanceOptions}: seeded outfit and hair from seed 1. */
export const DEFAULT_APPEARANCE: AppearanceOptions = {
  outfit: 'random',
  seed: 1,
  hair: 'random'
}

/**
 * Every setting of a ragdoll, as plain JSON. `height` and `mass` shape the humanoid {@link Ragdoll} builds;
 * `appearance` controls the procedural human body and outfit; the rest drive the solver ({@link RagdollSim})
 * and can change at any time through `set()`.
 */
export interface RagdollOptions {
  /** Standing height in metres; the bodies scale with it. */
  height: number
  /** Body mass in kg, split across the bodies by Winter's segment table; motor torques scale with it. */
  mass: number
  /**
   * Motor strength, 0 to 1: 0 is a limp ragdoll, 1 plays the target pose through gravity. It multiplies each joint's
   * own strength and its strength curve.
   */
  strength: number
  /** Motor stiffness as a natural frequency in Hz (the same on a light hand and a heavy chest). */
  motorFrequency: number
  /** Motor damping ratio: 1 is critically damped (no overshoot). */
  motorDamping: number
  /** Scales every joint's maximum motor torque (about peak human isometric torque at 1). */
  maxTorque: number
  /** Scales every joint's range of motion: 1 is anatomical, 0 locks every joint, above 1 is looser than a person. */
  limitScale: number
  /** Joint friction in N·m while the motors are off (scaled by 1 − strength); stops limp ragdolls jiggling. */
  frictionTorque: number
  /** Coulomb friction coefficient against the ground. */
  friction: number
  /**
   * Grid cell in metres the ground height function is sampled on and remembered (bilinear between samples), or 0 to
   * call it at every contact. The grid keeps a costly or noisy function (a whole world's `height`) cheap and steady;
   * a height function that changes over time needs 0.
   */
  groundCell: number
  /** Gravity along Y in m/s² (negative is down). */
  gravity: number
  /** Fixed physics rate in Hz; `update(dt)` runs as many fixed steps as `dt` holds. */
  physicsHz: number
  /** Solver substeps per physics step (more is stiffer and steadier). */
  substeps: number
  /**
   * Smallest growth in a touching contact's impulse from one physics step to the next, in N·s, that reports it again
   * as a contact event (a new contact always reports). Higher is quieter.
   */
  contactThreshold: number
  /** Collide bodies with each other (except jointed neighbours and pairs that touch at rest). */
  selfCollision: boolean
  /** Angular speed cap in rad/s, against explosions after deep penetrations. */
  maxAngularVelocity: number
  /** Colour each body red while the joint to its parent is on a limit. */
  debugLimits: boolean
  /** Procedural human body and fantasy clothing settings (or `'capsules'` debug mode). */
  appearance: AppearanceOptions
}

/** The default {@link RagdollOptions}: a 1.75 m, 70 kg adult with full-strength motors. */
export const DEFAULT_RAGDOLL: RagdollOptions = {
  height: 1.75,
  mass: 70,
  strength: 1,
  motorFrequency: 6,
  motorDamping: 1,
  maxTorque: 1,
  limitScale: 1,
  frictionTorque: 2,
  friction: 0.8,
  groundCell: 0.1,
  gravity: -9.81,
  physicsHz: 60,
  substeps: 10,
  contactThreshold: 2,
  selfCollision: true,
  maxAngularVelocity: 30,
  debugLimits: false,
  appearance: { ...DEFAULT_APPEARANCE }
}

/** A strength curve: `[seconds since it was set, strength]` keys, linear between keys, the last value held. */
export type StrengthCurve = [time: number, strength: number][]

/** Named strength curves for `setStrength`. */
export const STRENGTH_PRESETS = {
  /** Dead weight. */
  limp: [[0, 0]],
  /** Collapses, then slowly tenses. */
  stunned: [
    [0, 0.02],
    [0.6, 0.02],
    [2, 0.25]
  ],
  /** Goes down, then plays the target at 60%. */
  writhe: [
    [0, 0.05],
    [0.4, 0.05],
    [1.5, 0.6]
  ],
  /** Hit while standing, catches itself. */
  brace: [
    [0, 0.3],
    [0.15, 0.8]
  ],
  /** The target pose plays through physics. */
  full: [[0, 1]]
} satisfies Record<string, StrengthCurve>

/** A {@link STRENGTH_PRESETS} name. */
export type StrengthPreset = keyof typeof STRENGTH_PRESETS

/** The value of `curve` at `t` seconds: linear between keys, the first value before it, the last value after it. */
export function sampleCurve(curve: readonly (readonly [number, number])[], t: number): number {
  if (!curve.length) return 1
  if (t <= curve[0][0]) return curve[0][1]
  for (let i = 1; i < curve.length; i++) {
    const [t1, v1] = curve[i]
    if (t < t1) {
      const [t0, v0] = curve[i - 1]
      return v0 + ((t - t0) / (t1 - t0)) * (v1 - v0)
    }
  }
  return curve[curve.length - 1][1]
}
