import { DEFAULT_CROWD } from 'threejs-crowd'
import { HAIR_STYLES, OUTFIT_PRESETS } from 'threejs-ragdoll'
import type { PanelSpec } from '../../shared/panel'
import { panels as characterPanels } from '../../character/shared/character.panel.ts'

const character = characterPanels['threejs-character'].Character
const ragdoll = characterPanels['threejs-ragdoll'].Ragdoll

// Panel manifest of the crowd sandboxes (crowd.ts and crowd-r3f.tsx); checked by scripts/options-coverage.mjs. The
// crowd's own options, then the character and ragdoll settings every agent shares (the character sandbox's
// manifest: states, transitions, trigger thresholds), less the two the crowd sets per agent.
export const panels: PanelSpec = {
  'threejs-crowd': {
    Crowd: {
      defaults: DEFAULT_CROWD,
      arrays: true,
      ranges: {
        seed: [1, 1000, 1],
        count: [0, 1000, 1],
        center: [-2000, 2000, 0.1],
        radius: [2, 120, 0.5],
        heights: [1.2, 2.2, 0.01],
        speeds: [0, 7, 0.05],
        maxRagdolls: [0, 40, 1],
        agentRadius: [0.1, 1, 0.01],
        neighborDistance: [0.5, 15, 0.1],
        maxNeighbors: [0, 20, 1],
        timeHorizon: [0.1, 5, 0.05],
        maxTurn: [0.5, 12, 0.1],
        physicsHz: [30, 120, 1],
        lodDistance: [0, 200, 1],
        farHz: [5, 60, 1],
        interactors: [0, 16, 1],
        interactorRadius: [0.1, 2, 0.01]
      },
      choices: {
        outfit: ['random', ...OUTFIT_PRESETS, 'capsules'],
        hair: ['random', ...HAIR_STYLES]
      }
    }
  },
  'threejs-character': {
    Character: {
      ...character,
      skip: {
        ...character.skip,
        appearance: 'set on Crowd.appearance'
      }
    }
  },
  'threejs-ragdoll': {
    Ragdoll: {
      ...ragdoll,
      skip: {
        ...ragdoll.skip,
        height: 'set per agent, from the crowd’s heights',
        physicsHz: 'set per agent by the crowd: physicsHz near the focus, farHz far from it'
      }
    }
  }
}

/** The classes crowd-r3f.tsx shows (with `useSpec`, from this manifest); checked the same way. */
export const r3f = { 'crowd/react/crowd-r3f.tsx': ['Crowd', 'Character', 'Ragdoll'] }
