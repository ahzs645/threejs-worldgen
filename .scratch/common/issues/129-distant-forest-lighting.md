# 129: Distant-forest lighting

**Status:** ready-for-agent
**Blocked by:** [113 — Canopy shading at distance (T4)](113-canopy-shading-at-distance.md), [117 — Thinned impostors to 6 km (T3)](117-thinned-impostors-to-6-km.md)

Parent: [common 109](109-spec-forests-from-ground-to-orbit.md). Bake canopy AO into impostors. Give distant forest the same haze as terrain and sky, extend snow and wetness to every tier, and settle the night look. Follows the defaults in grilling 92 until it is decided.

## Acceptance

- [ ] Impostors and canopy shading match mesh lighting at their hand-off distances
- [ ] Haze is the same on forest, terrain and sky
- [ ] Snow and wetness show on every tier
- [ ] Night shots read correctly
- [ ] Gate 110 passes

## Comments

- **2026-12-14** — From [128](128-forests-from-orbit.md):
  - The canopy now hands off to the cover baked into the planet maps between 10 and 30 km. The knobs are
    `canopy.mapStart` and `canopy.mapEnd`, and the `mapHandoff` block in `terrain-material.ts`. The baked cover
    (albedo alpha) goes through the same `withCanopy` shading as the clipmap cover, so tone and lighting changes made
    there carry to orbit.
  - Snow: at the horizon from about 12 km up, canopy shading is drawn over snow-capped ground. See
    `~/.cache/threejs-worldgen-coord/shots/forest-128/horizon-12k-zoom.png`. This belongs to "snow on every tier"
    here.
