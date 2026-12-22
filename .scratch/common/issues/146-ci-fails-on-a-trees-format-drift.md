# 146: CI fails on main: format drift in trees materials.ts

**Status:** resolved
**Blocked by:** None (can start immediately)

Every CI run on main since `d9dbed47` (trees: far leaves cut out per card) fails at `npx biome ci .`: one error,
`packages/trees/src/materials.ts` isn't formatted (a long TSL chain in `createLeafMaterial` that Biome wraps). The
1477 warnings in the same log are long-standing and don't fail the job. Last green CI was `92f939f0`.

## Acceptance

- [x] `npx biome ci .` exits 0 on main
- [ ] CI run on the fix is green

## Comments

- **2026-12-13** — Found while checking CI for common 144. Fixed with `biome format --write` on the file; no code
  change. Run `npx biome ci .` (or `npx biome format --write <files>`) before pushing.
