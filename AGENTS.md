# Agents

Repo conventions (parametric options, determinism, plain three.js first with optional React Three Fiber, instancing and
buffer geometry, tests) are in [README.md](README.md).

## Agent skills

### Issue tracker

Issues live as markdown files under `.scratch/<feature>/`; there is no remote tracker. See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one root `CONTEXT.md` plus `docs/adr/`. See `docs/agents/domain.md`.

## Web frontend progress screenshots

When working on the web frontend (demos, landing pages, or UI), capture a screenshot every 3 minutes of work and post/embed it in the chat. Do not keep progress screenshots on the filesystem once posted—write to a temporary path (or remove after posting) and avoid committing temporary screenshots to the repository.
