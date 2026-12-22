# 89: Ragdoll human body and fantasy clothing

**Status:** resolved

**Blocked by:** None (can start immediately).

Every ragdoll, character and crowd agent is drawn as 15 bare skin-coloured capsules (`packages/ragdoll/src/ragdoll.ts`
`BatchedMesh` of `CapsuleGeometry`, `packages/crowd/src/crowd.ts` one `InstancedMesh` of capsules per body). They read
as mannequins, not people: no hands, no face or hair, gaps and overlaps at every joint, and nobody wears anything.
Request: "our ragdoll needs clothes, make them look human, maybe fantasy themed".

Build a procedural human body and seeded fantasy outfits that ride the existing 15 ragdoll bodies as bones. The
physics stays the same, and only the drawing changes. Everything is generated in code (our own models; no scans or
third-party assets).

- [x] **Body:** one continuous procedural mesh, linear-blend skinned to the 15 `HUMANOID_BODIES` transforms (`hips` …
      `rightFoot`). No gaps or cracks at the neck, shoulders, elbows, hips or knees through the full joint limits. It
      has a human silhouette (shoulders wider than the waist, a tapered neck, calves and forearms), hands (mitten or
      simple fingers on the lower-arm bone), feet as shoes, a head with a nose and brow, and ears
- [x] **Hair and face:** a few seeded hair shapes (cropped, long, tied back, bald, plus a beard option) and skin and
      hair tones over a realistic seeded range
- [x] **Fantasy outfits:** at least 4 presets, each a skinned layer over the body (not separate rigid props), e.g.
  - villager: linen tunic, belt, trousers or skirt, boots
  - ranger: hooded cloak or cowl, leather jerkin, bracers
  - knight: gambeson or mail with a tabard and pauldrons
  - mage: long robe, sash, pointed or soft hat
  
  Each has seeded colour and trim variation, so a crowd of one preset is not identical. Cloth that hangs below the
  hips (robe, skirt, cloak) follows the legs without the legs poking through in a walk, a sit or a ragdoll fall
- [x] **Options:** `appearance` (or similar) on `Ragdoll`, `Character` and `Crowd` options: `outfit` preset or
      `'random'`, `seed`, and a `'capsules'` debug mode that keeps today's look (the joint-limit red tint still works
      there). The options follow `check:options` and have R3F props
- [x] **Crowd:** the crowd draws bodies and outfits instanced (GPU skinning from per-instance body matrices, or one
      skinned instanced mesh). Agents in a crowd pick outfits from their seed. Keep within the crowd's current fps at
      120 agents, and coordinate with the baked far LOD (common 84)
- [x] **Looks human** in screenshots of the ragdoll, character and crowd demos at 2 m and 20 m, on WebGPU and WebGL,
      with the FPS counter showing
- [x] **Deterministic:** the same seed gives the same body, hair and outfit, covered by unit tests on geometry and
      skin weights (e.g. every vertex has weights summing to 1, and only on adjacent bones)

## Comments

- Implemented procedural watertight linear-blend skinned human body (`packages/ragdoll/src/body-mesh.ts`), seeded hair/beards and 4 fantasy outfits (`villager`, `ranger`, `knight`, `mage`) in `packages/ragdoll/src/outfits.ts`, seeded palettes & skin-weight validator in `packages/ragdoll/src/appearance.ts`, TSL materials in `packages/ragdoll/src/material.ts`, and GPU-skinned instanced `CrowdHumanoidRenderer` in `packages/ragdoll/src/crowd-renderer.ts` (packing 15 bone matrices + 5 per-agent palette colours into a single `64 × N` RGBA32F `DataTexture` with interleaved vertex attributes to stay within WebGPU's 8-vertex-buffer limit).
- Wired `appearance` options (`outfit`, `seed`, `hair`, plus `'capsules'` debug mode) through `Ragdoll`, `Character`, `Crowd`, R3F props, and all sandbox panel manifests (`check:options` and `check:manifests` pass).
- Verified with unit tests (828/828 passing across the monorepo) and headless Chromium WebGPU + WebGL (`?webgl`) screenshots at 2 m and 20 m saved in `/tmp/w3o-clothing/`.
