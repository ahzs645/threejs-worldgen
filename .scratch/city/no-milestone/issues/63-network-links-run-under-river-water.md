# 63: Network links run under river water

**Status:** ready-for-agent
**Blocked by:** None (can start immediately)

Roads and tracks of the settlement network (`NetworkRegions`) are routed across and along the world's noise rivers,
and their ribbons drape on the riverbed, so they draw under the water. Grilling [common 68](../../../common/issues/68-grilling-road-and-power-line-corridors.md)
decided rivers get short bridges (roads, highways, rail and tracks alike); [common 124](../../../common/issues/124-crossings.md)
built fords, culverts and bridges for creeks only.

Found while probing 124 (seed 11 demo globe, Node, `frame.sample` every 4 m along every drawn link, water above the
ground and not a creek channel): 42 wet runs within 6 km of the start, 182 within 14 km; 28–464 m long, 3–4.5 m deep,
almost all tracks (one road). The longest runs follow a river rather than cross it, so routing has to avoid running
along rivers, not only bridge them.

## Acceptance

- [ ] Links cross rivers roughly square and do not run along them (routing cost)
- [ ] Every remaining river crossing gets a bridge from the same crossing code as creeks (`crossings.ts`), deck above
      the water by the city's `bridgeClearance`
- [ ] No ribbon vertex lies under river or sea water in a Node test over the start's links
