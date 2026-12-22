# 63: Demo viewer: switch demos and variants beside a Sandpack source editor

**Status:** in-progress
**Blocked by:** none
**Found:** 2026-12-08, user request
**Files:** `example/viewer.html`, `example/viewer/viewer.tsx`, `example/viewer/source.ts`, `example/viewer-source.test.ts`, `example/demos.html`, `landing/seo.mjs`, `landing/readme-cards.mjs`

## Problem

Each demo is a separate page. Switching to another demo means going back to `demos.html`, and the only way to read a demo's source or the package code it calls is on GitHub.

## Design

- `example/viewer.html?demo=<page>`: the header shares the main grid's columns, so its package dropdown sits directly above the demo and follows the divider. The bar above the iframe has one tab per demo of the package, and a right-aligned flavor dropdown (React Three Fiber first, three.js second; a missing flavor is listed as "(not yet)" and disabled). The address bar follows the demo in the iframe, and back/forward work.
- The source pane is a Sandpack `SandpackProvider` with `SandpackCodeEditor` below a custom VS Code style explorer (chevrons, folder and file-type icons, the open file highlighted and revealed). It holds the demo's whole local import graph: the page, its script, `example/shared/` and every package `src/` file it reaches, loaded lazily through `import.meta.glob('?raw')`.
- Ctrl/Cmd+click on an imported name follows re-exports to the declaration. It also works on `ns.name`, on an import path and on local declarations.
- The demo runs in an iframe served by Vite, not in Sandpack's bundler. The demos need WebGPU, `?worker` imports, the package aliases in `example/vite.config.ts` and about 3.4 MB of package source, which the hosted bundler can't provide.

## Acceptance

- [x] Package and demo dropdowns, plus a three.js / R3F tab bar above the iframe; switching a tab opens that variant's source
- [x] `?demo=` updates with the loaded demo; a link inside the iframe to another demo is followed
- [x] Explorer with hierarchy, folder toggles and file icons; the demoed package's `src/` starts expanded
- [x] Ctrl/Cmd+click goes to the definition across package files (`example/viewer-source.test.ts`)
- [x] `demos.html` cards open the viewer; the landing build excludes `viewer.html` from the demo map and gives it SEO tags
- [x] File tree and editor start at equal width. Draggable, keyboard-focusable dividers (tree | editor, sources | demo) resize them and the demo's viewport. The tab bar shows the iframe size, and widths persist per browser.
- [x] Explorer sits above the editor at 20% of the source pane's height by default (a horizontal splitter resizes it), and lists every demo's files under `example/`, not just the running demo's graph
- [x] Opening another demo's file loads its import graph into Sandpack; a play button on the editor's tab bar runs the demo it belongs to (same variant when there is one)
- [x] Demo tabs above the iframe, flavor dropdown right-aligned on the same bar, package dropdown aligned with the iframe's left edge as the divider moves
- [x] A footer under the editor shows the open file's repo-relative path (a long path is cut at its start, so the file name stays visible)
- [ ] Checked by hand in a real GPU browser with the iframe demos running (headless Chromium lost the GPU, so the automated check blocked the iframe)

## Comments

- 2026-12-08: Sandpack's `readOnly` swaps CodeMirror for a static `<pre>`, so read-only comes from `EditorState.readOnly` instead. Sandpack also builds a new view a frame or two after a file switch, so the jump reapplies to the live view for 30 frames. Verified against the dev server and a static `vite build`.
- 2026-12-08: User asked for the file list and editor to be the same width and resizable, so the demo can render at a larger or smaller viewport. Added two `role=separator` splitters (pointer drag with capture, arrow keys, clamped to 15–85%). The iframe gets `pointer-events: none` while dragging. Layout is kept in localStorage under `threejs-worldgen.viewer.layout`. Splitters are hidden in the stacked layout under 900px.
- 2026-12-08: Merged to main at the user's request. The real-GPU hand check is still open.
- 2026-12-10: User asked for the explorer above the code at 20% by default, every demo listed, and a play button on the editor's tab row for a demo file that isn't running. The layout field is now `treeHeight` (default 0.2), so old saved `tree` widths are ignored. Which demo a file belongs to comes from each demo page's `example/`-only import graph, loaded once in the background. The `files` prop is memoized now: Sandpack resets its state whenever that object changes, and every iframe resize used to re-render it. Verified in headless Chromium against the dev server: tree 171 of 853 px, `city.ts` opens from the weathering demo with a `▶ city (three.js)` button, and clicking it switches to `?demo=city/vanilla/city.html`.
- 2026-12-10: User asked to swap the demo and flavor pickers: the demos become tabs, the flavor becomes a right-aligned dropdown, and the package dropdown lines up with the iframe. The header now uses main's `--src` grid columns. Checked headless: the package bar and iframe both start at x=805, and both at x=837 after the divider moves. The dropdown switches grammar to `grammar-r3f.html`, and the wfc tab keeps R3F.
- 2026-12-10: User asked for the open file's full relative path under the editor. Added `.editor .path`, the `activeFile` without its leading slash. The footer is `direction: rtl` with a `<bdo dir="ltr">` inside, so the ellipsis eats the start of a long path rather than the file name.
