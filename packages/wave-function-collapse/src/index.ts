/**
 * Tile-based 3D Wave Function Collapse (WFC) solver, binding tileset contract,
 * shared procedural synthesis base abstractions, and instanced three.js renderer.
 *
 * The core solver (`threejs-wave-function-collapse/core`) has zero three.js imports;
 * this main entry point re-exports both the core and the three.js rendering layer.
 *
 * @module threejs-wave-function-collapse
 */
export * from './core/index.ts'
export * from './three/index.ts'
export * from './volume/index.ts'
export * from './grammar/index.ts'
