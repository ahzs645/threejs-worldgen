# 18: Crowds of agents (threejs-crowd)

**What to build:** The agents are the crowds that have been built, with a traditional bipedal structure.

**Blocked by:** None (can start immediately).

**Status:** resolved

The imported request, box by box:

- [x] New workspace package `threejs-crowd` (`packages/crowd`): plain three.js `Crowd`, optional R3F `<Crowd>`, JSON
      options (`DEFAULT_CROWD`), wired like `threejs-character` (workspaces, tsconfig paths, typedoc, vite, demos
      index, SEO entries, README docs map)
- [x] Parametric, seeded spawning: count, area, heights, speeds and looks from one seed; clear of colliders, only
      where `walkable`; no `Math.random`, and the same seed gives the same crowd step for step
- [x] Navigation over terrain (seeded goals in the area) and road graphs (spawn on streets, shortest routes to random
      nodes; a `threejs-city` `RoadGraph` or its JSON works as is)
- [x] ORCA avoidance between agents and around props (spheres, trunks, boxes) and fallen ragdolls
- [x] Per-agent state machines: every agent is a `threejs-character` (graph, triggers, ragdoll), steered through its
      `speed` and `turn` variables
- [x] Cap on simultaneous physical ragdolls; a hit over the cap staggers instead, and settled ragdolls get up and hand
      back to animation
- [x] LOD near and mid: an active ragdoll or full-rate animation near the focus, reduced-rate animation with
      staggered ticks beyond `lodDistance`
- [x] LOD far: baked bone-matrix textures (GPU animation): landed in common 84 (`bakeClips`, `BakedCrowd` in `packages/crowd/src/baked.ts`)
- [x] Grass interactors for the agents nearest the focus (`crowd.interactors`, `threejs-grass` `Interactor` shape)
- [x] Instanced rendering: 15 `InstancedMesh` draw calls (one per body part) for any number of agents
- [x] Demo (vanilla and R3F, each with the FPS counter): a crowd of 120 runs across a clearing among props, balls
      knock agents into writhing ragdolls who get up; ≥ 30 fps on WebGPU and WebGL

**Type:** task · imported from GitHub

## Imported issue

- Imported from: [#31](https://github.com/AskAlice/threejs-worldgen/issues/31)
- State: OPEN
- Milestone: threejs-worldgen · M3 — Characters (CHARACTERS.md)
- Labels: enhancement, ready-for-agent, story, project:threejs-worldgen, area:characters
- Packages: shared
- Opened: 2026-10-13

## Request

The agents are the crowds that have been built, with a traditional bipedal structure.

Per CHARACTERS.md: parametric spawning, navigation over terrain and city road graphs, ORCA avoidance, per-agent state machines, LOD (active ragdoll near → animation mid → baked bone-matrix textures far), cap on simultaneous physical ragdolls, grass interactors for the nearest agents. Demo: a crowd running across the world, a projectile knocks agents into writhing active ragdolls who get up.

---
<sub>Migrated from Linear ASK-29 · created 2026-10-09 by Alice Knag · </sub>
<!-- linear-id: ASK-29 -->

## Comments

- **2026-12-08** — Reconciled against working tree: nothing has been implemented. There is no `threejs-crowd` workspace under `packages/`. The only mentions of crowds are doc comments saying the city road graph and snapshot are meant for crowds to consume (`packages/city/src/graph.ts:72`, `packages/city/src/city.ts:295`), and there is no ORCA, agent spawning or crowd demo. Everything still remains. It also depends on 16 and 17, which have not started.
- **2026-12-08** — `threejs-ragdoll` (common 16) gives agents a deterministic `RagdollSim` on any height function (well under 1 ms per 60 Hz step each, one draw call per `Ragdoll`), so a crowd can cap active ragdolls and hand settled ones back to animation. Ragdoll against ragdoll and props is common 77.
- **2026-12-08** — Implemented as `packages/crowd` (`threejs-crowd`); every box but the baked far LOD is ticked, and
  that box is split to common 84 (the landing page and thumbnail are common 85).
  - Agents are `threejs-character`s whose ragdoll sims share one `RagdollWorld` (common 77). A ragdoll tumbles into
    the animated agents, which are kinematic obstacles that hear the hit.
  - The cap is a condition `capTriggers` adds to every trigger with a `ragdoll` action (`ragdollSlots > 0` or already
    a ragdoll), so a hit over the cap falls through to `stagger`.
  - Steering is a fresh ORCA implementation (`orca.ts`, RVO2's linear programs), fed into the characters' `speed` and
    `turn` variables, with seeded jitter against symmetric deadlocks.
  - Routes are Dijkstra on any `{ nodes, edges }` network. A `threejs-city` `RoadGraph` and its JSON both work as is
    (tested).
  - Drawing is 15 `InstancedMesh`es, one per body part, scaled per agent and tinted from the seed.
  - LOD: agents beyond `lodDistance` tick at `physicsHz / round(physicsHz / farHz)` (20 Hz by default), staggered by
    index so each frame does a third of them. Profiling showed clip sampling in `threejs-character` is most of the
    cost. Node, 120 agents: 8.6 → 5.0 ms/frame with focus at the centre, 1.7 ms with the focus at the camera and no
    ragdolls; each live ragdoll adds about 0.3 ms.
  - Evidence: `packages/crowd/test/crowd.test.ts` (11 tests: spawning determinism and spread, colliders and
    `walkable`, steering and spacing, props, the cap with all ragdolls getting up, step-for-step determinism, roads,
    the city graph, LOD rates, interactors, live options) and `orca.test.ts` (5 tests: head-on swap, a 12-agent
    circle with no overlap, a static obstacle, determinism).
  - Demos: `example/crowd/vanilla/crowd.html` and `example/crowd/react/crowd-r3f.html`, 120 agents, FPS counter.
    WebGPU 50.7–53.8 / R3F 50–58.1 fps; WebGL 48.4–55.8 / R3F 43.7–55.6 fps (headless Chrome, load average 19–33).
  - Gates: typecheck, `npm test` 806/806, check:options and check:manifests all pass.
- **2026-12-13** — Closed. The far tier shipped with common 84 (resolved): `packages/crowd/src/baked.ts`, used from `crowd.ts`, covered by `packages/crowd/test/baked.test.ts`.
