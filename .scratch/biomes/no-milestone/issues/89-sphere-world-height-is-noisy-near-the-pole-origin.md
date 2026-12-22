# 89: Sphere world height is noisy near the pole origin

**Status:** resolved

**Blocked by:** None (can start immediately).

On a sphere world whose render origin is the north pole (`origin: [90, 0]`, the demo globe of
`example/shared/globe.ts`), `World.height(x, z)` gets rough at millimetre scale near the origin, and the roughness grows
like 1/r towards it. Found by the ragdoll demo (common 16): a ragdoll dropped at the origin was launched by contacts
that met a different ground height every substep. The rendered terrain mesh is too coarse to show it.

Measured with `createGlobeWorld({ seed: 11 })` (no flat pad), largest height change between samples 2 mm apart:

| distance from the origin | 0.1 m | 0.5 m | 1 m | 2 m | 5 m | 20 m | 100 m |
|---|---|---|---|---|---|---|---|
| jump per 2 mm | 14 cm | 2.3 cm | 1.3 cm | 6 mm | 2 mm | 0.6 mm | 0.5 mm |

At 0.03 m from the origin, heights swing between 17.13 m and 17.22 m for 1 mm steps (17.74 m at the origin itself).
Likely a noise term evaluated in latitude/longitude, which pinches at the pole. Demos with a `flatPad` hide it, and the
ragdoll demo now drops 40 m from the origin and samples the ground on a 10 cm grid.

- [x] Find the term that pinches at the pole and evaluate it in 3D (or another pole-free parametrisation)
- [x] Within 5 m of the pole origin, height changes between samples 2 mm apart are no larger than they are 100 m out
- [x] A test pins it (the table above as the check)

## Comments

- **2026-12-08** — Root cause: not the noise (every noise term in `World.sampleAt` is already 3D). The rain shadow's
  wind, `World.windAt`, was the *normalised* local east `(-z, 0, x)`, which spins round the pole axis. The upwind
  samples sit 0.6 and 1.4 × `mountains.scale` (1.4-3.4 km) along it, so 2 mm of azimuth near the pole swung them by
  metres, changed `moisture`, the biome weights and so the biome shaping (dunes, terraces, flatten...). With
  `climate.rainShadow: 0` the noise vanished (0.23-0.40 mm per 2 mm at every distance). Fix
  (`packages/biomes/src/world.ts`, `windAt`): divide east by `hypot(x, z, mountains.scale)` instead of its length, so
  the wind fades smoothly to calm within about a mountain wavelength of either pole and is unchanged (< 0.5 %) beyond
  ~20 km from it. A tangent wind field must vanish somewhere (hairy ball), so the poles are the place.
  Largest change between samples 2 mm apart, `createGlobeWorld({ seed: 11 })` settings, after the fix:

  | distance from the origin | 0.03 m | 0.1 m | 0.5 m | 1 m | 2 m | 5 m | 20 m | 100 m |
  |---|---|---|---|---|---|---|---|---|
  | before | 264 mm | 132 mm | 25 mm | 12 mm | 6.0 mm | 2.5 mm | 0.43 mm | 0.33 mm |
  | after | 0.23 mm | 0.27 mm | 0.27 mm | 0.30 mm | 0.40 mm | 0.35 mm | 0.43 mm | 0.33 mm |

  Test: `packages/biomes/test/world.test.ts` "Sphere height is smooth at millimetre scale around the pole origin
  (biomes #89)" checks rings at 0.03-5 m against 1.5 × the worst of 20/50/100 m, and a 5 mm grid over the 10 cm
  square at the origin (neighbours < 1 mm apart). It failed before the fix (290 mm at 0.03 m). Heights at the origin
  are unchanged (17.744 m). Follow-up for the ragdoll owner (not changed here): the noise reason for the ragdoll's
  `groundCell: 0.1` grid (`packages/ragdoll/src/options.ts:58`) is gone, so it could go back to `0` (exact contacts);
  the grid still saves `World.height` calls, so keep it only if that cost matters.
