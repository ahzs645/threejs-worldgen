# 16: Ragdoll joint limits and motors (threejs-ragdoll)

**What to build:** Give every ragdoll joint limits on how far it can bend or move; for example, the leg's cone can only rotate so far. Then add motors inside the joints. Depending on motor strength, a joint may only get halfway to the target pose, or, with a very strong motor, simply play the animation. If something blocks a motor, the joint still interacts with the environment.

**Blocked by:** None (can start immediately).

**Status:** resolved

- [x] Behaviour described in the imported issue body is implemented

**Type:** task · imported from GitHub

## Imported issue

- Imported from: [#29](https://github.com/AskAlice/threejs-worldgen/issues/29)
- State: OPEN
- Milestone: threejs-worldgen · M3 — Characters (CHARACTERS.md)
- Labels: enhancement, ready-for-agent, story, project:threejs-worldgen, area:characters
- Packages: shared
- Opened: 2026-10-13

## Request

Give every ragdoll joint limits on how far it can bend or move; for example, the leg's cone can only rotate so far. Then add motors inside the joints. Depending on motor strength, a joint may only get halfway to the target pose, or, with a very strong motor, simply play the animation. If something blocks a motor, the joint still interacts with the environment.

Per CHARACTERS.md: low-res collision proxies per bone with a mass table; swing-twist (elliptical cone) and hinge limits for every major joint; PD motors driving toward a clip pose with per-bone strength and strength-over-time curves; Jolt adapter (Rapier fallback). Tests: swing-twist decomposition, limit clamping, PD convergence.

---
<sub>Migrated from Linear ASK-27 · created 2026-10-09 by Alice Knag · </sub>
<!-- linear-id: ASK-27 -->

## Comments

- **2026-12-08** — Reconciled against working tree: nothing has been implemented. There is no `threejs-ragdoll` workspace under `packages/` (only biomes, city, fauna, grass, heightfield, particles, props, scatter, sky, trees, vehicles, water, wave-function-collapse, weathering and worldgen), and nothing in `packages/*/src` or `example/` matches `ragdoll` or swing-twist. Everything still remains: collision proxies, swing-twist and hinge limits, PD motors, the Jolt/Rapier adapter and the tests.
- **2026-12-08** — Built `packages/ragdoll` (`threejs-ragdoll`, with `threejs-ragdoll/react`). A humanoid of 15 capsule
  proxies with Winter's mass table on 14 joints: elliptical swing-twist cones with asymmetric ranges (AAOS), twist
  ranges and hinges (knees, elbows), left side mirrored. Motors are compliant angular constraints towards the target
  pose clamped into the limits, stiffness `strength · (2π·motorFrequency)² · I(subtree)`, capped at each joint's peak
  torque, with per-body strength and strength-over-time curves (`limp`, `stunned`, `writhe`, `brace`, `full`). The
  solver is an own deterministic XPBD solver (substeps, ground contact with friction against any height function,
  self-collision), no new dependency: the CHARACTERS.md Jolt/Rapier adapter is not built, and colliders beyond the
  ground are common 77. 22 tests in `packages/ragdoll/test/ragdoll.test.ts`: swing-twist decomposition, cone / twist /
  hinge clamping, a weak motor reaching part of the pose and a strong one all of it (forearm and whole humanoid), a
  torque-capped motor giving in, a blocked motor pressing on the ground, limp and powered drops never gaining energy and
  settling inside their limits, rough ground not launching it, bit-identical determinism. Demos
  `example/ragdoll/vanilla/ragdoll.html` and `react/ragdoll-r3f.html` (panel manifest `ragdoll.panel.ts`, drops onto
  the demo globe, poses and strength curves, `?freeze=<s>` for screenshots), listed in `example/demos.html`. Measured
  with the harness: 59.9 / 59.8 fps WebGPU (vanilla / R3F) and 60.3 / 44.3 fps WebGL. Found while building it: the
  demo globe's height is noisy near its pole origin (biomes 89); the ragdoll now caps ground depenetration at 2 m/s
  and samples the ground on a 10 cm grid (`groundCell`). Follow-ups: common 77 (colliders, contact reports), common
  78 (landing page and thumbnail).
