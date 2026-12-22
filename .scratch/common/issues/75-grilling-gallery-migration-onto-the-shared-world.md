# 75: Grilling: moving the worldgen gallery onto the shared world path

**Map:** [Forests from ground to orbit](../map.md)

**Type:** grilling (HITL)

**Status:** resolved

**Blocked by:** None (can start immediately).

## Question

Should `example/worldgen/vanilla/gallery.ts` move onto `createDemoWorld` so it gets the decided forests, corridors, creeks and settlements, and on what terms? Today it disables the shared trees and keeps its own arid species list. Decide with Alice what the gallery is for (a seeded world showcase, an arid-world showcase, a regression view), which of its own settings survive (the arid list, camera paths, its planet framing), whether it keeps a separate preset, and which gallery views become reference shots.

## Acceptance

- [x] Decision on migrating the gallery and what it keeps
- [x] A one-line gist added to the map's Decisions so far

## Answer

Decided with Alice, 2026-12-08.

**Facts first:** `gallery.ts` already calls `createDemoWorld`, but with `omit: ['props', 'vehicles', 'trees',
'scatter', 'grass']`. It then builds its own flora layer (`GALLERY_SPECIES`: an arid woodland group, fern, juniper and
others, `maxDistance` 190 m, a custom `density` function) and its own grass (`utahSteppe`), keeps flora clear of placed
assets and a 22 m ring around the camera, and opens on seed 7. That is why its hills read bare in Alice's original
screenshot.

**The gallery gets the shared world plus an asset layer.** It stops omitting trees, scatter and grass and gets the
full shared world: forests, corridors, creeks and settlements, decided by biome like every other demo. It keeps only
what makes it a gallery: the asset list, placing and spawning, the focus and overview cameras, and a clearing around
each placed asset and its inspection sightline (fed to the cover field as clearing input). `GALLERY_SPECIES`, its
density function and its own grass are deleted. (Rejected: keeping its own sparse flora outside the spec; an open
low-cover preset by default.)

**Reference shots from the gallery (four, fixed):** the seed-7 start overview; Alice's original bare-hills view, with
its camera recorded as a URL parameter; a 1 km aerial over the gallery area; and a focus view of one placed asset
standing in forest. Each is captured on WebGPU and `?webgl` with fps, and joins the map's verification shot list.

## Comments

- **2026-12-08** — Graduated from the map's "Gallery migration" fog.
- **2026-12-08** — Resolved in the coordinator session (migrate with an asset layer; four reference views).
