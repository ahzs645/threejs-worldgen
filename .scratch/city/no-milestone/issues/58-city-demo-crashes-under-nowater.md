# 58: The city demo crashes under `?nowater`

**Status:** resolved
**Blocked by:** None (can start immediately).

`city/vanilla/city.html?nowater` threw `TypeError: Cannot read properties of null (reading 'set')` in `place()` and
never left the loader. `city.ts` took `env.ocean!` and `env.rivers!`, which are null when the water package is off.

Fix (branch `fix/crowd-gd-building`): `ocean` and `rivers` are nullable, and `place()` and the water toggle check them.

- [x] `?nowater` gets past `place()` (the page builds the city)
- [x] `npm run typecheck` reports nothing in `example/city/vanilla/city.ts`

## Comments

- **2026-12-13** — Found while isolating common 131 (city variant) with `?no<pkg>` flags.
