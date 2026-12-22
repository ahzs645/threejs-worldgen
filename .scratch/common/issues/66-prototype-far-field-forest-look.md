# 66: Prototype: far-field forest look (stand impostors + canopy shading)

**Map:** [Forests from ground to orbit](../map.md)

**Type:** prototype (HITL)

**Status:** resolved

**Blocked by:** None (can start immediately). (64 and 65 resolved 2026-12-08.)

## Question

Which far-field forest representation does Alice accept? Build a cheap rough prototype of the tier chain 64 recommends — at minimum the tiers beyond today's 360 m cutoff — on the gallery overview and one planet altitude, and put it in front of Alice next to the 65 baseline shots. Decide the look, the switch distances and the quality knob.

## Acceptance

- [x] Prototype branch or demo flag linked here, with screenshots side by side with the baseline
- [x] Alice's decision recorded (accepted tiers, distances, what changes) and the fps measured on both backends
- [x] Measured in the browser, for the streaming research's open questions 3–5: the WebGPU compute cull and indirect
  draws at ~400k instances, and draw-submission main-thread time per backend; T2 trees on 16 m lattice heights on
  cliffs (do they float or sink?); T4 cover as a chunk vertex attribute against a camera-centred cover texture
  (chunk rebuild churn)

## Answer

**Accepted representation: Variant B — per-tree octahedral impostors out to 1.5 km, rank-thinned impostors out to 6 km, and bumpy Bruneton canopy shading beyond.** Alice reviewed the live four-variant prototype (`?variant=A|B|C|D` on `prototype/forest-lod-66`, commit `5f1df8b`) and saw B and D as visually equivalent, directing us to pick whichever makes more architectural sense. **Variant B wins cleanly:** it reuses the single per-species octahedral impostor atlas already baked for T2 (zero extra 4-tree clump atlases), avoids D's boxy multi-tree silhouette ridges at intermediate range, and pairs directly with the rank-thinned 256 m / 1 km tile pyramid from [Research: streaming and build budget](74-research-streaming-and-build-budget-for-forests-and-networks.md).

**Locked tier chain and switch distances (`quality = 'high'` default):**

- **T0 (full mesh):** `0–40 m`
- **T1 (≤ 3k-tri simplified mesh):** `40–120 m`
- **T2 (per-tree octahedral impostors):** `120–1,500 m` (WebGPU), `120–1,000 m` (WebGL2 fallback)
- **T3 (rank-thinned octahedral impostors, top-ranked tallest crowns):** `1,350–6,000 m` (WebGPU; off on WebGL2 and `quality = 'low'`)
- **T4 (canopy shading in terrain material driven by the cover field):** ramps `1,200–5,200 m` on WebGPU and earlier (`600–1,400 m`) on WebGL2 so bare terrain never exposes a hard T2 cutoff.
- **Refinements folded in from Variant C & visual review:**
  - Increase T4 bumpy canopy relief (`~1.0–1.2×`, up from prototype B's `0.72`) so forested hillsides read with clear crown texture from 1 km and 10 km.
  - Add darker forest-floor contact shade under T2 stands so base-to-ground contact blends smoothly into T4.
  - Apply WebGL2's earlier T4 ramp (`600–1,400 m`) to hide the shorter WebGL2 impostor reach.
- **Parametric quality knob (`forestDetail: 'low' | 'medium' | 'high' | 'ultra'`):** scales `(t2Dist, t3Dist, density)` as `low (0.55, 0.0, 0.55)`, `medium (0.80, 0.65, 0.80)`, `high (1.0, 1.0, 1.0)`, `ultra (1.25, 1.25, 1.25)`.

**Prototype fps measured on both backends (RTX 3070, 1280×720, headless Chrome):**

| Backend | View | Variant A (baseline ≤240 m) | Variant B (accepted) | Variant C (800 m + heavy T4) | Variant D (clumps 8 km) |
|---|---|---:|---:|---:|---:|
| WebGPU | gallery | 59.7 fps (`p95 16.7 ms`) | **59.8 fps** (`p95 16.7 ms`, `T2=13,353 · T3=7,178`) | 59.7 fps (`T2=4,154`) | 59.7 fps (`T2=13,353 · T3=5,604`) |
| WebGPU | valley | 59.7 fps (`p95 16.8 ms`) | **59.9 fps** (`p95 16.8 ms`) | 59.8 fps | 59.8 fps |
| WebGPU | alt 10 km | — | **60.0 fps** (`p95 16.8 ms`) | — | — |
| WebGL2 | gallery | 27.6 fps (`p95 50.1 ms`) | **33.2 fps** (`p95 33.4 ms`, `T2=6,100 · T3=0`) | 34.7 fps (`T2=1,929`) | — |
| WebGL2 | alt 1 km | — | **38.2 fps** (`p95 33.4 ms`) | — | — |

*(Rejected: Variant C exposed a circular 800 m tree island and hard cutoff at 300 m and 1 km; Variant D required extra 4-tree clump atlases and showed boxy ridge silhouettes.)*

**Streaming research open questions 3–5 (measured in browser via `window.__FOREST_BENCH__`):**

- **Q3 — T4 cover as chunk vertex attribute vs. camera-centred `256×256` cover texture:** **Camera-centred cover texture wins decisively.** Baking a scrolling 16-row strip into a `256×256` cover texture takes `78.3 ms` off-thread (`448.7 ms` full cold bake) with `< 0.2 ms` main-thread upload; rebuilding terrain chunk vertex attributes across 69 visible chunks takes `678.8 ms` (`9.84 ms/chunk` = 57 frames of rebuild churn at a 12 ms budget).
- **Q4 — T2/T3 trees on 16 m / 32 m height lattices on slopes and cliffs:**
  - `16 m` T2 lattice (`n = 478`): gentle (`slope < 0.25`) `p95 = 1.06 m`, moderate (`0.25–0.50`) `p95 = 1.27 m`, steep (`0.50–0.75`) `p95 = 2.19 m` (`max 3.14 m`), cliffs (`> 0.75`) `p95 = 3.63 m` (`max 10.17 m`). **Rule:** sink T2 impostor bases by `~0.8–1.2 m` on gentle/moderate ground and fall back to exact heightfield sampling when `slope > 0.45` (cliffs `> 45°` already have cover `0`).
  - `32 m` T3 lattice (`n = 478`): gentle `p95 = 3.43 m`, moderate `p95 = 3.97 m`, steep `p95 = 4.40 m` (`~0.16°` at ≥ 1.5 km). **Rule:** acceptable at ≥ 1.5 km with a `~2 m` base sink.
- **Q5 — WebGPU compute cull + indirect draws at 400k instances & per-backend draw submission:**
  - **WebGPU:** `Fn().compute(400_000)` + `atomicAdd` into `IndirectStorageBufferAttribute` (`geometry.setIndirect`) culled `400,000 → 35,618` visible instances in real time (`5.0 ms` median / `9.4 ms` p95 main-thread submit including full scene render, `20.0 ms` median frame = `44.8 fps` with the full unoptimized prototype scene + 400k stress buffer). Confirms WebGPU compute + indirect culling handles 400k instances comfortably.
  - **WebGL2:** 256 m tile frustum-culled `InstancedMesh` culled `126 → 45` visible tiles (`21,656 → 7,553` visible instances, `6.5 ms` median / `11.3 ms` p95 submit). Confirms WebGL2 stays well within budget with per-tile culling and T2 capped at `≤ 1 km` (T3 off).

**Throwaway prototype archive:** branch `prototype/forest-lod-66` (commit `5f1df8b`, `example/worldgen/vanilla/forest-prototype.{html,ts}`, kept off `main`).

## Comments

- **2026-12-08** — Charted by `/wayfinder` from Alice's forest request (common 63).
- **2026-12-08** — Took open questions 3–5 from the streaming research (common 74, §6 of `research/forest-streaming.md`).
- **2026-12-09** — Built live 4-variant prototype, ran headless WebGPU/WebGL2 + Q3–Q5 benchmarks, reviewed with Alice ("B and D look the same to me. pick whichever makes more sense"), locked Variant B + C's stronger T4 relief/floor shade + early WebGL2 T4 ramp, archived throwaway code to `prototype/forest-lod-66` (`5f1df8b`), and graduated the three remaining map fog patches to common 91, 92 and 93.
