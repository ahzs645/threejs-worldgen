# 65: Task: forest baseline — reference shots, fps and per-tier cost

**Map:** [Forests from ground to orbit](../map.md)

**Type:** task (AFK)

**Status:** resolved

**Blocked by:** None (can start immediately).

## Question

What does the forest situation measure today? Capture the reference views every later ticket will compare against: gallery overview, world.html, three createDemoWorld demos (e.g. city, vehicles, fauna), and planet views at 1 km, 10 km, 100 km and orbit — each with fps (WebGPU and ?webgl), visible tree instances, triangles and draw calls, with impostors off and on. Also measure the marginal cost of trees per tier (mesh, simplified, impostor) so the budget split can be decided.

## Acceptance

- [x] Shot sheet with every reference view and its numbers in `.scratch/common/research/forest-baseline.md` (screenshots in a temp dir, linked from the ticket, not committed)
- [x] Per-tier cost table (fps delta per 10k instances, per backend)
- [x] The headless capture recipe written down so later tickets reproduce the exact views

## Comments

- **2026-12-08** — Charted by `/wayfinder` from Alice's forest request (common 63).
- **2026-12-08** — Claimed and resolved by the P-9 baseline agent.
  - **Captured:** 14 jobs (18 views) × WebGPU and `?webgl`, 3 fresh launches each, capped at 60 Hz; an uncapped
    GPU-time sheet; paired visible/hidden tier toggles (3 runs per backend).
  - **fps (capped, WebGPU / WebGL):** gallery 26 / 59.5, world coastal 22 / 59.6, world forest 21 / 56 (34 / 59.6
    with impostors), city 52 / 50, vehicles and fauna 59.5 / 59.5, heightfield ground 59.4 / 40, planet 1 km to orbit
    59.5 / 59.5.
  - **Load:** CPU load average 10–42 median per pass, with bursts to ~600 from another project's job; the 3070 was
    shared with up to four other agents.
  - **Evidence:** asset at [`research/forest-baseline.md`](../research/forest-baseline.md), harness and job files in
    [`research/forest-baseline/`](../research/forest-baseline/). Screenshots (not committed):
    `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/p9-forest-baseline/`
    (`contact-planet-webgpu.jpg`, `contact-demos-webgpu.jpg`, `<job>--<view>--<backend>.jpg`).
  - **Found and filed:** [common 79](79-gallery-and-world-pages-cost-2x-gpu-on-webgpu.md). The gallery and world
    pages need ~2× the GPU time on WebGPU that they need on WebGL (27–38 vs 12–16 ms), which explains their 20–34 fps
    WebGPU cap. It is not tree-related.
  - **Debug hooks added**, both opt-in: `?forestdebug` (`exposeScatterForDebug` in `example/shared/demo-shot.ts`,
    called from `demo-world.ts`, `gallery.ts` and `world.ts`) and `?impostors` on any createDemoWorld page.

## Answer

Baseline captured on base `b8f3d17` on an RTX 3070 in headless Chrome at 1280×720. All values are medians of 3 runs
on a shared, loaded machine. The full sheet, the per-tier tables and the capture recipe are in
[`research/forest-baseline.md`](../research/forest-baseline.md).

**Reference views.** Each line gives capped fps (WebGPU / WebGL), trees T0 / T1 / T2 in ring, and triangles per frame:

- gallery overview: 26 / 59.5; 0 / 34 / 0; 1.4M. With impostors: 20 / 59.5; 0 / 3 / 31; 1.0M.
- world coastal: 22 / 59.6; 6 / 258 / 0; 4.1M. With impostors: 53 / 59.6; 6 / 58 / 200; 2.4M.
- world forest valley: 21 / 56; 38 / 1020 / 0; 13.5M. With impostors: 34 / 59.6; 38 / 378 / 642; 7.7M. This is the
  heaviest tree view.
- city: 52 / 50. No scatter trees: 300 city street trees. 8.2M triangles. 1656 / 224 draws (BatchedMesh is per-item
  draws on WebGPU).
- vehicles: 59.5 / 59.5; 0 / 17 / 0 (with impostors 0 / 0 / 17).
- fauna: 59.5 / 59.5. No trees in view.
- heightfield (planet) ground: 59.4 / 40 (WebGL 37–40 fps in 2 of 3 runs); 0 / 404 / 0; 6.5M. With impostors: 59.5 / 59.5;
  0 / 9 / 395; 1.4M.
- planet at 1 km / 10 km / 100 km / orbit: 59.5 on both backends. **0 trees.** 117 / 60 / 46 / 30 draws; 0.39 / 0.28 /
  0.25 / 0.21M triangles.

**Per-tier GPU cost per 10k trees** (WebGPU; WebGL in brackets), with the fps lost from a 60 fps frame:

- T0 full mesh: **94 ms** (≤ 256); 51 fps; 9.4 µs per tree including the shadow pass.
- T1 today's simplified mesh: **28 ms** (20–33); 38 fps; 2.8 µs per tree.
- T2 impostor: **≈ 0, at most 0.7 ms** (≤ 0.9); 24.8k impostors out to 1.5 km stay within the noise.

Mesh cost tracks triangles at 0.23–0.43 ms per 1M pool triangles.

**What later tickets should take from this:**

- Trees stop at 190–360 m today, and nothing forest-like shows from 1 km up. That is the T3–T5 gap.
- T1 is today's real cost, because pools are not frustum-culled: 404 trees are drawn for 11 on screen.
- T2 at the plan's 1.5 km ring is cheap on the GPU but costly on the CPU:
  - ~10 s of main-thread tile generation (2097 tiles);
  - 2–4 ms of refresh per metre moved at 25k instances;
  - an impostor bake that adds 3–6 s to WebGPU load (~1 s on WebGL).
- So the budget split should go to culling, a ≤ 3k-tri T1, and streaming or refresh work, not to fewer impostors.
- Each page has a fixed GPU floor that the forest sits on: ~11–15 ms on createDemoWorld pages (both backends, ground
  to 100 km), and 27–38 ms on the gallery and world pages on WebGPU, a backend gap filed as common 79.
