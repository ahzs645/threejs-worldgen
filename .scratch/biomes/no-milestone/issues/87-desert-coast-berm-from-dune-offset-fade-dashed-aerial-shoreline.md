# 87: Desert coasts get a ~0.9 m berm from the dune offset fading out; aerial curvature aliasing draws it as a pale dashed ring

**Priority:** P2
**Blocked by:** None (can start immediately).
**Status:** resolved

Seen on `water/vanilla/water.html` (planet, default coast) from 2–6 km up: a pale/dark dashed rim runs along
the desert waterline. Found while checking common #04 (seabed depth shading). It is not the seabed or the water:

- With the ocean removed, the dashes are pixel-for-pixel the same (ocean vs no-ocean diff is 0 on the rim pixels).
- With the terrain albedo set to a flat grey, or in the `biomes`/`lod` debug views, the rim still shows (darker).
  So it is geometry, not a colour threshold.
- Decoded channels at 6 km: on a dash pixel `ridge` ≈ 0.24 (`ridgeAccent` +4 % albedo). On the gap next to it,
  `cavity` ≈ 0.31 (−5 % albedo `cavityAO`, −6 % `aoNode`). That is ~17 % alternating contrast, which matches the
  measured 16 %.

**Root cause.** `World.sampleAt`'s `dunes` shape adds `w × amount × (crest² × (0.6 + 0.4 fbm) − 0.3)`.

- At 9 m amplitude, the `− 0.3` sinks every dune trough 2.7 m below the unshaped ground.
- Near the sea the coast biome takes over within `coastHeight` (2.2 m). So the desert weight `w` fades to 0 over
  ~20 m of beach, and the offset fades with it: the ground steps back up into a ~0.9 m berm right at the waterline.
- Elevation transect from the demo focus, 4 m spacing: `… −1.01, −0.37, 0.22, 0.80, 0.94, 0.42, 0.55, 0.78 …`
- The berm is narrower than an aerial LOD's vertex spacing. The per-vertex 9-point curvature (`chunk.ts`,
  `tanh((eC − avg) / step × 4.5)`) therefore catches it only on vertices that land on it.
- The dune phase alternates along the shore (crest vs trough), so the ridge/cavity sign alternates too: dashes at
  the dune period.

**Why it was not fixed in #04.** Making dunes purely additive, which drops the offset, removes the berm. But it shifts
desert heights, and the water demo's `locateCoast()` argmax then picked a different hero site. Fading only the offset
over a broad height band (`smoothstep(sea, sea + 20 | 40, h)`) also moved the site.

**Fix (2026-12-08).** The trough offset is capped by the ground's own height above sea:
`trough = min(0.3 × amount, 0.3 × max(0, h − sea))` (`packages/biomes/src/world.ts`, `dunes` case). Inland of
`sea + amount` (9 m) nothing changes; on the beach the trough can never sink faster than the beach rises
(rate ≤ 0.3 × (1 + 1.75) < 1 for any `coastHeight`), so the berm and the lagoons behind it are gone, and dune troughs
no longer dip under the sea next to a desert shore. Desert heights inland are unchanged, so the demo site does not move.
The dashes came from the berm itself: with the berm gone there was nothing narrow left for the per-vertex curvature to
alias on, so `chunk.ts` was left alone.

- [x] Dune shaping cannot raise the ground where it fades (no berm at desert waterlines)
- [x] Regression test: on the water demo planet (`earthLike({ seed: 7, radius: 120_000, origin: [12, -125] })`),
  desert coast transects that follow a dune trough have no hump behind the waterline
  (`packages/biomes/test/world.test.ts`, "Dunes fade into a desert beach without a berm"). It fails on the old offset
  (a 0.68 m berm on the first transect) and passes with the cap (largest residual 0.14 m, from troughs deepening as the
  desert weight keeps rising inland).
- [x] The water demo's coast site is either kept (pinned) or re-approved
- [x] 6 km aerial of the demo coast shows no dashed waterline rim

## Comments

- **2026-12-08** — Filed from common #04. Evidence:
  - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/p8-water/tdbg-montage2.png`:
    rim with ocean, without ocean, and with flat grey albedo.
  - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-bbd67234-3a409e69564eb820/96e9edfb-4367-470a-81c0-dc5be5fc5ad2/scratchpad/shots/p8-water/tdb-montage.png`:
    `biomes` and `lod` debug views.
  - Focus moves per variant (`?dunefix=` temp switch): none `[100888,47351,-44491]`, additive / broad-40
    `[115604,-8790,-30958]`, broad-20 `[-94583,24842,69548]`.
- **2026-12-08** — Coordinator: held until biomes 20 (dotted line on ridge crests) is fixed. Both look like the per-vertex curvature (`ridgeAccent`/`cavityAO`) aliasing on features narrower than an aerial level's vertex spacing; 20's fix may remove the dashes here, leaving only the dune-offset berm in `World.sampleAt`.
- **2026-12-08** — Fixed in `World.sampleAt` (see **Fix** above). Evidence:
  - Test first: the transect test failed on the old formula (`desert coast transect 31411: a 0.68 m berm`); across
    120 000 Fibonacci probes, 9 trough-line desert coast transects had 0.20–1.08 m berms before and ≤ 0.14 m after.
    The ticket's original "dunes never lower the ground" test was dropped: it only passes with the additive form,
    which moves desert heights and the demo site.
  - Site: `locateCoast()` run in node before and after gives the same site (lat −4.184, lon 104.985, focus
    `[115604, −8790, −30958]`). The site had already moved off the desert beach to a mangrove coast with biomes 83's
    `latitudeExponent` (`4583369`), not because of this fix, so nothing was pinned.
  - Screenshots:
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-56ba73ef-2d51bb07127840c3/7b3fe1da-e647-4afd-b343-c3f5f0e085bc/scratchpad/shots/water-desert-ab.jpg`: water demo, desert coast at −19.07°, 97.15°, 6 km (top) and 2 km (bottom), old left /
      fixed right. The dark dashes and pools behind the shore are gone.
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-56ba73ef-2d51bb07127840c3/7b3fe1da-e647-4afd-b343-c3f5f0e085bc/scratchpad/shots/before/dA/a2k.jpg` vs `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-56ba73ef-2d51bb07127840c3/7b3fe1da-e647-4afd-b343-c3f5f0e085bc/scratchpad/shots/after/dA/a2k.jpg`: terrain demo, desert coast at 25.80°, −170.92°, 2 km. A bead
      chain along the waterline before, clean after.
    - `/tmp/claude-1000/-home-alice--t3-worktrees-threejs-worldgen-t3-56ba73ef-2d51bb07127840c3/7b3fe1da-e647-4afd-b343-c3f5f0e085bc/scratchpad/shots/orig2k-ab.jpg`: the focus this ticket was filed at, 2 km, old left / fixed right.
  - The curvature in `chunk.ts` was not changed: no dashes were left at 2 or 6 km after the berm fix.
  - Gates: `npm run typecheck`, biomes tests 52/52.
  - fps, `water.html` default view, fix off → on in one session (load average 100–680 from other agents): WebGL2
    51.9 → 53.3; WebGPU 2.3 → 1.9 (the shared GPU starved WebGPU in both runs). The change is one `min()` per sample
    on the CPU, with no shader change, so no cost is expected or measured.
