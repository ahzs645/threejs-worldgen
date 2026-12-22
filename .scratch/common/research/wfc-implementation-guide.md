# Volume → configuration → WFC building generator: implementation guide

Status: plan for agents. Date: 2026-12-06. Owner of the plan: the coordinator thread (Claude); implementers:
Gemini 4 Neon agents (Blender and TypeScript), one ticket each.

Sources:
- `phantom-brigade-wfc/` (this folder): bac9's Phantom Brigade devlog, TIGSource topic 54424. Part 1 "Solving the
  modular tilesets", Part 2 "Making the asset pipeline fun", Part 3 "Building a scene" (page1.html), and Parts 4–6
  (page2.html; mech-specific, mostly not needed). `parts-1-3-extracted.txt` is the plain text of Parts 1–3.
  `gif-frames/` holds 2×2 frame strips of every animated GIF (many images are animations).
- https://www.youtube.com/watch?v=MyMbbmWVCDw: socket-based 3D wave function collapse.
- Paul Merrell, EPC2024, "Beyond Wave Function Collapse": grid-free graph grammars (ticket 44).
- What already exists in this repo:
  - `scripts/blender/` (gradient-descent massing, PBR kit, building modules);
  - the ticket 41 tileset (65 socket tiles);
  - `packages/wave-function-collapse` (ticket 42: socket WFC solver, InstancedMesh view, R3F wrapper).

## 1. What the devlog teaches (and what the images show)

1. **Corner-occupancy tiles, not cell tiles.** Space is a lattice of *volume points*, each full or empty (the blue
   spheres in `gif-frames/msg1233315-00-*`). Tiles live on the *dual grid*: each tile ("spot") sits between 8 volume
   points, a 2×2×2 corner set, and its shape is fully determined by which corners are full. This is marching cubes
   with authored meshes. A tile is drawn as eight octants, each coloured by its corner (`msg1233315-02-*`, the
   octant cubes).
2. **256 → 55.** 8 corners give 256 configurations. Reducing by quarter-turns about the vertical axis leaves 70, and
   also reducing by horizontal (X) mirroring leaves **55**. We verified both counts. Vertical mirroring is *not* used
   for reduction, because roofs and ceilings must differ. (The devlog's intermediate "128" doesn't hold up; use
   70/55.)
3. **Few unique meshes.** Split the cube volume into reusable components: a "tesseract" split gives a central cube
   plus 6 sliced-pyramid peripheral volumes, or use 6 pyramids to the centre, each split into quarters. Build each
   configuration from linked component instances, so an edit propagates to every configuration that uses it
   (`msg1233315-04-*`: shared trim components highlighted in blue). About 20 unique meshes cover all 55
   configurations.
4. **Name = metadata.** Tiles are named by their bit string plus a subtype, e.g. `00110011_0`, `00110011_1`; later a
   category is added, `00001111_roads_0`, `00001111_exits_1`. The pipeline parses names; there is no manual
   bookkeeping (`msg1233315-06-*`: the tileset browser listing `00000111_…` and so on, 53 objects).
5. **Automated pipeline** (Part 2): save in the DCC tool and press "Rebuild". The tool parses holders, validates
   names (warning on missing configurations), merges sub-meshes, dedupes materials against a reference library,
   bakes vertex colours and exports ordered assets.
6. **Scene = byte array.** Each spot's configuration is a byte built from its 8 corners with bit ops. A lookup table
   maps all 256 bytes to (canonical mesh, rotation 0–3, mirror flag). Spawning is a loop with pooling.
7. **Subtypes add variety** (`msg1237532-05-*`: the roof deck swaps between plain, hatches and courtyards;
   `msg1237532-07-*`: walls swap plain, windows, a fire escape). Each spot also stores a subtype byte.
8. **Cosmetic rotation and flip.** For each configuration, detect which of the 8 transforms leave it unchanged
   (including flip-then-rotate cases). Those transforms are free and can orient subtypes (roads, roof exits,
   balconies) without changing the shape.
9. **Collision is free.** Put a cube collider on every full volume point.
10. **Planned extensions:** layered subtype categories; automatic subtype selection from higher-level controls
    (roads, pipes with turns); multi-block objects for things bigger than one spot (entrances, ramps, big pipes);
    instanced rendering with per-instance colour and parameters and no material branching.
11. **An editor:** voxel-style painting of volume points by raycast (`msg1237532-03-*`).

## 2. Our architecture: four layers

```
Massing (GD field / footprint / editor)  →  VolumeGrid (bool per point)
  →  Configuration layer (byte per spot, canonical mesh + transform via a 256-entry table)
  →  Detail layer (WFC over subtypes: which window, door, balcony or roof exit, with continuity constraints)
  →  Multi-block stamps (large features over several spots) + instanced rendering + colliders
```

- **Shape comes from occupancy, not from WFC.** That makes geometry closed and seam-free by construction, which is
  why Phantom Brigade looks solid. WFC is used where it shines: choosing *coherent detail* between neighbours
  (windows aligned per floor, a fire escape running down a facade, a continuous road or pipe, a storefront band on
  the ground floor, roof hatches away from parapets).
- **Massing sources:** (a) the existing gradient-descent field (`gd_building.py`; the "solid" attribute *is* a
  volume grid); (b) footprint polygons with height rules; (c) a user editor; (d) WFC over volume points for
  free-form shapes (optional).
- **Ticket 41's socket tiles remain useful:** they become *subtype geometry* sources (copied facades, roofs,
  transitions) and the socket vocabulary for the detail layer.

### Fixed conventions (shared by Blender and TS; do not change without editing both tickets)

- Axes: three.js / glTF, metres, +Y up. Blender is authored Z-up; the glTF exporter converts.
- Volume point pitch = spot size = `[3.0, 3.2, 3.0]` (x, y, z), matching the existing cell contract.
- **Corner bit index** `b = x + 2·z + 4·y` for the corner at (x, y, z) ∈ {0,1}³ relative to the spot's min corner.
  Bits 0–3 are the bottom layer and 4–7 the top. Bit strings are written MSB first (b7…b0), to match the devlog's
  naming style.
- **Transforms:** `R` = quarter-turn CCW about +Y seen from above: (x, z) → (1 − z, x). `M` = mirror X:
  x → 1 − x. Group G = {Rᵏ, M·Rᵏ}, k = 0..3 (8 elements). Canonical byte = the minimum over G. The lookup table
  stores for every byte: `canonical`, `k`, `mirror`, such that `transform(canonical) == byte`.
- A spot's mesh origin is at the spot centre in x and z, with y = 0 at the bottom corners' height. The tile occupies
  x, z ∈ [−1.5, 1.5] and y ∈ [0, 3.2]. Each corner "owns" one octant (1.5 × 1.6 × 1.5).
- **Names:** `cfg_<bits8>__<category>_<index>`, e.g. `cfg_00110011__wall_window_0`. Category `base` is the default
  subtype. The manifest (`configset.json`) carries:
  `{ cellSize, configurations: [{ bits, canonical, symmetry: [transform ids that fix it],
  subtypes: [{ id, category, mesh, weight, sockets?, tags? }] }], multiBlocks: [...] }`.
  `sockets` are optional, use ticket 41's contract and apply only to faces whose detail must continue across
  neighbours.

## 3. Blender agent instructions (ticket 45)

Goal: a photoreal corner-configuration tileset authored from components, plus subtypes, multi-blocks and an
automated export pipeline.

1. **Component kit first** (`scripts/blender/cfg_kit.py`). Split the cube into a central block plus 6 sliced-pyramid
   peripheral volumes (proportions adjustable), plus edge and corner pieces. Author photoreal components (wall
   panel, outer and inner corner column, floor/ceiling slab, parapet cap, cornice run, cornice corner, plinth,
   gutter, roof membrane and parapet inner face). Use `toon_kit.mat()` PBR materials (ticket 30: baked, UV'd,
   GLB-safe) and copy geometry from `building_types.py` / `suburban_types.py` / ticket 41 tiles; **never edit those
   files**.
2. **Configurations as linked assemblies** (`scripts/blender/cfg_tiles.py`). Enumerate the 55 canonical
   configurations programmatically, and build each from linked component instances placed by rule: for each
   exposed octant face, emit the matching component (exterior where a full corner meets an empty one). Empty
   (00000000) and full (11111111) configurations produce no visible mesh, except interior floors where needed. A
   rule table, not hand placement.
3. **Subtypes** for the frequent configurations (start here; the counts are minimums):
   - walls `00110011` and its rotations: plain, single window, paired windows, door, storefront, balcony, fire
     escape, ladder, vent grille (≥8);
   - floors and roofs `00001111`: plain membrane, roof hatch, HVAC, skylight, solar, green roof (≥6); ground deck:
     pavers, asphalt, grass, planter (≥4);
   - outer corner, inner corner, parapet edge: 2–3 each;
   - ground-floor variants (`levels.max = 0` semantics via tags `ground`).
   Give subtypes optional sockets where continuity matters (fire-escape stack: top and bottom; storefront band:
   left and right).
4. **Multi-blocks:** at least 4 (grand entrance 2×1×2, loading dock 3×1×1, rooftop water tower 1×2×1, corner
   tower cap 2×2×1). Each is a mesh plus a required volume pattern (which points must be full or empty), stored in
   `configset.json` `multiBlocks`.
5. **Pipeline** (Part 2 equivalent, `scripts/blender/cfg_export.py`):
   - parse names;
   - validate (all 55 present; warn about missing subtypes);
   - realize linked instances;
   - merge sub-meshes per material;
   - dedupe materials against the PBR library;
   - write one GLB per (configuration, subtype) plus `configset.json`;
   - respect a texture budget: shared texture sets are externalized or deduped, and textures go to KTX2/WebP where
     supported.
   Output to `scripts/blender/assets/cfg/` (gitignored).
6. **Validators:**
   - (a) **Closedness:** for every pair of adjacent spots in all 256 × 6 face situations, the shared face's border
     profile matches within 1 mm (both sides are derived from the same corner pair, so this must hold).
   - (b) The symmetry table equals the TS table (export `configset.json.symmetry` and diff it in a TS test).
   - (c) GLB round trip of 10 random subtypes.
7. **Renders** (must be read by the agent itself): a contact sheet of all 55 base configurations; subtype sheets; 3
   test buildings assembled from a hand-made volume through the same lookup the TS side uses (ported in Python);
   seam close-ups at 1 m.

## 4. TypeScript agent instructions (ticket 46, in `packages/wave-function-collapse`)

Goal: the configuration layer, volume grid, detail WFC, multi-blocks, incremental updates and colliders, reusing the
ticket 42 core.

1. **`VolumeGrid`:** `Uint8Array` points (0 or 1; reserve values for materials later) with `dims`. Methods: get/set,
   fill box, carve, `fromField(Float32Array, threshold)` to import the GD field, `fromFootprint(polygon, heights)`,
   and a dirty-region tracker.
2. **`ConfigTable`** (pure, precomputed at module load): 256 entries `{canonical, k, mirror, symmetryMask}` using the
   conventions above. Unit tests: 55 canonical classes, a `transform(canonical) == byte` round trip for all 256, and
   symmetry masks correct for 00001111 (all 8) and 00110011.
3. **`ConfigurationLayer`:** computes the spot byte array from a `VolumeGrid` with bit ops (dims − 1 per axis).
   Incremental: changing one point recomputes only its ≤8 spots.
4. **Detail WFC:**
   - Domains: each spot's candidates are the subtypes of its canonical configuration × allowed cosmetic transforms
     (from `symmetryMask`).
   - Constraints: subtype sockets across faces; tags (ground floor, roof); weights; region rules (e.g. a storefront
     band only on street-facing spots).
   - Reuse `WaveFunctionCollapseSolver` with a domain-builder adapter instead of new solver code.
   - Spots with one candidate are pre-collapsed; WFC runs only where there's a choice.
   - Seeded and deterministic.
5. **Multi-block stamping:** before the detail WFC, match volume patterns (seeded, with weights and min spacing);
   matched spots are reserved and excluded from WFC.
6. **Incremental re-solve:** after an edit, invalidate the affected spots plus a 1-spot margin, re-run local WFC
   with the neighbours fixed, and fall back to a wider region on contradiction.
7. **Output and rendering:**
   - Placements become `SynthesisPlacement`s rendered by `InstancedSynthesisView`.
   - Per-instance attributes (colour tint, wear, emission on/off) use `InstancedBufferAttribute` read by an
     `onBeforeCompile` hook or a TSL node, so there are no material variants per building (Part 3's "drive colour
     without branching materials").
   - Colliders: export a box list (merged runs, greedy meshing of full points).
   - Chunking: 16×8×16-spot chunks for big cities.
8. **Workers:** solving runs in a Web Worker when available (transferable typed arrays), with a sync fallback in
   Node and tests.
9. **Tests and benchmarks:**
   - ConfigTable tests; layer and incremental tests; WFC determinism; the multi-block matcher.
   - 64×16×64 points solve in under 1 s.
   - A one-point edit updates in under 16 ms.
10. **Demo:** a volume editor page (click to add/remove points; tool to paint footprints; seeds), loading
    `configset.json` + GLBs (synthetic fallback when absent).

## 5. Making it native in React Three Fiber (ticket 47)

- **Declarative volumes:** JSX describes occupancy, CSG-style, and children compose into one `VolumeGrid`:
  ```tsx
  <Volume cell={[3, 3.2, 3]} seed={7}>
    <Fill box={[[0, 0, 0], [8, 5, 6]]} />
    <Carve box={[[2, 3, 2], [6, 5, 4]]} />   {/* courtyard */}
    <Footprint polygon={lot} floors={[3, 6]} />
  </Volume>
  ```
- **Assets via Suspense:** `<ConfigSet src="/cfg/configset.json">` loads with `useLoader` / GLTFLoader + suspend, and
  provides a context; `useConfigSet()` returns it. It preloads with `useConfigSet.preload(url)`. Assets dispose
  correctly under StrictMode: create and dispose in one effect, the repo's established pattern.
- **One-line high level:** `<Building lot={polygon} style="brownstone" floors={[3, 6]} seed={3} />` runs the GD
  massing → volume → configurations → WFC detail → instances pipeline.
- **Hooks:**
  - `useVolume()` (imperative editing: `set`, `carve`, `undo`);
  - `useWFC(volume, configSet, options)` returns `{ placements, status, progress }`;
  - `useBuildingColliders()` returns boxes for `@react-three/rapier` `<CuboidCollider>`s (optional peer).
- **Events feel native:**
  - Placements render as `InstancedMesh`es; `onPointerDown` / `onPointerOver` carry `instanceId`, mapped back to a
    spot and point. This makes an R3F voxel editor trivial, e.g.
    `<WFCBuilding onPointPick={(p) => volume.toggle(p)} />`.
  - Hover highlight via a per-instance attribute; no material swaps.
- **Concurrency:**
  - Re-solves run in a worker, and prop changes use `startTransition`, so the scene stays interactive.
  - `status` and `progress` feed a `<Html>` or leva readout.
  - Deterministic for a given seed and props, so SSR / Next.js prerender stays stable (worker optional).
- **Animation:** optional `animateCollapse` reveals tiles progressively in `useFrame` (scale-in springs like
  Townscaper), driven by solve order. Off by default.
- **Composition:** `<Instances>`-compatible output; works with drei `<Bvh>`, `<Bounds>`, `<ContactShadows>`, and the
  repo's own sky and post-processing. Building-level material variants come from `KHR_materials_variants` exposed as
  a `variant` prop.
- **Devtools:** `ref` exposes `{ solve, volume, stats }`; leva panel helpers in the demo only (not a dependency).

## 6. Order, tickets and gates

| Ticket | Owner | Files | Blocked by |
|---|---|---|---|
| 45 Configuration tileset (Blender) | Gemini, Blender | `scripts/blender/cfg_*.py`, `assets/cfg/` | — |
| 46 Configuration layer + detail WFC (TS) | Gemini, TS | `packages/wave-function-collapse/src/volume/**`, tests, demo | — (synthetic configset until 45 lands) |
| 47 R3F-native API | Gemini, TS | `packages/wave-function-collapse/src/react*/**`, demo | 46 |
| 43 Photorealism and stitching pass (now covers both tilesets) | Gemini | both | 41, 42, 45, 46 |
| 44 Grid-free graph grammars (Merrell) | Gemini | `packages/wave-function-collapse/src/grammar/**` | 43 |

Gates for every ticket:
- package tests, typecheck, tsup build and repo checks pass;
- the agent reads its own renders and screenshots (contact sheets, 1 m seam close-ups);
- GLB round trip;
- the photorealism review by the coordinator before commit (bar: ticket 28; no camo noise, sparkle, jaggies or
  cartoon);
- browser checks use at most one short-lived headless Chrome, never MCP browser tools.
