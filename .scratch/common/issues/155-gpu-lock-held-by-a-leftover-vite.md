# 155: The GPU lock stays held by a job's leftover Vite

**Status:** needs-triage
**Blocked by:** None (can start immediately)

`flock <lock> <cmd>` gives the lock's file descriptor to the command and to everything it starts. A capture job
starts its own Vite in the background. If the job ends and that Vite does not, the Vite keeps the descriptor and the
lock stays held. This happens when `timeout` kills the job script, which does not kill the job's background children.
Every other GPU job then waits until its `flock -w` runs out.

Seen on 2026-12-14:

- A `fix-145` batch ended at about 04:39 (`EXIT 124`, its own timeout).
- Its `npx vite example --port 5347` lived on, reparented to systemd. It held the lock for about 50 min.
- `/proc/locks` still named the batch's `flock` as the owner, though that process was gone.
- Five jobs waited behind it, the batch's own next batch among them.
- The 147 agent killed the Vite by PID (it served no job), and the queue moved.

`flock -o` (`--close`) closes the descriptor before running the command. The `flock` process alone holds the lock and
drops it when its command exits, whatever the command left behind. `scripts/forest-gate.mjs` spawns
`flock -w <wait> -E 75 <lock> …` without `-o`.

## Acceptance

- [ ] `scripts/forest-gate.mjs` takes the lock with `flock -o`
- [ ] Wherever the agent docs give the GPU-lock command, they use `flock -o`, and job scripts kill their Vite on
      every exit
- [ ] A check that a background child left by a locked command does not keep the lock (a small script test is
      enough)

## Comments

- **2026-12-14** — Filed by the 147 agent while its own job waited behind the leftover Vite.
- **2026-12-14** — Happened again. A `fix-145` job's `npm exec vite example --port 5346`, started at 06:07 through
  `setsid` from the `gallery-frame-cost` worktree, held the lock from about 06:10 to 07:08 after its job had gone.
  `/proc/locks` named a dead `flock` as the owner, and nothing was connected on 5346. Six jobs waited behind it, the
  same agent's next job among them. The 147 agent killed the Vite by PID, and the lock moved on. `setsid` does not
  help here: the new session still inherits the descriptor. Only `flock -o`, or a job that kills its Vite on every
  exit, fixes it.
