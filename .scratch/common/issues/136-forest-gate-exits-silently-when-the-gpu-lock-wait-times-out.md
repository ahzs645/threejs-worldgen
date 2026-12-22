# 136: Forest gate exits 1 with no message when its GPU lock wait times out

**Status:** done
**Blocked by:** None (can start immediately)

`scripts/forest-gate.mjs` re-runs itself under `flock -w 900 <gpu.lock>` and exits with flock's status. When other
agents hold the shared GPU lock for more than 15 minutes (common on this machine: forest shot batches wait with
`-w 3600`/`-w 7000`), flock gives up and the gate exits 1 after printing only the npm banner, which reads like a
failed gate. Seen on 2026-12-13 while recording the common 131 baseline.

Fixed: flock now runs with `-E 75`, so a timed-out wait exits **75** (sysexits EX_TEMPFAIL, "retry later") and prints
`forest-gate: GPU lock busy for N s (<lock path>); retry, or wait longer with --lock-wait S`. Exit 1 still means the
gate failed. The wait is `--lock-wait S`, else `$GPU_LOCK_WAIT`, else 900 s; `$GPU_LOCK` still overrides the lock path.

For a long wait, pass it: `npm run gate:forest -- --lock-wait 7000 …` (the old hand-over,
`flock -w 7000 <gpu.lock> env FOREST_GATE_LOCKED=1 npm run gate:forest -- …`, still works).

## Acceptance

- [x] A lock timeout prints `forest-gate: GPU lock busy for N s` (or similar) and exits with a distinct status
- [x] The wait is configurable (`--lock-wait S` or `$GPU_LOCK_WAIT`), and the header documents it

## Comments

- **2026-12-13** — Claimed by the forest coordinator; a delegated agent is on it.
- **2026-12-13** — Done in `437229a1` (`fix(scripts): forest gate exits 75 with a message when the GPU lock wait
  times out`). `scripts/forest-gate.mjs` passes `-w <wait> -E 75` to flock, prints the busy message on 75, and its
  header documents `--lock-wait S`, `$GPU_LOCK_WAIT` (default 900) and exit 75. `FOREST_GATE_LOCKED=1` and
  `--no-lock` are unchanged. New `scripts/forest-gate.test.mjs` (in `npm test`, skipped without flock) holds a lock
  file of its own via `$GPU_LOCK`, runs the gate with `--lock-wait 1` and checks exit 75 plus the message; the gate
  itself never starts. Manual check, against a scratch lock, never the shared one:

  ```
  $ flock $S/gpu.lock sleep 20 &
  $ GPU_LOCK=$S/gpu.lock node scripts/forest-gate.mjs --lock-wait 2; echo "exit $?"
  forest-gate: GPU lock busy for 2 s ($S/gpu.lock); retry, or wait longer with --lock-wait S
  exit 75
  $ GPU_LOCK=$S/gpu.lock GPU_LOCK_WAIT=1 node scripts/forest-gate.mjs; echo "exit $?"
  forest-gate: GPU lock busy for 1 s ($S/gpu.lock); retry, or wait longer with --lock-wait S
  exit 75
  $ node --test scripts/forest-gate.test.mjs
  ✔ a GPU lock busy past --lock-wait exits 75 with a message (1046ms)
  ```

  Normal path through a free scratch lock, no views run (no GPU work):
  `GPU_LOCK=$S/gpu.lock node scripts/forest-gate.mjs --lock-wait 2 --base http://127.0.0.1:9/ --only __none__
  --shots $S/shots` printed `0/0 views passed in 0 s` and exited 0. The full gate was not run (shared GPU).
