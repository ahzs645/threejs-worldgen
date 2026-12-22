/**
 * Gradient-descent building generator for `threejs-city` (port of `scripts/blender/gd_building.py`).
 *
 * Exports the pure-TS solver, procedural hip/gable/mansard-cap roof builder, GLB module loader,
 * and plain three.js `GdBuilding` instanced renderer.
 */
export * from './gd-building-solver.ts'
export * from './gd-building-roof.ts'
export * from './gd-building-three.ts'
