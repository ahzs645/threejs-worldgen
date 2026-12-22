# 137: Far flora impostors read fuller than the meshes they replace

**Status:** done
**Blocked by:** [114 — Far mesh and crossfade (T1)](114-far-mesh-and-crossfade.md)

Seen while verifying [common 132](132-biomes-terrain-shrubs-vanish-after-impostor-bake.md) (WebGPU, headless, main
`ce859cab` + `29f8b56a`). On `biomes/vanilla/terrain.html?clean` and `biomes/react/terrain-r3f.html?clean` (rocky
desert, camera 175 m from focus, 21 m above ground), once `bakeVegetationImpostors` has swapped the impostor levels in,
the same instances draw in the same places as with `&impostors=0`, but they look different:

- The sparse desert shrubs at ~40 m (sagebrush, rabbitbrush, creosote, yucca; impostor from 19.8 m) draw as solid,
  pale, rounded blobs; as meshes they are thin twiggy tufts that barely show against the ground.
- Two junipers / pinyons at ~60–170 m that draw bare (branches only) as meshes draw with full green crowns as impostors.
- Impostors cast no shadow (by design), so the darker ground patch under each tree disappears at the switch.

So the mesh-to-impostor hand-off pops in coverage and colour, and a shot taken before the idle-time bake differs from
one taken after it. Not yet known which part causes it: the page's small atlas (`size: 128`, `frames: 4`, so 32 px
per view, then dilation and mipmaps filling twig gaps), the per-instance crown thinning in `applyImpostorWeather`
(threejs-trees) not matching the leaf material's, or the far mesh (T1, `fc765b01`) dropping leaf cards so the mesh is
the one that is wrong.

## Acceptance

- [x] Find which level is wrong for the bare junipers (full mesh up close, far mesh, impostor) and fix it
- [x] Sparse shrubs keep roughly their mesh coverage and brightness as impostors (shot pair at the hand-off distance)
- [x] `terrain.html?clean` shots before and after the bake match at a glance (vanilla and R3F)

## Comments

- **2026-12-13** — Filed from common 132. Shots: `fix-vanilla2-late.png` (impostors) vs `fix-vanilla-noimp2-late.png`
  and `fix-vanilla2-early.png` (meshes), `fix-r3f-late.png` vs `fix-r3f-noimp-late.png`, under the coordinator's
  `shots/fix-132/run1/` directory. Related: [116](116-impostors-to-1-5-km.md) (lighting matches the meshes at the
  hand-off).
- **2026-12-13** — Triaged: ready-for-agent, blocked by [114](114-far-mesh-and-crossfade.md). One suspect is the T1 far
  mesh, which 114 is still changing, and the hand-off this ticket judges is 114's crossfade. Take it after 114 lands, and
  together with [116](116-impostors-to-1-5-km.md) if that is free, since both edit `packages/scatter/src/impostor.ts` and
  the impostor bake.
- **2026-12-13** — 114 is done (`01708706`), so this is unblocked. 116 still waits on 115, so this goes ahead on
  its own, paired with [trees 07](../../trees/no-milestone/issues/07-far-mesh-casts-no-shadow.md) (same hand-off, same
  shots). Claimed by the forest coordinator; a delegated agent is on it.
- **2026-12-13** — Fixed in `d9dbed47` (threejs-trees leaf material); `ab240cde` exposes the terrain pages' flora scatter
  to `?forestdebug` so a probe can force one level for every instance.
  - **Which level was wrong.** Forcing T0, T1 and the impostor for the same instances (`terrain.html?clean`, WebGPU)
    showed both mesh levels wrong at range, the impostor roughly right. Far junipers drew bare as T0 _and_ T1; the
    impostor's crowns matched what the trees look like up close. T1 was not the culprit.
  - **Cause.** The leaves are alpha-tested cards with alpha-to-coverage. At range three's A2C (r186 `NodeMaterial`) turns
    alpha into a ramp that starts at `alphaTest`, so the blurred mips of a minified card (mean alpha ~0.3, below the 0.45
    cutoff) covered almost nothing. And A2C gives every card over a pixel the same sample mask, so stacked cards don't add
    up: a far crown covered at most one card's worth. The impostor bake has no MSAA, so its cutout is binary per card,
    the cards accumulate, and the crown stays full.
  - **Fix.** Alpha becomes coverage from an anti-aliased cutout edge (`(a - cut) / fwidth(a) + 0.5`). Where the texture
    is magnified the cut is 0.45 as before; once the mips blur it, the cut moves to a random value per card
    (`cardRandom` + instance random). On average each card then covers its mean alpha, and since each card is cut on its
    own, overlapping cards accumulate the way they do in the bake. On screen the alpha is that coverage (A2C, no
    `alphaTest`); the shadow pass cuts at coverage > 0.5 (`maskShadowNode`, shadow maps have no MSAA); impostor bakes
    pass `cutout: true` and cut at the same edge's midpoint (`alphaTest` 0.5). Tests in `packages/trees/test/trees.test.ts`.
  - **Shots** (coordinator's `shots/forest-137/`): forced levels before `levels1/vanilla-{t0,t1,imp}.png`, after
    `r3/after-vanilla-{t0,t1,imp}.png`; sheets `r3/levels-before-after.png`, `r3/grid-far-left.png` (far junipers: green
    crowns as meshes now, close to the impostor), `r3/grid-shrubs.png` (shrub meshes now read like their impostors).
    Before/after the bake: main `r2/before-bake-{vanilla,r3f}-{early,late}.png`, fix
    `r3/after-bake-{vanilla,r3f}-{early,late}.png`, sheet `r3/bake-pairs.png`: no bare-to-full juniper pop any more and
    the shrubs keep their look.
  - **Hand-off pair** (`r5/handoff-crops.png`, main vs fix; lone sagebrush at 19.8 m and 35 m, lone juniper at 45 m and
    80 m, camera 0.45 rad above, grass package hidden; columns: probe background, which still draws the target so ignore it, then forced T0, T1, impostor). Integrated
    contrast against the local ground, impostor / T1: sagebrush 19.8 m 1.09 → 1.22, 35 m **1.70 → 1.16**; juniper
    45 m 1.18 → 1.11, 80 m 1.11 → 1.08. Mean luma of the box minus the ground, T1 vs impostor: sagebrush −3.8 vs −2.7
    and +1.7 vs +4.7, juniper −6.6 vs −4.9 and −5.3 vs −3.4. So the shrubs keep their mesh coverage and brightness
    within ~10–20 % as impostors. The impostors still read smoother and a touch paler (below).
  - **Gate** `npm run gate:forest`: 24/24 views, webgpu + webgl, vanilla + r3f (absolute budgets over, report-only, as
    before). `npm test` 970/970, `tsc --noEmit` clean.
  - **For [116](116-impostors-to-1-5-km.md)** (impostor rewrite), carry forward:
    - Bake the leaves with `cutout: true` (the trees layers' `clear` bake materials do), so atlas and mesh cut at the
      same edge. If the atlas gets supersampled, store coverage (mean of the cutouts) as alpha rather than a binary
      cutout, and read it at runtime without three's A2C ramp (alphaTest 0 + coverage, as the leaves now do): with
      `alphaTest` > 0 the ramp starts at the cutoff and thins far impostors the same way it thinned the cards.
    - Impostors still read a little smoother and paler than the meshes at the hand-off. Suspects: the bake uses the
      default `scatterParams` so per-instance thinning / hue may be applied twice (bake + runtime weather); the
      impostor's SSS has no thinness term; impostors get no self-shadow. Not chased here.
    - 32 px per view (`size: 128`, `frames: 4`) puts the leaf cards at mip ~7 in the bake, so impostors are blobby at
      the hand-off; a bigger atlas or fewer frames per axis for the shrubs would help.
