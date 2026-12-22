# 157: Gate 110 fails a whole page when the host's network changes during its load

**Status:** done
**Blocked by:** None (can start immediately)

`scripts/forest-gate.mjs` loads each page once per backend. If the page is not ready within 150 s, every view of
that page and backend fails (`page not ready in 150 s`). Chrome aborts a load in flight with
`net::ERR_NETWORK_CHANGED` when the host's network interfaces change, even though Vite is on the same host. On the
shared machine, Docker containers start and stop often, and their `veth` interfaces come and go with them (likely
cause; not traced).

Seen on 2026-12-14 in the forest-128 gate (`shots/forest-128/gate-full4` in the coordinator's cache): 34/40 views.
All 6 failures were `scatter-r3f` on WebGPU, `page not ready in 150 s`, and the only console line was
`network: Failed to load resource: net::ERR_NETWORK_CHANGED`. The same page passed on WebGL in the same run, and
its WebGPU views passed 6/6 when re-run alone (`gate-full4-r3f`).

Fixed in `4e88caea`: a load that Chrome aborts with `net::ERR_NETWORK_CHANGED` (in `Page.navigate`'s `errorText` or
the page's console) is navigated to once more; if that load is aborted the same way, the page prints a `LATER` line,
its views are not run, and the gate exits 75 unless another view failed (1).

## Acceptance

- [x] A page load that fails with `net::ERR_NETWORK_CHANGED` is retried once (fresh navigation), and if it still
      fails the gate exits 75 (retry later), not 1
- [x] A page that is not ready for any other reason still fails the gate (exit 1)

## Comments
- **2026-12-14** — Triaged and claimed by the forest coordinator; a delegated agent is on it.
- **2026-12-14** — Done (delegated agent). `4e88caea` fix(scripts): the gate's page load is a loop of at most two
  navigations. It now reads `Page.navigate`'s `errorText` (a failed navigation used to wait out the 150 s). After a
  failure, `pageLoadStatus(attempt, [failure, ...console errors])` in `scripts/forest-gate-record.mjs` decides:
  `retry` (first failure mentions `net::ERR_NETWORK_CHANGED`: prints `retry <page> on <backend>: …`, clears the page's
  errors and navigates again in the same Chrome), `LATER` (the retry failed the same way: prints `LATER <page> on
  <backend>: …, load aborted by net::ERR_NETWORK_CHANGED twice (the host's network changed); N view(s) not run, retry
  the gate later`), or `FAIL` (anything else, as before). `exitStatus(results, skipped)` gives 1 for any view that is
  neither `ok` nor `LATER`, else 75 for a `LATER` view or a `--record` skip, else 0. `TEMPFAIL` moved to the same
  module. The script header documents this next to the lock and `--record` exit notes. Also: `--record` no longer
  empties `knownErrors` for a page that did not load (failed or `LATER`); it keeps that page's previous list.
  `6eb63567` test(scripts): two GPU-free tests on synthetic results (retry, then 75; other unready pages and a retry
  that fails some other way give 1; 0 when clean; 75 for a `--record` skip). The real gate was not run (GPU lock).
  `node --check` on the three files: OK. `node --conditions=worldgen-source --test scripts/*.test.mjs`: tests 24,
  pass 24, fail 0, including `✔ a page load aborted by a host network change is retried once, then exits 75 (retry
  later), not 1` and `✔ a page not ready for any other reason still fails the gate (exit 1)`. `biome check` on the
  three files: clean after `biome format`. Not covered: a view whose own resources (after the page is ready) hit
  `ERR_NETWORK_CHANGED` still fails as a new console error. That is outside this ticket; file one if a gate shows it.
