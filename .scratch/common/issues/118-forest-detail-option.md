# 118: `forestDetail` option

**Status:** ready-for-agent
**Blocked by:** [113 — Canopy shading at distance (T4)](113-canopy-shading-at-distance.md), [117 — Thinned impostors to 6 km (T3)](117-thinned-impostors-to-6-km.md)

Parent: [common 109](109-spec-forests-from-ground-to-orbit.md). Add a `forestDetail` option (low / medium / high / ultra) that sets tier distances and densities, with defaults per backend. On WebGL2, canopy shading takes over earlier.

## Acceptance

- [ ] The option is documented and exposed in the demo UI and the URL
- [ ] Each level stays within its stated budget on gate 110
- [ ] WebGL2 defaults keep the main thread ≤2 ms on forest
- [ ] Changing the level at runtime doesn't leak GPU memory
