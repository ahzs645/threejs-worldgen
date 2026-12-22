/**
 * Physical ragdolls for three.js: capsule bodies on anatomical swing-twist and hinge joints, with motors that drive
 * them toward a target pose. Motor strength decides whether a body hangs limp, reaches part of the way, or plays the
 * pose through gravity, and a blocked motor still presses against the ground instead of passing through it.
 *
 * @module threejs-ragdoll
 */
export { clampSwingTwist, jointRotation, swingTwist, type JointLimits } from './joint.ts'
export {
  DEFAULT_APPEARANCE,
  DEFAULT_RAGDOLL,
  HAIR_STYLES,
  OUTFIT_PRESETS,
  STRENGTH_PRESETS,
  sampleCurve,
  type AppearanceHair,
  type AppearanceOptions,
  type AppearanceOutfit,
  type HairStyle,
  type OutfitPreset,
  type RagdollOptions,
  type StrengthCurve,
  type StrengthPreset
} from './options.ts'
export {
  BONE_INDEX,
  BONE_NEIGHBORS,
  SURFACE_ZONE,
  areAdjacentBones,
  mixSeed,
  mulberry32,
  resolveAppearance,
  validateSkinWeights,
  type ResolvedAppearance,
  type Rgb,
  type SkinValidationResult
} from './appearance.ts'
export { buildHumanoidGeometry, type BuildHumanoidOptions } from './outfits.ts'
export { createHumanoidMaterial, createInstancedHumanoidMaterial } from './material.ts'
export {
  CrowdHumanoidRenderer,
  HUMANOID_REST_INVERSES,
  type CrowdRenderAgent
} from './crowd-renderer.ts'
export {
  ColliderSet,
  colliderDistance,
  segmentParam,
  type BoxCollider,
  type CapsuleCollider,
  type Collider,
  type ColliderSetOptions,
  type SphereCollider,
  type Vec3
} from './colliders.ts'
export type { ContactEvent } from './contacts.ts'
export { RagdollWorld } from './world.ts'
export {
  GROUND_TAG,
  RagdollBody,
  RagdollSim,
  type BodyDesc,
  type JointDesc,
  type RagdollDesc,
  type RagdollPose
} from './sim.ts'
export {
  HUMANOID_BODIES,
  HUMANOID_JOINTS,
  createHumanoid,
  createPose,
  poseFromAngles,
  type HumanoidBody,
  type HumanoidJoint
} from './humanoid.ts'
export { Ragdoll, type RagdollDeps } from './ragdoll.ts'
export { MAX_CLOTH_BODIES, NedoCloth, clothGrid, type NedoClothOptions } from './cloth.ts'
export {
  DEFAULT_RAGDOLL_CLOTH,
  RagdollCloth,
  type Garment,
  type RagdollClothOptions
} from './ragdoll-cloth.ts'
export {
  DEFAULT_CLOTH_MATERIAL,
  DEFAULT_CLOTH_PHYSICS,
  type ClothMaterial,
  type ClothPhysics
} from './nedo/model.ts'
