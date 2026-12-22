# 116: Impostors to 1.5 km (T2)

**Status:** in-progress
**Blocked by:** [114 — Far mesh and crossfade (T1)](114-far-mesh-and-crossfade.md), [115 — Scatter tile pyramid and slabs](115-scatter-tile-pyramid-and-slabs.md)

Parent: [common 109](109-spec-forests-from-ground-to-orbit.md). Bake octahedral impostors per species and variant, lazily on first use, and cache them in IndexedDB. Draw T2 out to 1.5 km (1 km on WebGL2). The ground under dense stands is darker.

## Acceptance

- [ ] Impostors are baked on first need and come from cache on reload
- [ ] T1→T2 crossfade with no pop
- [ ] Lighting on impostors matches the meshes at the hand-off distance
- [ ] Ground under stands is darker
- [ ] Gate 110 passes on both backends

## Comments

- **2026-12-13** — 114 and 115 are done, so this is unblocked, but the coordinator is holding it until
  [137](137-far-flora-impostors-read-fuller-than-their-meshes.md) lands: both change `packages/scatter/src/impostor.ts`
  and the impostor bake, and 137's findings (atlas size, crown thinning) feed this ticket.
- **2026-12-13** — 137 is done (`d9dbed47`, trees leaf material only; `impostor.ts` untouched). Its last comment lists
  what this ticket should carry forward: bake leaves with `cutout: true`, store coverage rather than a binary cutout if
  the atlas is supersampled and read it without three's alpha-to-coverage ramp, the remaining smoother / paler look at
  the hand-off (bake `scatterParams`, impostor SSS, no self-shadow) and the 32 px-per-view atlas.
- **2026-12-13** — Released from the hold (137 done). Claimed by the forest coordinator; a delegated agent is on it.
