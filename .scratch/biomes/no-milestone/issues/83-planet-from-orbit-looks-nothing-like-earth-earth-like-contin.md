# 83: Planet from orbit looks nothing like Earth — Earth-like continents, ocean, climate belts, atmosphere and clouds

**What to build:** The terrain demo planet seen from orbit (screenshot) has the same problem. It should look more like this photo of Earth: [https://upload.wikimedia.org/wikipedia/commons/6/63/Earth_From_the_Perspective_of_Artemis_II.jpg](<https://upload.wikimedia.org/wikipedia/commons/6/63/Earth_From_the_Perspective_of_Artemis_II.jpg>)

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] Behaviour described in the imported issue body is implemented

**Type:** task · imported from GitHub

## Imported issue

- Imported from: [#55](https://github.com/AskAlice/threejs-worldgen/issues/55)
- State: OPEN
- Milestone: none
- Labels: bug, ready-for-agent, story, project:threejs-worldgen, package:biomes, package:sky, package:worldgen
- Packages: biomes, sky, worldgen
- Opened: 2026-10-13

## Request

The terrain demo planet seen from orbit (screenshot) has the same problem. It should look more like this photo of Earth: [https://upload.wikimedia.org/wikipedia/commons/6/63/Earth_From_the_Perspective_of_Artemis_II.jpg](<https://upload.wikimedia.org/wikipedia/commons/6/63/Earth_From_the_Perspective_of_Artemis_II.jpg>)

(The reference is a public Wikimedia Commons photo.)

## What the screenshot shows

* The whole sphere is brown, olive and green camo patches with thin white outline artifacts.
* No oceans.
* One random white ice blotch.
* No atmosphere or clouds; a black background.

## Causes

* Continent scale isn't tied to planet radius, so a 60 km demo planet gets hundreds of small patches.
* Ocean biomes aren't coloured as water from orbit when threejs-water isn't loaded.
* Climate isn't latitude-banded enough. *(Fixed 2026-12-08: `climate.latitudeExponent`, earthLike 2.6; see Comments.)*
* The terrain demo doesn't use threejs-sky.
* The patch outlines are aliasing.

## Target (the Artemis II photo)

* About 70% deep-navy ocean with turquoise shelves and sun glint.
* Large coherent continents and islands with long natural coastlines; mountains along plate-like ranges.
* Latitude belts: green tropics, tan subtropical deserts, temperate greens, taiga and tundra, ice at both poles.
* White swirling cloud systems with soft shadows.
* A thin blue scattering limb.
* Stars behind.

## Split across running agents

* **Terrain (#40, biomes):** Earth-like generation on spheres (or an `earthLike` preset), water-like ocean albedo from orbit, outline fix, and sky atmosphere and stars in the terrain demo.
* **Sky (#51):** the procedural planet fallback matches the photo; clouds at planet scale.
* **World (#15):** an orbit preset composing water, sky and Earth-like biomes at the largest radius streaming supports.

## Acceptance

A side-by-side screenshot in the same framing as the photo reads as an Earth-like planet.

Related: #40, #15, #51

---
<sub>Migrated from Linear ASK-260 · created 2026-10-11 by Alice Knag · </sub>
<!-- linear-id: ASK-260 -->

## Comments

- **2026-12-08** — Reconciled against working tree: the biomes side has largely landed: `earthLike()` scales continents with radius and adds Hadley/Ferrel belts (packages/biomes/src/world.ts:1311), and the terrain demo bakes planet albedo/night-light maps and clouds (example/biomes/vanilla/terrain.ts:273-300); landing/media/biomes/orbit.jpg shows ocean, sun glint, cloud systems, a limb and stars. Still open: the sky fallback is a flat `groundColor` (packages/sky/src/atmosphere.ts:82, see #79), latitude belts are not visible in the orbit capture, and there is no side-by-side comparison with the Artemis II photo.
- **2026-12-08** — Latitude belts and the sky fallback landed; the photo comparison is still not a pass, so this stays open.
  - **Belts.** Root cause: sphere climate blended equator→pole by `|sin lat|^1.3`, which put 40° at ≈ −0.4 °C (Earth ≈ 13 °C). Mid-latitudes became taiga and 60° became glacier.
    - New option `climate.latitudeExponent` (default 1.3 keeps every existing world; `earthLike` sets 2.6; terrain-demo panel range 0.5–4).
    - earthLike seed 7, R 120 km zonal means: 20° 26 °C, 40° 13 °C, 60° −7.5 °C, 75° < −8 °C.
    - Dominant land per belt: jungle and dry forest 0–10°, savanna and mesa desert 20–30°, deciduous 40°, taiga 50–60°, ice ≥70°.
    - Test: `world.test.ts` "earthLike climate follows Earth latitude belts".
  - **Sky fallback.** It now takes the baked albedo (`Sky.setGroundMap`, see #79).
  - **Side-by-side.** Made in Artemis-like framing, terrain demo `?clean`, 165 km up (screenshot kept outside the repo). Reads Earth-like on:
    - ~70 % deep-navy ocean;
    - the blue limb;
    - stars;
    - belt colours.
  - **Still off vs the photo:**
    - Clouds are smeared, blurry swirls, not crisp cumulus fields.
    - Land near 60° wears permanent snow (`ground.snowTemperature` −4 °C vs a −7.5 °C zonal mean), so mid-high-latitude continents read as ice sheets.
    - Continents are small and island-like at this radius.
    - No turquoise shelves are visible.

