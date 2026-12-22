# 151: Grass and sedge show under the pond water at pond margins

**Status:** needs-triage
**Blocked by:** None (can start immediately)

Found by [126](126-edge-riparian-dry-flora.md). On the scatter page
(`scatter/vanilla/scatter.html?worldseed=11&sun=28,50&clean&shot=gate&cam=-1294,3,80,-1264,0.5,80`), grass tufts
(ambient grass and/or 126's sedge) appear standing inside the pond near its west shore, several metres out from the
waterline. Shot: `~/.cache/threejs-worldgen-coord/shots/forest-126/after/` (the `cam=-1294…` file).

What was checked: the vegetation rules drop small plants where `elevation ≤ waterLevel + 0.5`, and the sample's
`waterLevel` agrees with `world.wetlandAt(x, z).pond` (minus the globe drop): over the pond's 120 m box, 4083 points
are below the pond level, and only 21 of them (≤ 1 cm deep) report no `waterLevel`. So the rule and the sample agree;
the mismatch is between where the plants stand and where the water is drawn. Suspects, not checked: the terrain
mesh near the camera sits lower than `world.sample(…).elevation` on the steep pond bank (LOD), or the pond quads
(`Rivers`, flat over whole 16 m squares) are drawn above `waterLevel`.

## Acceptance

- [ ] Cause named (terrain mesh height vs sample height on the bank, or the pond quad height, at the shot's points)
- [ ] No grass or sedge drawn under pond water in that shot, and none culled on dry shore
