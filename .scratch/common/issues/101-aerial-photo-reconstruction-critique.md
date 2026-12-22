# 101: Aerial photo reconstruction — what our worlds lack next to real aerial photography

**Status:** ready-for-human

**Blocked by:** None (can start immediately). Umbrella; the work lives in the child tickets below.

The user supplied six aerial reference photos (not committed): an Icelandic coastal peninsula with a lighthouse, a
Highlands crater-lake landscape at sunset, a snowy college campus under foothills at sunrise, an autumn residential
street with a downtown skyline behind, lower Manhattan from a helicopter, and a city skyline with snow-capped
mountains behind. We rebuilt the nearest equivalent views with the current demos and compared them.

## Reconstructions

Captured 2026-12-10 on WebGPU at 1600×900, `?clean`. Files in `.scratch/common/research/aerial-photo-critique/`.

| Shot | Page and framing | Stands in for |
|---|---|---|
| `world-coastal-default.jpg` | `world.html?view=coastal&weather=breezy` as shipped (ground level) | baseline |
| `coastal-aerial.jpg` | same, camera 380 m up, 700 m behind the coastal site (`setup/coastal-aerial.js`) | Icelandic peninsula |
| `coastal-high.jpg` | `weather=clear`, 1 km up, 1.8 km back | Icelandic peninsula, wide |
| `river-aerial.jpg` | `view=river&weather=clear`, 420 m up | crater lakes |
| `metro-oblique.jpg` | `city/vanilla/city.html` with `size: 'metropolis'`, 280 m up, 1.4 km out | skyline with mountains |
| `town-oblique.jpg` | `city/vanilla/city.html` (town), 75 m up | residential street |

Re-capture: start the dev server, then from the repo root run
`node .scratch/common/research/aerial-photo-critique/capture-aerial.mjs "<url>" out.jpg <setup.js> 1600 900 gpu`.
Keep headless GPU captures to one or two at a time: twelve-plus parallel WebGPU Chromes wedged the NVIDIA driver on
2026-12-10, and a metropolis page ran out of the 8 GB card's memory while other sessions were capturing.

## What the photos have and we don't

Ranked by how much each closes the gap at aerial range:

1. **Coast character** (biomes 94): every shore is the same constant-width tan sand ribbon. Photos show rocky
   headlands, black sand, gravel spits enclosing lagoons, sea cliffs and stacks.
2. **Surf from the air** (water 87): the sea is one tiled ripple with no breaking-wave whitewater bands and no
   shallow-to-deep colour shift. Surf lines are the single strongest coastal cue in the peninsula photo.
3. **Mountains** (biomes 95): far silhouettes are faceted, the strata read as regular horizontal pastel stripes (also
   as contour terraces on grassy hills), and there are no snowcaps, gullies, talus fans or arêtes.
4. **City massing** (city 55): downtown is a block of near-identical blue glass prisms of similar height that drops
   straight to one- and two-storey houses. No mid-rise ring, setbacks, podiums, crowns or mixed materials.
5. **Residential fill** (city 56): flat-roofed boxes on oversized empty lawns. No pitched roofs, street-tree canopy,
   garages, fences, driveways or parked cars. In the photos tree canopy covers about half of every suburb.
6. **Recognisable places** (city 57): only church, town hall and water tower exist. No stadium, campus quad,
   waterfront park, piers or ferry terminals, rail yard, amusement park, or bridges read from the air.
7. **Seasons** (trees 05): every tree has one fixed leaf colour. No autumn reds and yellows, and no bare winter
   crowns under snow.
8. **Light** (sky 04): `weather=clear` still renders a flat grey overcast with no sun shadows at 1 km. The photos rely
   on low raking sun, alpenglow, cloud shadows on the ground, sun shafts and cap clouds over peaks.

What already holds up: aerial-perspective haze, the cloud deck in the city demo, coastline shapes and lagoons from
the continent noise, and river meanders.

- [ ] Child tickets water 87, biomes 94, biomes 95, city 55, city 56, city 57, trees 05 and sky 04 resolved
- [ ] An "aerial" view preset in `world.html` and the city demo, using the framings in `setup/`, so these shots are
      one URL each
- [ ] Re-capture all six shots and add before/after pairs here

## Comments

- **2026-12-10** — Filed from the aerial photo critique. Also seen: thin dark streaks above the shore at the right of
  `coastal-aerial.jpg` (looks like a bird flock or power line with no visible poles; unexplained), and a
  straight-walled river trench in `river-aerial.jpg` (logged on biomes 88).
- **2026-12-10** — Gemini 4 Neon review landed: `.scratch/common/research/aerial-photo-critique/gemini-4-neon-review.md`. Scores are 1.5–2.5/10 per aerial pair and 4.5/10 for the ground baseline. Findings went to sky 04, city 55 and 56, biomes 95 and water 87, each with its confirmed or unverified state. Corrections to this ticket:
  - The city cloud deck doesn't hold up. Gemini sees stretched, low-frequency blobs with edge banding in `metro-oblique.jpg` (unverified).
  - Missed here: the world demo culls all scatter at `maxDistance: 280` (`world.ts:838`, confirmed) and only uses tree impostors with `?impostors` (`world.ts:818`, confirmed). Nothing grows past 280 m from the air.
  - Missed here: a horizon seam at the far left of `world-coastal-default.jpg`, and terrain showing through the river in `coastal-high.jpg` (both unverified).
  - The three cheapest wins, about 75 lines in total, are listed in the report's summary.
