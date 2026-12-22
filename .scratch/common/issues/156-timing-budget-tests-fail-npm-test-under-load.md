# 156: Timing-budget tests fail `npm test` under machine load

**Status:** needs-triage
**Blocked by:** None (can start immediately)

Some tests assert wall-clock budgets. In full `npm test` runs on 2026-12-14 at machine load 100–127 (48 cores),
three failed on budget alone:

- wave-function-collapse `volume-benchmark.test.ts` "solves 64×16×64 volume points (59,535 spots) in under 1 s": 1356 ms
  (budget < 1000 ms). [50](50-detail-wfc-facade-coherence.md) measured 107.5 ms on a quiet machine.
- wave-function-collapse `volume-coherence.test.ts` "enforces full facade coherence and meets performance budgets on ticket 45 real
  Blender configset.json": a 1-point edit took 21.9 ms (budget < 16 ms). Ticket 50 measured 1.19 ms.
- water `creeks.test.ts` "Rivers draws creek ribbons at the creek water surface, sitting in the carved channels"
  calls `rivers.update(0, 5000)`, a 5 s build budget, and found no creek mesh ("creek ribbon meshes"). The same
  update takes 0.5–0.6 s alone, on `main` and on the 147 branch alike (alternating runs at load 73–95). Under the
  loaded suite it ran past 5 s. The test has had that budget on `main` since before 147.

Run alone, the two WFC files pass (10/10, twice, at load 126). The full suite runs every test file in parallel, so
these budgets measure the machine as well as the code. `npm test` is a pre-push check for every agent, and the
shared machine is often at load 50–150.

## Acceptance

- [ ] `npm test` does not fail on these budgets under load, while still catching a real slowdown (for example,
      budgets against a measured reference run in the same process, best of several runs, or the budget checks
      moved to a benchmark script outside `npm test`)
- [ ] The WFC tests still fail on a real 10× regression; the creek test builds its tiles with no deadline (or a far
      longer one), as it checks geometry, not speed

## Comments

- **2026-12-14** — Filed by the 147 agent: hit in the pre-push `npm test` after rebasing 147 (two
  runs: WFC twice, the creek test once).
- **2026-12-14** — Again at a lower load: full `npm test` on the 140/128 push at load ~25–37 failed only
  wave-function-collapse `volume-benchmark.test.ts` "updates a 1-point edit incrementally in under 16 ms on a
  64×16×64 volume" (1023/1024). The file alone passed twice right after.
