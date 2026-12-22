# 92: Grilling: lighting, haze, snow and night on distant forest tiers

**Map:** [Forests from ground to orbit](../map.md)

**Type:** grilling (HITL)

**Status:** ready-for-human

**Blocked by:** None (can start immediately). (66 resolved.)

## Question

With T2 (`≤1.5 km`), T3 (`≤6 km`) octahedral impostors and T4 bumpy canopy shading locked ([Prototype: far-field forest look](66-prototype-far-field-forest-look.md)), how must lighting and weather behave across the distant tiers so there are no bright pop seams or flat patches? Four decisions for Alice:

1. **Canopy self-shadowing, AO & ground shadow under stands:** Should T2/T3 impostors carry baked top-to-bottom canopy AO + wrap lighting and darken the terrain floor under stands (using the cover field) so T2 blends seamlessly into T4, or do T2 impostors also need real shadow-map casting beyond the near cascade?
2. **Aerial haze & sun-aware atmosphere parity:** Must T2, T3 and T4 share the exact same Bruneton/sun-aware aerial perspective curve as terrain and sky (so distant forested ridges dissolve into blue haze at the same rate as bare rock, with zero billboard silhouette haloing)?
3. **Snow, wetness and weather (`threejs-weathering`):** How far out should seasonal snow accumulation and rain darkening/wetness reach — all the way through T2, T3 and T4 canopy shading (so snow-covered hills stay white across every tier), or only near tiers? What about wind sway cutoff?
4. **Night & low-sun (dawn/dusk):** How should T2/T3/T4 read at dusk and night — pure darkened canopy + sky/moonlight ambient, plus settlement city-lights / corridor visibility through forest at night?

## Acceptance

- [ ] Canopy AO, terrain floor shading and shadow-map cutoff rules decided for T2/T3/T4
- [ ] Aerial haze parity rule decided across T0–T4 and terrain
- [ ] Weathering reach (snow, wetness, wind cutoff) decided across T2/T3/T4
- [ ] Dusk/night lighting behaviour decided for distant forest tiers
- [ ] A one-line gist added to the map's Decisions so far

## Comments

- **2026-12-09** — Graduated from `## Not yet specified` ("Lighting of distant forest") in `map.md` after resolving common 66.
