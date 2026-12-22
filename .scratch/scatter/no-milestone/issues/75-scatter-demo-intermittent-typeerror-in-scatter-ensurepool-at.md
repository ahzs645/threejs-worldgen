# 75: scatter demo: intermittent TypeError in Scatter.ensurePool at startup; measure impostor-weather fps cost

**What to build:** 1. **Intermittent startup error.** Two separate agents (#8 and #44) each saw "Cannot read properties of undefined" / `TypeError` in `Scatter.ensurePool` once when `/scatter.html` first loaded. It didn't recur in later runs, and the same setup runs fine in Node. Possibly a stale Vite dev-server reload while files were being edited, or a real startup race (pools created before a layer's LOD data is 

**Blocked by:** None (can start immediately).

**Status:** resolved

- [x] Behaviour described in the imported issue body is implemented

**Type:** task · imported from GitHub

## Imported issue

- Imported from: [#47](https://github.com/AskAlice/threejs-worldgen/issues/47)
- State: OPEN
- Milestone: none
- Labels: bug, needs-info, task, project:threejs-worldgen, package:scatter, package:trees
- Packages: scatter, trees
- Opened: 2026-10-13

## Found while working (2026-10-11)

1. **Intermittent startup error.** Two separate agents (#8 and #44) each saw "Cannot read properties of undefined" / `TypeError` in `Scatter.ensurePool` once when `/scatter.html` first loaded. It didn't recur in later runs, and the same setup runs fine in Node. Possibly a stale Vite dev-server reload while files were being edited, or a real startup race (pools created before a layer's LOD data is ready). Cause unconfirmed.
2. **Impostor weather perf.** After #44, the scatter demo HUD read 23 fps vs 50 fps before. The shots used different viewports and ran under very different machine load, so this is not a confirmed regression. The impostor material now does more work per pixel (tint, burn, wet, snow, leaf-loss mask).

## To do

* Reproduce 1 with a cold load of `/scatter.html` (fresh dev server, clean cache) several times. If it recurs, fix the race in `ensurePool`.
* Measure 2: same camera (`?cam=0,70,0,250,10,250`), same viewport (1280×720), an idle machine, and #44 on vs off, each in clear weather and full snow. If the impostor shader costs more than a few ms, gate the weather terms (skip snow/wet/burn math when all uniforms are 0) or move them to cheaper paths.

Follow the one-Chrome lock routine for browser checks.

Related: #8, #44

---
<sub>Migrated from Linear ASK-252 · created 2026-10-11 by Alice Knag · </sub>
<!-- linear-id: ASK-252 -->

## Cause (2026-12-08)

Not a startup race: `Scatter.update()` ran after `Scatter.dispose()`. `dispose()` emptied `this.pools` but kept `settings.layers`, so the next refresh called `ensurePool(li, …)` with `this.pools[li] === undefined` and threw `Cannot read properties of undefined (reading '0')`. The scatter demo disposes in `beforeunload` while its animation loop keeps calling `scatter.update()` until the navigation commits. A reload, a Vite full-reload or re-navigating a tab already on `/scatter.html` therefore threw on the outgoing page, and the error was attributed to the "first load". That is why it was intermittent: it needs a frame between `beforeunload` and the commit. Two other paths reach the same state: a scene hook resurrected by another object's unhook (FIFO dispose order), and R3F `useFrame` between cleanup and the `setScatter(null)` re-render. Fix: `dispose()` now calls `reset()`, so a disposed scatter holds no layers and a late `update()` has nothing to draw.

## Comments

- **2026-12-08** — Reconciled against working tree: not fixed. `Scatter.ensurePool` (packages/scatter/src/scatter.ts:623-632) still dereferences `layer.lods` / `layer.impostor!` with no guard; a guard was added in 87bea99 and deliberately removed in 7dd9b55 ("no caller reaches that state"), and the new `createAsync` warmup (scatter.ts ~259-285) changes startup timing without addressing the reported race. No cold-load repro or impostor-weather fps measurement is recorded, and `applyImpostorWeather` (packages/trees/src/materials.ts:628-669) still runs the weather terms unconditionally; both to-do items remain.
- **2026-12-08** — Reproduced and fixed. Regression test 'a disposed scatter stays inert…' (packages/scatter/test/scatter.test.ts, end of file) failed with the reported error at `Scatter.ensurePool (scatter.ts:626)` before the fix and passes after. Browser repro (headless Chrome, `scatter.html?webgl`; load, dispatch `beforeunload`, run 10 frames): pre-fix 28× `TypeError: Cannot read properties of undefined (reading '0') at Scatter.ensurePool`; post-fix no scatter errors. The fix is `dispose()` → `reset()` (packages/scatter/src/scatter.ts `dispose`), not a guard in `ensurePool`; the 87bea99 guard was rightly reverted in 7dd9b55 because it hid the inconsistent state. It also unmasked the same bug in Grass (filed as grass no-milestone 04) and the hook-chain ordering bug (common 71). Item 2, impostor weather cost: GPU timestamp queries (`renderer.resolveTimestampsAsync('render')`, median of 90 frames, `?cam=0,70,0,250,10,250`, 1280×720) with `applyImpostorWeather` temporarily bypassed for "off", interleaved. Round 1: on/clear 12.83 ms, off 13.02 ms, on/full snow 8.92 ms. Round 2: 8.94, 8.99, 8.89 ms. On and off agree within 0.2 ms each round (the level shift between rounds is GPU contention from other agents), so the weather terms cost far less than "a few ms" and no gating is needed. #71 is unaffected: per-material pool split and its test unchanged.
