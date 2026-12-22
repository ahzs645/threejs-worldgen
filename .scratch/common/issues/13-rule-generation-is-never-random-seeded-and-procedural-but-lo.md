# 13: Rule: generation is never random — seeded and procedural, but looks random

**What to build:** Map generation must never be random; it must be seeded and procedural, while still appearing random.

**Blocked by:** None (can start immediately).

**Status:** resolved

- [x] Behaviour described in the imported issue body is implemented

**Type:** task · imported from GitHub

## Imported issue

- Imported from: [#39](https://github.com/AskAlice/threejs-worldgen/issues/39)
- State: OPEN
- Milestone: threejs-worldgen · M1 — Worlds (WORLDGEN.md phases 1–4)
- Labels: enhancement, ready-for-agent, task, project:threejs-worldgen, area:docs, area:tooling
- Packages: shared
- Opened: 2026-10-13

## Request

Map generation must never be random; it must be seeded and procedural, while still appearing random.

## Invariant

No `Math.random()` anywhere in generation code: every value derives from the world `seed` (hashed with position, tile/cell ids or instance ids via `hash4`/`mulberry32`). The same seed and options always produce the same world, in any order of streaming, on any machine, in workers. Variety comes from hashing, never from runtime randomness. Applies to every package (assets, placement, traffic schedules, weather, fire).

Check: `scripts/no-runtime-random.test.mjs` (run by `npm test` in CI) fails on `Math.random(`, `getRandomValues(` or `randomUUID(` in packages/\*/src, example/ or landing/, with file:line.

## Progress so far

Assessed at migration against committed code (`worldgen-design` at 6f1b8ff): **partial**.

- [x] No Math.random in generation code
- [x] Values derive from seed hashed with position/ids
- [x] Determinism covered by tests in several packages
- [x] CI grep check for Math.random in packages/*/src (the issue says 'to add'): `scripts/no-runtime-random.test.mjs`

Evidence:
- No Math.random in any packages/*/src or example source at HEAD (packages/biomes/src/noise.ts)
- hash4 / mulberry32 / seedOf seeded helpers (packages/biomes/src/noise.ts)
- Determinism tests: tree generation per seed, scatter placement, city growth/planning, meteor schedule, procedural planets, cloud cover (packages/trees/test/trees.test.ts)
- 'Deterministic' rule in Package conventions (README.md)
- CI runs typecheck, tests and site build, but has no Math.random check (.github/workflows/pages.yml)

---
<sub>Migrated from Linear ASK-38 · created 2026-10-09 by Alice Knag · priority: High</sub>
<!-- linear-id: ASK-38 -->

## Comments

- **2026-12-08** — Reconciled against working tree: still no `Math.random` in `packages/*/src`, `example/` or `landing/` sources (grep is empty), and the seeded helpers in `packages/biomes/src/noise.ts` remain. Not done: there is still no CI guard. `.github/workflows/ci.yml:25-30` runs only biome, typecheck, test, build and check-manifests; `biome.json` has no restricted-global rule; and no test greps for `Math.random`. The box stays open until that check is added.
- **2026-12-08** — Added the guard: `scripts/no-runtime-random.test.mjs`. The `npm test` glob already includes `scripts/*.test.mjs`, and `.github/workflows/ci.yml:28`, `pages.yml:29` and `release.yml:30` run it. It scans every `.js/.mjs/.cjs/.ts/.tsx/.jsx/.html` file under `packages/*/src`, `example/` and `landing/`, skipping `node_modules`/`dist`. It fails on `Math.random(`, `getRandomValues(` or `randomUUID(` and lists each `file:line`. It also checks that it scanned more than 100 files, so an empty glob cannot pass. There is no allow-list because none is needed today; the header says to add an explicit path with a reason if one ever is. The pattern only matches calls, so README or comment prose like "no `Math.random`" does not trip it. Evidence: the test passes 2/2. A probe `example/__probe_random.ts` containing `Math.random()` failed with `example/__probe_random.ts:1: export const x = Math.random()`, and the probe was then removed. `npx biome ci` is clean on the file.
