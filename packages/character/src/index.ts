/**
 * Animated characters for three.js: clips are states of a graph that crossfade on conditions, blend trees mix gaits
 * by speed, and JSON triggers (a hit at some speed, a fall, a timer, a variable, a seeded chance) change state or hand
 * the body to a `threejs-ragdoll` powered ragdoll that keeps its momentum and blends back into animation when it gets
 * up.
 *
 * @module threejs-character
 */
export { Character, type CharacterDeps, type Hit } from './character.ts'
export { DEFAULT_CHARACTER, type CharacterOptions } from './options.ts'
export {
  blend1D,
  createRuntime,
  enterState,
  fadeWeight,
  graphSamples,
  stepGraph,
  type BlendTree,
  type ClipTiming,
  type GraphOptions,
  type GraphRuntime,
  type Playback,
  type Sample,
  type StateDef,
  type Transition
} from './graph.ts'
export {
  CLIPS,
  blendPoses,
  getUpHeading,
  lyingSide,
  sampleClip,
  type Clip,
  type ClipKey,
  type JointAngles,
  type Pose,
  type RootOffset
} from './pose.ts'
export {
  chance,
  createMemory,
  evaluate,
  runTriggers,
  validateTriggers,
  type Action,
  type AddVarAction,
  type AllCondition,
  type AnyCondition,
  type ChanceCondition,
  type Compare,
  type Condition,
  type ContactCondition,
  type EmitAction,
  type FallCondition,
  type GetUpAction,
  type HitEvent,
  type ImpactCondition,
  type MotorStrengthAction,
  type NearCondition,
  type NotCondition,
  type RagdollAction,
  type RagdollCondition,
  type SetStateAction,
  type SetVarAction,
  type SlopeCondition,
  type StateCondition,
  type TaggedObject,
  type TimeInStateCondition,
  type Trigger,
  type TriggerContext,
  type TriggerMemory,
  type VarCondition
} from './triggers.ts'
export { WalkCycle } from './walk.ts'
