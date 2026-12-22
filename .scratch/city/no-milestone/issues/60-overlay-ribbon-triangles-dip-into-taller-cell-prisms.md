# 60: PopulationOverlay ribbon triangles dip into taller cell prisms

**Status:** ready-for-agent

**Blocked by:** None (can start immediately). Found while working on common 122.

`PopulationOverlay` lifts each network ribbon vertex above `max(ground, cellTop) + networkOffset` for the cell under
that vertex. A ribbon triangle that straddles a cell border can still pass through the taller cell's prism: its two
vertices stand on the lower cell, but its middle lies over the taller one. Today's routes from `generateNetworks`
happen not to do this in the overlay test, so the bug is latent and shows up only when routes change.

To see it: in common 122, `generateNetworks` briefly planned links with a relative neighbourhood graph instead of the
gravity plan (since reverted). `packages/city/test/population-overlay.test.ts` then failed in "network corridors
conform above max(ground, cellTop) + networkOffset and use anti-aliased ribbons":
`ribbon midpoint over cell clears prism top (484.85 >= 522.09)`. The same test passes on main.

- [ ] Ribbon triangles clear every prism they cross, not just the prisms under their vertices: lift by the highest cell
      that the segment between two stations touches, or add a station at each cell border it crosses
- [ ] The overlay test holds for routes from more than one plan, e.g. a second seed or an extra network built in the test

## Comments
