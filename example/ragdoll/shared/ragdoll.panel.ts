import { DEFAULT_RAGDOLL, DEFAULT_RAGDOLL_CLOTH, HAIR_STYLES, OUTFIT_PRESETS } from 'threejs-ragdoll'
import type { PanelSpec } from '../../shared/panel'

// Panel manifest of the ragdoll sandboxes (ragdoll.ts and ragdoll-r3f.tsx); checked by scripts/options-coverage.mjs.
export const playerDefaults = {
  ...DEFAULT_RAGDOLL,
  appearance: { outfit: 'courier', seed: 7, hair: 'cropped' }
} satisfies typeof DEFAULT_RAGDOLL
export const coatDefaults = { ...DEFAULT_RAGDOLL_CLOTH, color: 0xcc4a22 }

export const panels: PanelSpec = {
  'threejs-ragdoll': {
    Ragdoll: {
      defaults: playerDefaults,
      ranges: {
        height: [1.2, 2.2, 0.01],
        mass: [30, 150, 1],
        strength: [0, 1, 0.01],
        motorFrequency: [0.5, 15, 0.1],
        motorDamping: [0, 2, 0.01],
        maxTorque: [0, 3, 0.01],
        limitScale: [0, 1.5, 0.01],
        frictionTorque: [0, 20, 0.1],
        friction: [0, 1.5, 0.01],
        groundCell: [0, 0.5, 0.01],
        gravity: [-20, 0, 0.01],
        physicsHz: [30, 240, 1],
        substeps: [1, 30, 1],
        contactThreshold: [0, 50, 0.1],
        maxAngularVelocity: [5, 100, 1],
        seed: [1, 1000, 1]
      },
      choices: {
        outfit: ['random', ...OUTFIT_PRESETS, 'capsules'],
        hair: ['random', ...HAIR_STYLES]
      }
    },
    RagdollCloth: {
      defaults: coatDefaults,
      skip: {
        garment: 'the sandbox folder picks it (with none)',
        color: 'a hex number; set in code'
      },
      ranges: {
        spacing: [0.02, 0.08, 0.005],
        margin: [0, 0.08, 0.001],
        maxSubsteps: [1, 12, 1]
      }
    }
  }
}

/** The classes ragdoll-r3f.tsx shows (with `useSpec`, from this manifest); checked the same way. */
export const r3f = { 'ragdoll/react/ragdoll-r3f.tsx': ['Ragdoll', 'RagdollCloth'] }
