# 51: MPM and particles pages run at 1.6–6 fps

**Status:** ready-for-agent
**Blocked by:** None (can start immediately)

Parent: [common 106](../../../common/issues/106-every-demo-above-30-fps.md). Steady state on a 3070 at 2.2 MP:

| page | fps | JS ms/frame | GPU ms/frame |
|---|---|---|---|
| particles | 1.6 | 805 | 108 |
| mpm-water | 3.7 | 294 | 59 |
| mpm-snow | 3.9 | 271 | 54 |
| mpm-lava | 4.8 | 222 | 70 |
| mpm | 5.4 | 197 | 14 |

The `-r3f` pages are similar.

Profiles:
- **particles:** 6.8 s of each 6 s window is blocked in `GPUQueue.submit`, so the CPU waits on the GPU. `sort` at `packages/particles/src/system.ts:421` takes 1.1 s on the CPU.
- **mpm-water:** `fluid-surface.ts:543 render` takes 3.1 s, mostly inside `submit`.
- **mpm:** dominated by `writeTexture`; see common 107.

Also: the GPU-time figure (14–108 ms) counts render/compute passes only, so the real GPU load is likely higher. The particle count or the simulation substeps are probably too high for 2.2 MP.

## Acceptance

- [ ] Find what's GPU-bound (pass labels, substeps, particle count, fluid-surface resolution) and what blocks `submit`
- [ ] Move or remove the per-frame CPU `sort` (GPU sort or sort every N frames)
- [ ] Every particles/MPM page ≥ 30 fps on the 3070 at 2.2 MP
