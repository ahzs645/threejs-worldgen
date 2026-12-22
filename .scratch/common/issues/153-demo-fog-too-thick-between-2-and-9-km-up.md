# 153: Demo fog too thick between 2 and 9.5 km up

**Status:** needs-triage
**Blocked by:** None (can start immediately)

Found while ruling out the fog for [140](140-white-ground-band-far-from-the-demo-origin.md). It is not the cause of
140. In the demo fog node (`example/shared/demo-world.ts`, about line 905, and its near copy in
`example/shared/shared.ts`, about line 285), the optical depth is `fogDensity · dist · startDens · heightFactor`:

- `startDens = exp(−camY / H)` uses `camY = clamp(camAlt, −40, 2000)`.
- `heightFactor` uses `dy = (fragAlt − camAlt) / H`, with the camera altitude **unclamped**.

Above 2 km the two disagree. Looking at the ground from 4 km (H = 200 m):

| Model | `startDens · heightFactor` |
|---|---|
| Code as it stands | e^−10 · (e^20 − 1) / 20 ≈ 1100 |
| Clamped model | ≈ 0.1 |
| True exponential | ≈ 0.05 |

The fog factor saturates. Only `orbitFade = 1 − smoothstep(1800, 9500, camAlt)` hides it, and that is still 0.8 at
4 km.

Fix: take `dy` from the clamped altitude, in both copies (or one shared helper).

## Acceptance

- [ ] `dy` uses the same clamped camera altitude as `startDens` in every copy of the fog node
- [ ] Shots at 3 km and 6 km camera altitude on a demo page with the scene fog, before and after
- [ ] Gate 110 passes
