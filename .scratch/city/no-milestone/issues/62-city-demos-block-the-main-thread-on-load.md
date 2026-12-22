# 62: City demos block the main thread for over a minute on load

**Status:** wontfix
**Blocked by:** None (can start immediately).

On main `a1196ea9` (headless WebGPU, RTX 3070, load ~20 on 48 cores), `city/vanilla/city.html` and
`city/react/city-r3f.html` don't answer a single CDP `Runtime.evaluate` within 60 s of navigation, so the harness
reports `CDP timeout: Runtime.evaluate` and `ready=false@0s` on both pages, three runs in a row. On `3db5d95e` earlier
the same day both pages answered throughout loading and reached ready at 45–58 s. So something since then runs a long
synchronous stretch on the page's main thread (candidates: land use / farmland tiles, creek tiles, the settlement
network on every createDemoWorld page, scatter rule specs). It also blocks the 5-minute memory soak that
[city 61](61-city-demos-run-out-of-gpu-memory-after-a-minute.md) asks for.

## Acceptance

- [ ] First commit that blocks named (bisect between `3db5d95e` and main)
- [ ] The blocking work named (file:line) and moved off the main thread or split into slices
- [ ] Both city pages answer `Runtime.evaluate` within 5 s at all times during load and reach ready on the harness

## Comments

- **2026-12-13** — Found while re-checking city 61. Bisect running (city.html, one GPU-lock hold).
- **2026-12-13** — Not a bug: a harness artifact on my side. The first soak's dev server (port 8471) was orphaned
  when that soak hit its time limit and kept serving the worktree while it was fast-forwarded underneath it (its log
  shows a reload burst at 12:32). Every later run's own server failed to start ("Found another Vite dev process"), so
  the harness talked to the orphan. A bisect with a fresh server per commit loaded `city.html` on all six commits it
  tested between `3db5d95e` and `1f47a594` (ready at 61–69 s, no CDP timeout). Closing; 61 is unblocked.
- **2026-12-13** — Correction to the cause above: the orphaned server was real, but it isn't what timed out. A third
  soak on a fresh server (`fca30c19`) failed the same way. The soaks passed `--measureMs 60000`–`240000` to my capture
  harness, which runs the whole measure inside one `Runtime.evaluate` and gives each evaluate 60 s, so any measure of
  60 s or more reports `CDP timeout: Runtime.evaluate` and `ready=false@0s` whatever the page does. The bisect used
  `--measureMs 5000`, which is why it passed. Still not a page bug; stays wontfix.
