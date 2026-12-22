# 108: props-r3f and grass r3f run at 3 fps

**Status:** ready-for-agent
**Blocked by:** None (can start immediately)

Parent: [common 106](106-every-demo-above-30-fps.md).

- **grass `r3f.html`:** 3 fps, 400 ms JS and 39 ms GPU per frame, 9.2 M triangles. The vanilla `index.html` loads, but its steady state is still unmeasured. JS time is almost all `writeTexture` (see common 107); the triangle count is grass density.
- **props-r3f:** 3.3 fps, 354 ms JS and 50 ms GPU per frame. `writeBuffer` takes 3.9 s and `setIndexBuffer` 1.1 s of each 6 s window, so something re-uploads geometry every frame, probably props foliage or the grass in `props-scene.ts:896/997`. It never reached "ready" within 120 s.

## Acceptance

- [ ] Find the per-frame geometry upload on props-r3f (attribute `needsUpdate` / new BufferGeometry each frame) and stop it
- [ ] grass r3f: triangle budget like vanilla; compare r3f vs vanilla settings
- [ ] Both ≥ 30 fps on the 3070 at 2.2 MP
