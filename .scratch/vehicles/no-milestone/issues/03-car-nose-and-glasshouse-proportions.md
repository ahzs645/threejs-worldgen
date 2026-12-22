# 03: Car noses and glasshouse proportions

**Status:** ready-for-agent
**Blocked by:** None (can start immediately)

Carried over from the coordinator review on vehicles 02 (2026-12-06). The styles now have distinct silhouettes, but the
remaining toy look is in the front end and roof: noses are blunt slabs with the grille as a flat panel, the front
fascia is boxy, and the sedan's roof and glasshouse are too tall for its wheelbase.

**Files:** `packages/vehicles/src/cars.ts`, `packages/vehicles/src/body.ts`, `packages/vehicles/test/vehicles.test.ts`

## Acceptance

- [ ] Noses taper in plan and side view (bonnet falls toward the bumper; the grille sits in a recessed opening)
- [ ] Sedan glasshouse height is at most 38% of overall height; tests pin the ratio per style
- [ ] Side and three-quarter contact sheet of all styles, before and after
- [ ] Package tests pass; deterministic per seed

## Comments

- 2026-12-13: Split out of vehicles 02 when it was closed.
