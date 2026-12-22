# 65: Network links run through ponds

**Status:** ready-for-agent
**Blocked by:** None (can start immediately)

Ponds landed in [common 121](../../../common/issues/121-ponds-marshes-washes.md) (`wetlandAt(...).pond`, a water level
on every 16 m lattice square touching a pond; its water lies wherever the ground is below it). Settlement network
links (`NetworkRegions`) are routed without knowing about them, and their ribbons drape on the ground, so a link that
passes through a pond draws under its water. [Common 124](../../../common/issues/124-crossings.md) lifts links only over
creek channels (fords, culverts, bridges).

Found while finishing 124 (seed 11 demo globe, Node, every drawn ribbon vertex of the start's links within 6 km,
`wetlandAt` at its creek-local point): 22 vertices on pond squares, 5 under pond water, worst 2.03 m, at two places
(about local −3950, −4150 and −3900, 2550).

## Acceptance

- [ ] Routing keeps links out of ponds (a cost on pond squares), or a link that must pass one gets a causeway or bridge
      from `crossings.ts` with its surface above the pond level
- [ ] No ribbon vertex lies under pond water in a Node test over the start's links
