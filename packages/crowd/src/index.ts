/**
 * Crowds of `threejs-character` agents: seeded spawning, goals on the terrain or routes along a road network, ORCA
 * avoidance, a cap on simultaneous ragdolls, animation LOD, grass interactors and instanced drawing.
 *
 * @module threejs-crowd
 */
export { BakedCrowd, FAR_CLIPS, bakeClips, type BakedClips } from './baked.ts'
export { Agent, Crowd, capTriggers, type CrowdDeps, type CrowdInteractor } from './crowd.ts'
export { DEFAULT_CROWD, type CrowdOptions } from './options.ts'
export { orcaVelocity, type OrcaAgent, type OrcaObstacle } from './orca.ts'
export { findRoute, nearestNode, roadNode, type RoadNetwork } from './roads.ts'
