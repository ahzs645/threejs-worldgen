# 135: Crowd demo reported broken, not reproduced

**Status:** needs-info
**Blocked by:** None (can start immediately).

The maintainer reported the crowd demo as broken on 2026-12-13, with no symptom given. Neither page reproduces it here
on origin/main 34115c1.

Tried, all with 0 console or page errors, ready in 3–16 s, crowd visibly running and ragdolling:

- `crowd/vanilla/crowd.html` and `crowd/react/crowd-r3f.html` on the live site (WebGPU)
- the same pages on a dev server: WebGPU at 1x and 2x DPR, `?webgl`, and over plain-HTTP LAN (no `navigator.gpu`,
  so WebGL2), repeated cold loads
- `ragdoll/vanilla/rooftop.html` (the crowd on the skyscraper), in case that was meant

Needed: the browser, the URL, and what goes wrong (blank page, error text, frozen agents, low fps, wrong look).

- [ ] Symptom and environment recorded here
- [ ] Reproduced, fixed, and checked on the live site

## Comments

- **2026-12-13** — Filed. Headless Chrome on NVIDIA (RTX 3070/2080 Ti, driver 620.85), WebGPU and WebGL2.
