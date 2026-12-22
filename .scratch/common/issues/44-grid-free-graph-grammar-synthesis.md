# 44: Grid-free procedural modeling with graph grammars (Merrell) in threejs-wave-function-collapse

**What to build:** A second generator in the same package that removes the grid: Paul Merrell's example-based
procedural modeling using automatically generated graph grammars (EPC2024 talk "Beyond Wave Function Collapse:
Procedural Modeling without Tiles", https://www.youtube.com/watch?v=1tgMl92DAqk). It is a separate class / struct
that shares the package's base abstractions from 42 (seeded synthesis, weights, constraints, output instancing).

**Method (from the talk):**
- **Half-edge primitives:** slice the example mesh along its edges into half-edge primitives, labelled by their
  turning angles and the colours (labels) of the adjacent faces [12:03, 15:25].
- **Grammar construction:** build a multi-generation hierarchy of all valid ways to glue half-edges together
  [15:39]. Whenever two subgraphs share an identical **graph boundary** (the sequence of open half-edges and
  turning angles around their perimeter), emit a production rule that lets one replace the other [14:20, 16:27].
- **Closed loops:** track cumulative turning angles, so every rule substitution keeps a valid closed graph
  (360° loops); every intermediate derivation step stays valid [13:07, 26:42].
- **Derivation:** grow a complete graph from an empty or start state by applying rules (seeded and weighted).
- **Geometry:** do not snap vertex coordinates to a grid. Solve a linear system (null space of the edge-direction
  constraints) for continuous positions, use rejection sampling to prevent self-intersections, allow parallel morphs
  (sliding edges) and bending straight edges into curves, then apply decorative meshes (reusing tile and module
  geometry from 41 as detail along edges and faces) [20:20, 20:53, 21:29, 09:21].

**Scope:** deliver 2D planar graph grammars completely (building footprints, floor plans and facades that extrude
into buildings), with tests. Then extend to 3D as far as is feasible, and report honestly what is and isn't done in
3D.

**Blocked by:** none (43's remaining work is Blender-only)

**Status:** done

## Acceptance

- [x] Grid-free generator class in `packages/wave-function-collapse`, sharing the base types with the tile solver
- [x] Half-edge primitive extraction from an example graph or mesh, boundary strings with turning angles, automatic rule generation
- [x] Derivation always yields closed, valid graphs (property tests across many seeds)
- [x] Continuous vertex solve (null space) plus rejection sampling for self-intersections; curved-edge option
- [x] Buildings generated from the 2D grammar and extruded, decorated with tile and module geometry; demo page and screenshots
- [x] 3D extension status documented in the README

## Comments

- 2026-12-06: Filed on request, with the user's summary of the method.
- 2026-12-06: Restored after a truncation bug (Claude's append one-liner opened the file for writing before reading it).

- 2026-12-06: Extra reference from the user: https://forums.tigsource.com/index.php?topic=54424.msg1232002 (Phantom Brigade devlog by bac9). The pages, with images, are now saved in `.scratch/common/research/phantom-brigade-wfc/`. Read the implementation guide `.scratch/common/research/wfc-implementation-guide.md`.
- 2026-12-06 (coordinator): Unblocked; ticket 43's remaining round is Blender-only. Dispatched to Gemini 4 Neon with new files under `src/grammar/` and its own demo pages.
- 2026-12-06 (Gemini 4 Neon): Implemented Merrell's grid-free 2D planar graph grammar (`packages/wave-function-collapse/src/grammar/**`), 3D polyhedral & stacked multi-storey extension (`src/grammar/grammar-3d.ts`), Three.js `GraphGrammarModel` reusing `AssetLibrary` + `InstancedSynthesisView` + `/assets/wfc/tileset.json` (with transient-load retry and synthetic fallback), interactive vanilla demo (`example/wave-function-collapse/vanilla/grammar.{html,ts}`), property tests across 100+ seeds (`test/grammar.test.ts`), and README documentation. All checks pass (76/76 package tests, `tsc --noEmit`, `tsup` build, `biome check`, 5 zero-error headless Chrome renders under `renders/44/`). Ready for review.
- 2026-12-06 (coordinator review): accepted. Re-ran `node --conditions=worldgen-source --test packages/wave-function-collapse/test/*.test.ts` (76/76). Screenshots show real 45°/135° and 60°/120° plans, curved walls and null-space morph with tile decoration. Screenshots moved out of the repo to the coordinator scratchpad (`/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/44/`, sheet `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-blender-gradient-des-d6795df5024beff2/944ea13d-8fbb-4177-9c12-e21a0df4223a/scratchpad/renders/review/r44.png`). Follow-ups in ticket 61: untextured flat roof shell (mansard slate, membrane, roof decks read as flat CG grey) and courtyard-house seed 19 deriving a plain box with no courtyard.
