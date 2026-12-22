import { DEFAULT_CHARACTER } from 'threejs-character'
import { HAIR_STYLES, OUTFIT_PRESETS, STRENGTH_PRESETS } from 'threejs-ragdoll'
import type { PanelSpec } from '../../shared/panel'
import { panels as ragdollPanels } from '../../ragdoll/shared/ragdoll.panel.ts'

const states = Object.keys(DEFAULT_CHARACTER.graph.states)
const ragdollSpec = ragdollPanels['threejs-ragdoll'].Ragdoll

// Panel manifest of the character sandboxes (character.ts and character-r3f.tsx); checked by
// scripts/options-coverage.mjs. The graph and the triggers are plain JSON, so with `arrays` every state, transition,
// condition threshold and action is a control: a knockdown speed, a crossfade, a get-up blend.
export const panels: PanelSpec = {
  'threejs-character': {
    Character: {
      defaults: DEFAULT_CHARACTER,
      arrays: true,
      skip: { clips: 'keyframe data (a dozen keys of 14 joint angles per clip); author clips in code (see CLIPS)' },
      ranges: {
        seed: [1, 1000, 1],
        acceleration: [0.5, 30, 0.1],
        gravity: [-20, 0, 0.01],
        stepDown: [0, 1, 0.01],
        maxRagdollTime: [1, 20, 0.1],
        speed: [0, 7, 0.01],
        turn: [-3, 3, 0.01],
        health: [-50, 200, 1],
        crossfade: [0, 1, 0.01],
        duration: [0, 1, 0.01],
        exitTime: [0, 1, 0.01],
        rate: [0, 3, 0.01],
        turnRate: [0, 3, 0.01],
        value: [-100, 100, 0.01],
        minSpeed: [0, 40, 0.1],
        minImpulse: [0, 200, 1],
        minHeight: [0, 20, 0.1],
        minTime: [0, 10, 0.1],
        priority: [0, 20, 1],
        cooldown: [0, 10, 0.1],
        blend: [0, 2, 0.01]
      },
      choices: {
        initial: states,
        from: ['*', ...states],
        to: states,
        state: states,
        target: states,
        setState: states,
        back: states,
        front: states,
        sync: ['phase', 'none'],
        op: ['<', '<=', '>', '>=', '==', '!='],
        mode: ['powered', 'limp'],
        strength: Object.keys(STRENGTH_PRESETS),
        outfit: ['random', ...OUTFIT_PRESETS, 'capsules'],
        hair: ['random', ...HAIR_STYLES]
      }
    }
  },
  'threejs-ragdoll': {
    Ragdoll: {
      ...ragdollSpec,
      skip: {
        ...ragdollSpec.skip,
        appearance: 'set on Character.appearance'
      }
    }
  }
}

/** The classes character-r3f.tsx shows (with `useSpec`, from this manifest); checked the same way. */
export const r3f = { 'character/react/character-r3f.tsx': ['Character', 'Ragdoll'] }
