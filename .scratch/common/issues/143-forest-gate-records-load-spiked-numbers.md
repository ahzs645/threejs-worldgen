# 143: Forest gate `--record` keeps numbers measured while the machine load spikes

**Status:** done
**Blocked by:** None (can start immediately)

`scripts/forest-gate.mjs --record` checks the 1-minute load only once, at the start of the run. It warns "a baseline
recorded now is loose" only when the machine is already busy then. When the load rises partway through, the run
writes whatever it measured. On 2026-12-13 (common 127), `--only gallery --record` started at load 20 on 48 cores.
The load climbed to 68 by the last R3F views, which measured 4–11 fps at 98–347 ms of main thread. A clean run
10 minutes later measured 60 fps at 8–13 ms on the same commit. Recorded as is, those views would let a 10× slowdown
pass.

The gallery pages also switch between about 460 and 800 KB of upload per frame from one run to the next, on the same
commit and views. A baseline taken from the low mode then fails the next high-mode run (30 % + 16 KB tolerance).

Fixed (2026-12-13): `--record` loads every page `--runs N` times (default 2) and writes, per view, the better fps
and the worse main thread, upload and GPU memory, from passes measured below the core count. A view with no such
pass keeps its previous entry (or stays absent), prints a `skip` line, is named in the closing summary, and the run
exits 75 (retry later) unless a view failed (1). This automates the hand merge the 127 baseline got (fps from the
clean run; main thread, upload and GPU memory the worse of the unspiked readings). The tolerance is unchanged.

## Acceptance

- [x] `--record` does not write a view measured while the 1-minute load is at or above the core count (or says so
      per view)
- [x] Gallery upload noise no longer fails a run on an unchanged commit (a wider tolerance or a two-run record)

## Comments

- **2026-12-13** — Filed from common 127. Run logs are in the coordinator's `shots/forest-127/` (`record-job.log`
  and `results.json` per run).

- **2026-12-13** — Triaged by the forest coordinator: per-view refusal (box 1) plus a two-run record that keeps the
  worse upload and GPU memory per view (box 2), rather than widening the tolerance for everyone. Claimed; a delegated
  agent is on it.

- **2026-12-13** — Done, on main: `09cfd285` (fix), `ee715ebc` (test).
  - **Box 1.** Every view's measurement already carried `load` (the 1-minute load right after measuring). `--record`
    now drops any pass with `load` ≥ the core count. A view left with no calm pass keeps its previous baseline entry
    (or stays absent if new) and prints `skip <key> measured at load L (≥ N cores): kept its previous entry` (or
    `left out, no previous entry`). The run ends with `--record skipped K view(s) measured at load ≥ N: …; re-record
    them with --only once the machine is quiet`. It then exits 75, the same "retry later" code as a busy GPU lock:
    the baseline written is still sound, but a skipped new view would otherwise go unguarded without anyone noticing.
    A view failure still exits 1 and takes precedence.
  - **Box 2.** Two passes rather than a wider tolerance (the tolerance is unchanged for every view). The 127 logs show
    the low upload readings are per view and per measurement, not per run: in the 127 record run, `gallery|overview`
    read 461 KB while `gallery|1km` read 785 KB, and the same views read 799 and 785 KB in the next run. The worse of
    two independent page loads therefore picks up the high reading unless both passes land low. `--runs 3` narrows
    that further at about 5 minutes more per pass.
  - The merge is a pure function, `recordViews(prev, results, busyLoad)` in `scripts/forest-gate-record.mjs`, so
    `npm test` can import it without a GPU (importing `forest-gate.mjs` would start the gate). Main thread also takes
    the worse reading, as in the 127 hand merge; fps takes the better one.
  - Tests (no GPU, the real gate and `--record` not run, baseline untouched): `node --check` on the three files;
    biome format and lint, clean. `node --test scripts/forest-gate.test.mjs`: 3/3 pass (lock wait exits 75; spiked
    view skipped with its previous entry kept and a new one left out; passes merged to the worse upload, GPU memory
    and main thread and the better fps, with failed loads and untouched entries preserved). The scripts tests of
    `npm test` (`node --conditions=worldgen-source --test scripts/*.test.mjs`): 22/22 pass.
