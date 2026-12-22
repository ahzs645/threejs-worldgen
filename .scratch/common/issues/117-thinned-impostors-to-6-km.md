# 117: Thinned impostors to 6 km (T3)

**Status:** ready-for-agent
**Blocked by:** [116 — Impostors to 1.5 km (T2)](116-impostors-to-1-5-km.md)

Parent: [common 109](109-spec-forests-from-ground-to-orbit.md). Draw rank-thinned impostors out to 6 km. Each instance has a stable rank, so thinning removes the same trees every time. On WebGPU, a compute pass culls and writes indirect draw arguments.

## Acceptance

- [ ] Thinning is stable: trees don't flicker as the camera moves
- [ ] Visual density stays even through the T2→T3→T4 hand-off (shot)
- [ ] WebGPU uses compute culling with indirect draws; WebGL2 falls back to CPU tile culling
- [ ] Gate 110 passes; on WebGPU the main thread spends ≤1 ms on forest per frame
