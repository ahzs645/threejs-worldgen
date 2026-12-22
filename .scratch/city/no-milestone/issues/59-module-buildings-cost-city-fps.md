# 59: Module-built Blender buildings cost the city demos a third of their fps

**Status:** needs-triage
**Blocked by:** None (can start immediately).

When `assets/glb/` is served (Pages once common 133 lands, and any checkout with the GLBs), the city demos build their
Blender buildings from GD modules (`loadGdCatalogBuildingTemplate`) instead of the catalog GLBs. Back to back on the
headless harness (RTX 3070, branch `fix/crowd-gd-building`, module textures already shared):

| page | catalog buildings | module buildings |
| --- | --- | --- |
| `city/react/city-r3f.html` | 39.5 fps | 27 fps |
| `city/vanilla/city.html` | 39.6 fps | 19.9 fps (p95 67 ms, a 533 ms hitch) |

Both drop below the harness's 30 fps bar. Not yet measured: whether draw calls, per-building materials (each module
GLB still brings its own material objects) or triangle count dominate.

- [ ] Profile one module-building city load and name the cost
- [ ] Both city pages at or above their catalog-building fps with module buildings, or the demos pick catalog
      buildings on purpose (a decision for the maintainer)

## Comments

- **2026-12-13** — Found while fixing the module-texture OOM ([common 134](../../../common/issues/134-gd-building-demo-fails-outside-the-main-checkout.md)).
