/**
 * Zero-three.js volume pipeline barrel: ConfigTable (256 -> 55 canonical classes), VolumeGrid,
 * incremental ConfigurationLayer, configset schema + synthetic configset, multi-block stamping,
 * detail WFC adapter + incremental local re-solve + 16×8×16 chunking, greedy box colliders, and
 * transferable Web Worker protocol with sync fallback.
 */
export * from './config-table.ts'
export * from './volume-grid.ts'
export * from './config-layer.ts'
export * from './configset.ts'
export * from './multiblock.ts'
export * from './detail-wfc.ts'
export * from './colliders.ts'
export * from './worker-protocol.ts'
