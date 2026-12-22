# 83: Water demo boat is toy-sized next to the grass

**What to build:** The moored sailboat in `example/water/vanilla/water.ts` was modelled at half real size (4.6 m hull,
5.2 m mast), so from the coast view it read as a toy next to the 0.3 m steppe grass blades in the foreground. Bring it
to a real cruising sloop (~9 m LOA, ~3.6 m beam, ~10 m mast).

**Blocked by:** None (can start immediately).

**Status:** resolved

## Acceptance

- [x] Boat dimensions match a real ~9 m sailboat (hull, beam, mast) in both flat and planet coast modes
- [x] Boat still floats at the waterline (no sinking or hovering) and the scene stays >= 30 fps
- [x] Coast-view screenshot shows the boat at believable scale against the foreground grass

## Comments

- **2026-12-08** — Reported by Alice from a `water.html` coast-view screenshot: "the boat is tiny relative to the size
  of the grass blades". Fixed with `boat.scale.setScalar(2)` after assembly (`example/water/vanilla/water.ts`, below
  `boat.add(...)`): 9.2 m hull, 3.6 m beam, 10.4 m mast. Placement code positions the group origin at the surface
  (+0.16/+0.18 m), so the 2.3 m hull sits half submerged (1.15 m freeboard). Headless WebGPU capture of the coast
  view: 55.4 fps avg (60 fps steady, err=0). The sparse-grass half of the same report is grass #03.
