# 145: Gallery runs slower when nothing is uploaded per frame (main thread waits in `setIndexBuffer`)

**Status:** ready-for-agent
**Blocked by:** None (154 is fixed)

Parent: [common 106](106-every-demo-above-30-fps.md). Found by [common 107](107-per-frame-writetexture-stalls-in-render.md).
On the worldgen gallery (WebGPU, headless Chrome on the shared NVIDIA machine), the page gets slower once the ocean
stops re-uploading its FFT maps every frame. That happens whenever the ocean's occlusion query finds the sea hidden
(water `Ocean`, `stats.occluded`), which is what 107 wanted.

Measured on 2026-12-13, 5 s per run, load 18–22 on 48 cores:

| gallery | uploads/frame | vsync 60 fps | uncapped rAF | main thread busy |
|---|---|---|---|---|
| FFT on, no occlusion query | ~360 KB | 50.5 fps | 56–67 fps | ~20 ms |
| FFT paused by the occlusion query (shipped) | 0 | 40.3–40.5 fps | 42.5–42.7 fps | ~26 ms |
| FFT stopped and no occlusion query (temporary A/B switch, not committed) | 0 | 40.5 fps | 42.6 fps | ~26 ms |

So it is not the occlusion queries: no uploads at all gives the same frame time. In the CPU profile, the native wait moves
from `GPUQueue.writeTexture` (1.5 s of 5.6 s) to `GPURenderPassEncoder.setIndexBuffer` (2.7 s of 5.6 s), and frames
lock to a steady ~26 ms. heightfield shows the same steady 27.7 ms frames uncapped (40 fps), but it holds 60 fps at
vsync, so only the gallery loses fps in practice.

Suspect: backpressure from Chrome's WebGPU client. The gallery encodes enough commands per frame to fill the client's
transfer buffer, and the renderer then waits for the GPU process. A large `writeTexture` may have flushed the
buffer earlier in the frame and kept the two processes working in parallel. Not confirmed.

## Acceptance

- [ ] Cause found (e.g. a Chrome trace of the GPU process, and draw / `setIndexBuffer` calls per frame on gallery)
- [ ] Gallery holds ≥ 50 fps at vsync with no per-frame uploads, measured with the machine load noted

## Comments

- **2026-12-13** — Triaged by the forest coordinator. Related: [127](127-gallery-on-shared-world.md) moved the gallery onto
  the shared world (shared forests and grass), and its overview view went from 52.7 to 40.4 fps (vanilla WebGL) and
  53.7 to 42.7 (R3F WebGL), main thread ~15 to ~24 ms. Same page, same symptom (more draw work per frame), so this
  ticket covers both: find where the main thread waits (draw / `setIndexBuffer` / pipeline switches per frame), cut
  it, and get the gallery overview to ≥ 50 fps at vsync on both backends. Claimed; a delegated agent is on it.
- **2026-12-13** — First numbers (probe `~/.cache/threejs-worldgen-coord/shots/fix-145/probe145.mjs`: per-frame
  WebGPU/WebGL call counts, a per-object breakdown of `renderer._renderObjectDirect` by pass, GPU timestamps, CPU
  profile; vsync on; one Chrome at a time under the GPU lock; load 16–26 on 48 cores). Gallery `?seed=7` overview:

  | page | viewport | fps | object draws/frame | render passes | `executeBundles` |
  |---|---|---|---|---|---|
  | gallery WebGPU | 1280×720 (gate) | 60 | 567 (377 main, 175 shadow) | 29 | 20 |
  | gallery WebGL | 1280×720 | 34.5 | 578 | – | – |
  | gallery-r3f WebGPU / WebGL | 1280×720 | 58.2 / 33.9 | 578 / 575 | 30 | 20 |
  | gallery WebGPU | 1512×982 @2 (this ticket's harness) | 26.6 | – | – | – |
  | heightfield WebGPU | 1280×720 | – | 216 | 5 | 0 |
  | heightfield WebGPU | 1512×982 @2 | 60 | – | – | – |
  | scatter ground WebGPU | 1280×720 | – | 187 | 9 | 0 |

  - The exhibits are a third of the draws: two `suburban-modern-farmhouse` (29 meshes each) and two
    `rural-machine-shed` (19 each), Blender catalog GLBs, are 116 + 69 draws/frame (main + shadow); props 34,
    vehicles 28.
  - Runtime A/B on the same page (`&x=`), 1512×982 @2 WebGPU: hiding the exhibits takes 26.6 → **57.8 fps**; the sun
    shadow off 26.7, the scatter off 28.5. WebGL 1280×720: exhibits hidden 34.5 → 40.1; exhibit shadows off 35.0, grass
    off 34.9, scatter off 36.0, ocean and rivers off 34.1, sun shadow off 33.7.
  - The stall this ticket saw is pixel-bound: at 1280×720 WebGPU holds 60 with no wait, at 2× DPR the main thread
    waits 20 ms/frame in `setIndexBuffer` (or `setPipeline` with the exhibits hidden). GPU timestamps (summed per
    pass, so they overstate): gallery 44.9 ms/frame vs heightfield 24.5 at 2× DPR. So this is the GPU (or Chrome's
    GPU process) falling behind, not the main thread.
  - Suspect inside the exhibits: their GLBs carry `KHR_materials_transmission` (`Window Glass` 1.0, `Bulb Glow`
    0.65; 28 of 44 catalog GLBs and 100 of 196 module GLBs do, by design since common 31). three r186 renders every
    transmissive material by copying the framebuffer and rebuilding its full mip chain on every render
    (`viewportOpaqueMipTexture` for the front, `viewportMipTexture` for back sides): that is the 20 `executeBundles`
    (mip levels) and the 20 extra render passes the gallery has and heightfield and scatter don't. Confirming next.
  - WebGL also spends ~25 ms/frame of the main thread in native `(program)` at the root, outside any GL call; the
    main thread is never idle there. Tracing the GPU process next.
- **2026-12-13** — Second round (same probe, GPU lock, load 16–28 on 48 cores). Corrections and what is ruled out:
  - **Transmission is not it.** Turning transmission off on every exhibit material (`&x=notrans`) gives 26.6 → 27.1 fps
    at 1512×982 @2 and saves ~3 ms of the ~20 ms the exhibits add (GPU timestamps 45.8 → 42.9 ms/frame). The 20
    `executeBundles` are its mip chains, but they are cheap.
  - **The WebGL `ReadPixels` stall was the probe's own Chrome flags**, not the page: the probe launched WebGL pages with
    the WebGPU-only `--disable-vulkan-surface` / `--enable-unsafe-webgpu`, which the gate leaves out for WebGL. With
    the gate's flags (1280×720, load ~25): heightfield 60, gallery hills 60, gallery overview **42.3 / 53.4**, R3F
    overview 47.6 / 42.9, gallery overview with the exhibits hidden **60**. So WebGL has the same cause as WebGPU: the
    exhibits.
  - Not it either (1512×982 @2 WebGPU, fps or GPU ms/frame vs 26.1 fps / 45.4 ms): clearcoat off 28.3, sheen off 28.0,
    every exhibit material `FrontSide` 27.7, anisotropy 1 on all 96 anisotropic exhibit textures 47.4 ms, every exhibit
    texture swapped for a 1×1 copy (same shaders) 45.3 ms. The exhibit textures are all ≤ 512² with full mip chains.
    (Nulling the maps looked like a win, 52 fps, but threw in `TextureNode.update` and stopped rendering: discarded.)
  - **Per-exhibit sweep** (GPU ms/frame with one exhibit hidden at a time, 60 frames each): all 48.3, none 25.2;
    single hides range 43.1 (farmhouse) to 52.8 (airplane), i.e. no single exhibit carries it, and hiding vehicles or
    props one at a time does not help while hiding all vehicles and props together takes 26.6 → 38.5 fps. The cost is
    shared by the exhibits, not additive per exhibit. Narrowing by category and mesh kind next.
- **2026-12-14** — Third round (1512×982 @2 WebGPU unless noted, vsync fps, GPU lock, load 20–40 on 48 cores; shots and
  logs in the coordinator's `shots/fix-145/`, `b5`–`b9`).
  - **Correction to the second round:** the per-pass GPU timestamps measure queueing latency, not GPU work (the main
    pass reads ~34 ms per render in every variant, including the 60 fps one), so the "GPU ms/frame" figures above and
    the per-exhibit sweep built on them don't hold. From here on: fps at vsync, Chrome traces of the GPU process, and
    `Queue::Submit` time.
  - GPU-process trace (`gpu.dawn`): `CrGpuMain` is ~99% busy either way; `Queue::Submit` takes 8.0 ms on average (4
    per frame, ~32 ms/frame) with the exhibits and 3.5 ms (~14 ms/frame) without. `vkQueueSubmit` blocks because the
    GPU is behind; the renderer's main thread then waits wherever the command buffer fills (`setIndexBuffer`,
    `setVertexBuffer`, `writeBuffer`, `getCurrentTexture`). The GPU is the limit, and it is pixel-scaled: at 1512×982
    @1 the overview holds 60 with or without the exhibits.
  - Hiding exhibit groups (fps; base 26–28, none 58–60): only vehicles 45.7, only Blender buildings 40.1, only props
    38.5; node materials hidden 39.7, standard 30.7, physical 28.8; terrain hidden 37.9, grass 29.7, ocean and rivers
    26.3.
  - **The cost is not the exhibits' own pixels.** Every exhibit scaled ×0.001 in place (same draws, same materials,
    a few pixels each): 26.3 / 26.8 fps. Drawing them last (`renderOrder` +10) 28.1 / 26.0, or first 26.4: no change,
    so they don't slow what is drawn after them (early-Z) either. WebGL 1280×720 with the gate's flags: 54.6 / 54.0,
    exhibits last 54.6 / 53.6.
  - So each exhibit draw costs GPU time that scales with the render target, not with its coverage. Measuring
    exclusive GPU time per pass (each pass's end minus the previous pass's end) and per-frame pass/copy counts with
    and without the exhibits next.
- **2026-12-14** — Stopped at the evidence (delegated agent). Nothing committed outside `.scratch/`.
  - **Blocked.** On main since `a0a30645` the gallery overview hangs the renderer within 20 s or crashes it (filed as
    [154](154-gallery-renderer-hangs-or-crashes-after-framing-the-overview.md)), and the machine sat at load 50–150.
    Every measurement after the rebase timed out, so the two experiments below never ran. The exhibits also changed
    (`f384650a`: seed 7 now opens with a different set), so the fps above are for the old set.
  - **Where it stands.**
    - Exhibits cost GPU time per draw, scaled by the render target (1× holds 60, 2× drops to 26–28).
    - That cost doesn't depend on their size on screen, their draw order or any one material type.
    - Node-material meshes cost ~4–5× a standard one: hiding the 57 node meshes gains ~11 ms, the 84 standard
      ~3.4 ms, the 28 physical ~1.3 ms.
    - The mechanism isn't pinned.
  - **Two experiments, scripted and not yet run** (both in the coordinator's `shots/fix-145/`):
    - `batch11.sh` tells whether the cost is in the draws, the shadow pass or the material variety: exhibits moved
      50 km away (no draws), shadow-only, shadows off, one shared plain material, half the meshes hidden.
    - The `#gpu` mode now records each pass's exclusive GPU time (end minus the previous pass's end) instead of the
      latency-bound begin/end.
  - **Options, with cost estimates:**
    1. Finish the mechanism: run `batch11.sh`, then bracket the exhibit draws with in-pass timestamps
       (`chromium-experimental-timestamp-query-inside-passes`). Needs 154 fixed and load < ~30. ~2–3 h of
       GPU-lock time and ~2 h of work. This decides between 2 and 3.
    2. Fewer exhibit draws: merge each Blender GLB's primitives by material when the template loads (city
       `loadBlenderAssetTemplate`). Farmhouse 29 → ~8 draws, shed 19 → ~6. ~0.5–1 day with visual parity shots
       of every catalog asset. Pays only if the cost is per draw.
    3. Cheaper vehicle materials at a distance: the vehicles' `MeshPhysicalNodeMaterial` (clearcoat, anisotropy,
       noise relief, `perturbNormal`) is the costliest per mesh. A distance LOD in `threejs-vehicles`: ~0.5 day.
    4. Workaround, not a source fix: cap the gallery's pixel ratio at 1 (holds 60 at 1512×982 @1). ~1 h. Real
       users already get the adaptive pixel ratio, which `shot=` turns off.
  - **Gate viewport today** (1280×720 @1, gate flags, load ~22, old exhibit set): WebGPU vanilla 60, R3F 58.2;
    WebGL vanilla 54.6 / 54.0 (above the 48.7 baseline and 127's 40.4), R3F 47.6 / 42.9 (b3). So 127's
    WebGL overview is above 50 for vanilla only.
  - Leaked headless Chromes found along the way: one of this probe's (7 h, idle; killed by PID) and one from the
    coordinator's `demo-probe.mjs` (`wg-perf-*`, ~110% CPU for 11 h; left for its owner).
- **2026-12-14** — 154 is fixed (`f55d0a88`), so this is unblocked. Re-measure first: 126 changed the seed-7 exhibit set.
  The fps work needs the machine below ~30 load (it was 65–96 when this note was written); the coordinator holds it
  until then. At 2× the gallery is under the 30 fps floor (26–28), so this stays a priority.

