# 93: Grilling: forest verification shot list, perf gates and landing media refresh

**Map:** [Forests from ground to orbit](../map.md)

**Type:** grilling (HITL)

**Status:** ready-for-human

**Blocked by:** 91 (Grilling: altitude hand-off on the planet), 92 (Grilling: lighting, haze, snow and night on distant forest tiers)

## Question

Before handing the locked forest spec to `/to-spec`, what exact verification matrix must every forest implementation PR pass? Three decisions for Alice:

1. **Reference shot list:** Confirm the fixed views across demos — ground, `1 km`, `10 km`, `100 km`, orbit; the four gallery views from [common 75](75-grilling-gallery-migration-onto-the-shared-world.md); `world.html` coastal + forest valley; representative `createDemoWorld` demos (`city`, `vehicles`, `fauna`); plus any dusk/night/snow weather states chosen in [common 92](92-grilling-lighting-and-weather-on-distant-forest.md).
2. **Automated perf & visual parity gates:** Confirm pass/fail thresholds (60 fps WebGPU / 30 fps `?webgl` on RTX 3070 1280×720, main-thread `≤ 1 ms` WebGPU / `≤ 2 ms` WebGL2, zero console/GPU errors, seam checks at tier boundaries and cube-face edges).
3. **Landing media refresh:** Which landing pages, demo thumbnails and OG cards must be recaptured once forests land (and should the planned label on `packages/biomes/README.md` + `landing/packages/biomes.mjs` drop in the final milestone)?

## Acceptance

- [ ] Canonical reference shot list locked (pages, camera presets, backends, lighting/weather states)
- [ ] Perf floor and visual gate thresholds locked
- [ ] Landing media refresh and planned-label removal checklist locked
- [ ] A one-line gist added to the map's Decisions so far

## Comments

- **2026-12-09** — Graduated from `## Not yet specified` ("Verification") in `map.md` after resolving common 66.
