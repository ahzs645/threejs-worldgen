# 140: White band on the ground far from the demo origin

**Status:** done
**Blocked by:** [113 — Canopy shading at distance (T4)](113-canopy-shading-at-distance.md)

Found while shooting [123 — Corridors and land use](123-corridors-and-land-use.md). On the scatter sandbox
(`scatter/vanilla/scatter.html?worldseed=11&sun=28,50`), about 17.5 km from the origin of the demo globe, the ground
30–150 m from a ground-level camera reads as a pale white-blue band: the grass between the trees there looks
washed out. Near the origin, the same camera height and sun give normal ground. The shot is
`~/.cache/threejs-worldgen-coord/shots/forest-123/vanilla/rail-ground.png`, with
`cam=16583.1,-1253.1,-5929.6,16542.7,-1253.9,-6084.3`.

Ruled out:
- **Snow.** The site is temperate deciduous forest, 18 °C (the snow temperature is −3 °C).
- **Altitude in the demo fog.** The demo fog works from altitude over the sphere, not local y, and here the local y
  is about −1250 m because of curvature.

Still suspect: anything that compares local `y` with sea level (`seaLevel` is −12) or the water level in the
terrain or ground materials. Local `y` is below sea level everywhere more than about 1.5 km from the origin of this
120 km globe.

## Acceptance

- [x] The cause is found, and ground 17 km out looks like ground near the origin in the same light (shots)
- [x] Gate 110 passes

## Comments

- **2026-12-13** — After the `createCityUniforms` fix (`762cb473`), the farm fields and roads in that view shade
  normally; only the terrain around them reads pale. That points at the terrain material rather than city meshes or fog.
- **2026-12-13** — Triaged by the forest coordinator: ready-for-agent, blocked by [113](113-canopy-shading-at-distance.md).
  The likely cause is in the terrain material, which 113 is changing right now (canopy shading); take this after 113
  lands so the two don't collide, and re-shoot first in case 113 changes the look.
- **2026-12-13** — Unblocked by 113 (done, `1af2856a`). Claimed by the forest coordinator; one delegated agent takes 140 first, then 128
  (both touch the terrain material).
- **2026-12-14** — Cause found: not the terrain material and not the fog. `LocalFrame` (`packages/biomes/src/world.ts`)
  read the ground on the radial through the tangent-plane point (x, 0, z). That radial meets the sphere nearer the
  origin than render (x, z), and the terrain mesh is the true sphere. Everything placed at `(x, height(x, z), z)`
  therefore floated by about d⁴ / 2R³: 0.2 m at 5 km, 3 m at 10 km, and 25 m at the 140 view (17.6 km on the 120 km
  demo globe). The grass, the trees and the camera itself floated there, over terrain hundreds of metres away that the
  fog correctly hazed: that was the pale band. How it was found:
  - In-page TSL probes (shots in `shots/forest-140/fogdbg`, `fogbands`, `fogbands2`) showed the fog node reads the right
    `positionWorld` and camera.
  - The ground in the band was more than 500 m from the camera, while the grass blades read under 50 m.
  - An offline frame check: camera radial altitude 45.8 m, terrain y below it −1281.4, `height()` −1255.6.
- **2026-12-14** — Fixed on main:
  - `14a5a432` gates grass by height over the sphere, not local y. The scatter and fauna `minAltitude` compared local y
    with sea level and culled all grass more than about 1.5 km out.
  - `46aa0760` is the frame fix:
    - `basePoint(x, z)` is now the radial through the base sphere straight below (x, z), at tangent point
      (x, z)·R/√(R² − d²). The new `localOf(p)` is its inverse.
    - `localHeight` is the exact shell height √((R + e)² − d²) − R, exact for sea and lake levels.
    - Every gnomonic chart user moved with it: cover grid, canopy shader and its CPU mirror, `creekLocal`,
      `HexGrid.toLocal`, and the demo `globeDrop`.
  - `757df24e` fixes three latent city bugs that the shifted data exposed in tests:
    - two creeks a few metres apart got only one crossing;
    - a road edge over a creek running beside it dipped under the water;
    - an overlay ribbon dipped into a prism whose edge the boundary search missed.
- **2026-12-14** — Numbers. Placement error against the rendered sphere on the demo globe (4000 random points per disc):

  | Within | Mean before | Mean after | Max before | Max after |
  |---|---|---|---|---|
  | 2 km | 0.19 m | 0.20 m | 14.4 m | 15.4 m |
  | 20 km | 31.6 m | 3.1 m | 357 m | 113 m |

  At the 140 view the error is 25 m before and 0.04 m after. What is left is slope × d·h/R on high, steep ground, the
  same size as before within about 8 km: filed as [152](152-placement-off-the-ground-on-high-slopes-far-out.md).

  Checks: node test in `packages/biomes/test/world.test.ts`; `npm test` 1015/1015 on the pushed tree; tsc and biome
  clean. Shots and gate to follow. Also filed while ruling out the fog:
  [153 — Demo fog too thick between 2 and 9.5 km up](153-demo-fog-too-thick-between-2-and-9-km-up.md).
- **2026-12-14** — Shots, all three backends (WebGPU, `?webgl`, R3F), `worldseed=11&sun=28,50&clean&shot=gate`, in
  `~/.cache/threejs-worldgen-coord/shots/forest-140/`:
  - `before/far--base.jpg`: the original 140 camera. Trees float over a white-blue band and the grass is gone.
  - `fixed/far--base.jpg`, `fixed/far-webgl--base.jpg`, `fixed/far-r3f--base.jpg`: same x, z and view direction with
    the camera at eye height (1.72 m) over the ground as it now reads (y −1277.41; the old y −1253.1 was 25 m up).
    Grass, trees and ground all sit together, with no pale band, and match the near shots.
  - `fixed/near--base.jpg`, `fixed/near-webgl--base.jpg`, `fixed/near-r3f--base.jpg`: near the origin, for comparison.
  No new console errors on any backend; only the existing TSL "Vertex attribute normal not found" warning, and the
  THREE.Clock deprecation on R3F.
- **2026-12-14** — Regression from `46aa0760`, fixed by `f55d0a88`: the worldgen gallery crashed (`page crashed`) in
  gate 110 on both backends.
  - **Bisect.** Gallery on WebGPU, twice each, interleaved: the pre-140 base passes 4/4 both times; main with 140
    alone (`a0a30645`) crashes both times, with the renderer at about 5 GB.
  - **Cause, older than 140.** The canopy's far cover tiles (level 5: 512 m cells, out to ~185 km on the 120 km globe)
    read land use at every sample, and each read builds that part of the settlement network. A level-5 tile took
    about 10× the time and 20× the heap of one without land use (23 s and 833 MB against 2 s and 41 MB, in node). The
    pool's eight workers do it at once, so the gallery's renderer peaked at about 4.3 GB while loading, even on the
    base (measured on SwiftShader; the main-thread heap stayed at about 250 MB).
  - **What 140 changed.** Local (x, z) now reads the ground straight below it, so those tiles reach across the frame's
    whole hemisphere: 482 network regions against 338. The peak lasted past the gate's first view change and the
    page crashed. The scatter pages have no land use and kept passing.
  - **Fix.** `coverAt` reads land use only on lattices no coarser than a farmland parcel (160 m: levels 0–3), as
    creeks already stop at level 0. A coarser cell resolves neither parcels nor corridors, and from 10 km up the
    canopy hands off to the planet maps, which have no land use either. In node the gallery's canopy tiles now build
    149 regions in 44 s, against 338 in 113 s before 140. Node test in `canopy.test.ts`.
- **2026-12-14** — Gate 110 on the push (fix `f55d0a88` and 128 `cdb74c15`, rebased onto `9248d036`), `gate-full4`
  at load 79: 34/40. All 16 gallery and gallery-r3f views pass on both backends; they crashed before the fix. The 6
  failures are the whole scatter-r3f page on WebGPU: `page not ready in 150 s`, with only
  `net::ERR_NETWORK_CHANGED` in the console (host network churn, filed as
  [157](157-gate-fails-a-whole-page-when-the-host-network-changes.md)). Re-run alone (`gate-full4-r3f`, load 176):
  6/6 at 60 fps. So every one of the 40 views passes on this push.
  - Before the rebase, `gate-full3` passed 37/40. Its 3 failures were scatter main-thread regressions at 60 fps
    (`500m` and `30km` on WebGPU, `orbit` on WebGL). An interleaved A/B (`gate-ab2`: pre-140 base against this push,
    scatter on both backends, twice, load 20–164) put this push at or under the base in every pair: `500m` WebGPU
    10.7 and 17.0 ms on the base against 3.9 and 6.2 ms; `30km` WebGPU 11.3 and 9.7 against 2.0 and 6.3; `orbit`
    WebGL 2.25 and 8.77 against 2.26 and 8.59. That is load, not code.
  - `npm test` on the push: 1023/1024. The one failure is a WFC timing budget
    ([156](156-timing-budget-tests-fail-npm-test-under-load.md)); that file alone passes 2/2. tsc is clean, and
    biome reports no new warnings.
  - The gallery crash is the same as [154](154-gallery-renderer-hangs-or-crashes-after-framing-the-overview.md)'s;
    the cause and the numbers are there too.
