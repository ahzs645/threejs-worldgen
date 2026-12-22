# 85: Shallow-water gate blanks the screen-space reflection along a hull's contact line

**What to build:** The water's screen-space reflection of an object standing in deep water (the moored boat's hull,
a pier post) must reach the waterline, not stop a few pixels short behind a pale sky-coloured strip.

**Context:** Found while fixing #84. The SSR weight includes `smoothstep(0.12, 0.5, depth)`, where `depth` is the
water depth to whatever the full-resolution scene depth shows behind the surface. Next to a hull that is the
submerged hull wall itself, so `depth` reads a few centimetres and the reflection fades to sky in a band along the
contact line (`water/vanilla/water.html?surface=plane`, 2.6 m above the river, 16 m from the boat; also on the planet
coast). Removing the gate fills the band but brings back speckled false hits at the contact, which is what the gate
protects shallow sandbars from. A fix must tell a shallow bed from a submerged wall (e.g. by the bed's slope or the
hit's distance) without adding a sampled texture (16 per fragment stage on WebGPU).

**Blocked by:** None (can start immediately).

**Status:** resolved

- [x] At 2.6 m beside the boat, the hull's reflection reaches its waterline with no pale strip
- [x] Shallow sandbars and riverbanks show no dark contour lines (default flat and coast views unchanged)
- [x] No new sampled texture in the water material
- [x] Water tests and typecheck pass

## Comments

- **2026-12-08** — Fixed by the hit's position, not the bed's slope. Next to a wall, the point behind the water (B, from
  the full-resolution depth already read) is the submerged wall, and the reflection's hit (H) is its mirror image on the
  same wall, nearly straight above it. A hit on a bank or bed lies off to the side. So `rise = (H − B)·up / |H − B|`
  lifts the depth gate: `mix(smoothstep(0.12, 0.5, depth), 1, smoothstep(0.75, 0.9, rise))` in
  `packages/water/src/material.ts`. It is mirrored by the exported `shallowReflectionWeight(depth, rise)` and tested in
  `test/reflections.test.ts`. Debug renders, with waves frozen at t = 100: in the hull strip rise has p1 0.82, p5 0.91
  and median 0.99. Along the riverbanks the median is 0.17; only sub-pixel horizon strips reach up to 0.9. A first try
  that used the bed's slope, from screen derivatives of the reconstructed depth, also filled the strip. But it drew a
  dashed dark hairline on the far riverbank: those derivatives are unreliable at shoreline quads, and they read
  differently depending on how the shader is emitted. So it was dropped. No derivative and no new texture read: B and
  H come from the existing `sceneDepth` and `prepass.depth` reads. Evidence uses headless WebGPU canvas readback (PNG),
  frozen waves, `?surface=plane&clean`, camera 2.6 m above the river and 16 m from the boat, at two angles. The pale
  strip along the contact line is now the hull's dark reflection. The pale patches left at the waterline are rays the
  ripples send over the hull, the same broken pattern as elsewhere, plus water 84's 8 cm height fade, which is kept.
  Default flat view: river and banks unchanged within run-to-run noise. Fix vs HEAD changed 9–13 px > 24/255 at the far
  bank and 170 px at the near bank. HEAD vs HEAD changed up to 29 and 154 (wind-animated bank grass). Coast view: 0 px
  changed on open water, and only the boat's contact line changed. 745/745 tests (one new), typecheck, check:options
  and check:manifests pass. fps (harness, shared GPU): flat 52.4 (one 267 ms hitch) → 59.9, coast 59.9 → 59.9.

