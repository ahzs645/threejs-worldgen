# 30: Recapture clean chrome-free landing & OG screenshots across all upgraded demos

**What to build:** Once all Wave 1 and Wave 2 photorealism & bug-fix workstreams land across packages, recapture every stale, UI-cluttered, void-framed, or low-photorealism image under `landing/media/` (`biomes`, `water`, `sky`, `weathering`, `city`, `population`, `props`, `vehicles`, `scatter`, `trees`, `grass`, `corn`, `heightfield`, `fauna`, `particles`, `worldgen`, and `og`) cleanly without HUD/GUI overlays, and rebuild/verify the static site.

**Priority:** P2
**Photorealism Audit:** All showcase galleries (`landing/media/**`)
**Parallel Wave:** Wave 3 (final, after Wave 1 + Wave 2)
**Blocked by:** All Wave 1 & Wave 2 photorealism tickets: `biomes #84`, `water #82`, `weathering #01–#02`, `sky #01`, `city #01–#03`, `props #01`, `vehicles #01`, `trees #01`, `grass #01–#02`, `heightfield #01`, `fauna #01–#02`, `particles #01–#05`, `worldgen #01–#02`, `scatter #81`, `common #28–#29`.
**Status:** ready-for-agent

- [ ] Every card & detail image across `landing/media/{biomes,water,sky,weathering,city,population,props,vehicles,grass,corn,scatter,trees,heightfield,fauna,particles,worldgen,og}/*.jpg` reflects current WebGPU visuals (replacing pre-fix captures like old `weathering/rain.jpg` HUD chrome, 85% blank `#0b1322` `population/*.jpg`, bottom-clipped `fauna/fish-close.jpg`, overexposed `sky/moon.jpg`, and borrowed `grass` thumbnails on `heightfield`)
- [ ] All captured frames have zero accidental GUI/HUD overlays unless intentionally framing a showcase mode
- [ ] Every capture is visually verified at >= 7.5/10 photorealism with zero WebGPU/WebGL console errors; `landing/build.mjs` and `landing/check.mjs` pass cleanly

## Owned Files (Disjoint Scope)
*Final Wave 3 recapture pass — owns `landing/media/` image binaries and runs site build/checks after all code waves complete.*
- `landing/media/**/*.jpg`

## Visual Defects / Root Cause
- Many `landing/media/**` JPEGs predate major shader improvements (e.g., `biomes/{hero,horizon,mountains,thumb}.jpg`, `weathering/*`, `water/*`, `sky/moon.jpg`), contain HUD text (`weathering/rain.jpg`), show 85% blank `#0b1322` void (`population/*`), show black bottom clipping (`fauna/fish-close.jpg`), or reuse another package's shots (`heightfield`).

## Implementation
- Run automated clean headless captures once Wave 1 and Wave 2 fixes land (including full-horizon `population/*.jpg` shots over `WorldTerrain` + `Sky` + `Ocean`, fresh `sky/moon.jpg`, fresh `fauna/{fish-close,birds}.jpg`, dedicated `heightfield/*.jpg`, and regenerated `og/home.jpg`), verify every shot visually, and verify the static site (`node landing/build.mjs && node landing/check.mjs`).

## Related
- #29, scatter #28, biomes #30

## Comments

- **2026-12-08** — Reconciled against working tree: partial recapture only. 42 of the 134 tracked `landing/media` JPEGs changed after 2026-12-01: `og/*.jpg` were regenerated in 5ae6107, the new `heightfield/thumb.jpg`, `particles/*` and `worldgen/*` were added, and the water, fauna and city thumbs were updated in c706bcd and adc2204. The stale captures this ticket names are unchanged since 330fcc9 (2026-10-11): `weathering/rain.jpg`, `population/*.jpg`, `fauna/fish-close.jpg`, `sky/moon.jpg` and `biomes/hero.jpg`. Remaining: the full recapture, HUD-free and ≥7.5/10 verification, and a clean `landing/build.mjs` + `landing/check.mjs` run.
