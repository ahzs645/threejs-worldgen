# 91: Far creek ribbons show small gaps on WebGL

**Status:** needs-triage
**Blocked by:** None (can start immediately)

Since [common 147](../../../common/issues/147-distant-creek-ribbons-break-into-dashes.md), creeks at 80–500 m camera
height draw as continuous lines on WebGPU. On WebGL, the same views still break a few creeks 0.5–1.2 km away into
pieces. The gaps are short, 4–40 px, with no tree or rise in front of them. Before 147, these creeks did not show at
all on either backend.

Seen in the scatter sandbox, 20 s settle, vanilla and R3F alike
(`~/.cache/threejs-worldgen-coord/shots/forest-147/after4-settle20/*-webgl/`):

- `creek-500m.png`: the far-left creek at about 1.1–1.2 km has two gaps (about 4 and 16 px). WebGPU draws it whole.
- `pond-80m.png`: the two creeks along the horizon, about 0.45–0.7 km away, break into pieces. WebGPU draws them
  whole.
- `creek-80m`, `creek-200m` and `marsh-150m` (vanilla) match WebGPU.

What it is not: depth-buffer precision. The demo gives WebGPU a reversed depth buffer and WebGL a standard one
(`example/shared/demo-world-config.ts`), but with the globe's near plane (0.025 × clearance, about 12.5 m at 500 m and
1.5 m at 60 m) a 24-bit step at those distances is 0.6–2 cm. The ribbon's lift margin there
(`creekRibbonLift`: `over + 0.05 + 0.0005·d`) is 0.2–0.6 m.

Where to look next:

- The water material reads scene depth for thickness and edge softness (`createWaterMaterial`, via the `WaterPrepass`
  at half resolution or the renderer's own readback). A thin far ribbon whose depth sample lands on the ground in
  front of it would turn fully clear. Check what WebGL reads there, compared with WebGPU.
- Whether the terrain draws the same surface on both backends at those distances (LOD, geomorph).

## Acceptance

- [ ] Cause found and written here
- [ ] `creek-500m` and `pond-80m` on WebGL show the same continuous creeks as WebGPU, from the same cameras
- [ ] No change on WebGPU or near the camera

## Comments

- **2026-12-14** — Filed by the 147 agent from the round-4 shots. Depth precision was ruled out by calculation
  (probe: `ground distance` and `24-bit depth step` per pixel, scratch `probe-raydist.ts`).
