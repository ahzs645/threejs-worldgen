# 50 + 10 Point Quantitative Photorealism Survey Rubric

Every screenshot is scored using **two complementary parts** (60 points total):
1. **General Photorealism Rubric — 50 points**: The exact same **10 universal questions** (`0.0–5.0` each = **out of 50**) asked identically for **every image** so packages, environments, and before/after rounds compare apples-to-apples.
2. **Photo-Specific Diagnostic Questions — 10 points**: **Exactly 2 subject-specific questions** (`0.0–5.0` each = **out of 10**) tailored to the visual phenomenon, geometry, shader, or composition of that specific shot.

## Scoring Anchors
- **0.0** — Broken / blank / severe visual failure (missing textures, severe Z-fighting, black frame)
- **1.0** — Primitive CG placeholder (flat-shaded boxes, neon colors, floating objects)
- **2.0** — Clearly synthetic procedural CG (obvious tiling, plastic specular, raw seams)
- **3.0** — Credible realtime 3D game/demo quality (solid composition, minor CG tells remain)
- **4.0** — High-craft modern offline/AAA lookdev (convincing materials, contact AO, lighting depth)
- **5.0** — Photographic realism (indistinguishable from a physical camera capture)

## The 10 Core Survey Questions (5 pts each = 50 pts)

1. **`lighting_contrast_shadow` — Lighting & Shadow Contrast (0–5)**
   Direct sunlight / point-light vs. sky ambient fill ratio, shadow penumbra crispness, light temperature contrast, and bounce readability.
2. **`grounding_contact_shadows` — Grounding & Contact AO (0–5)**
   Solid contact with ground/water/curbs/plinths, absence of floating gaps, crevice ambient occlusion, and skirt transitions.
3. **`material_pbr_response` — PBR Material Differentiation (0–5)**
   Distinct roughness/metalness/specularity across wood, brick, stone, painted metal, glass Fresnel, foliage SSS, rubber, asphalt, and water.
4. **`micro_detail_texture_scale` — Micro-Detail & Texture Scale (0–5)**
   High-frequency surface grain/aggregate/bark/weave, bump/normal relief, weathering variation, and accurate metric scale relative to camera distance.
5. **`geometry_silhouette_proportions` — Geometry & Silhouette Fidelity (0–5)**
   Real-world thickness, bevels, overhangs, branching, organic irregularity, and detailed silhouettes rather than boxy primitives.
6. **`anti_tiling_artifact_freedom` — Anti-Tiling & Artifact Freedom (0–5)**
   Absence of repeating grid/noise periodicity, UV seams, coplanar Z-fighting, shimmer/moire, harsh LOD pops, or geometry clipping.
7. **`atmosphere_sky_depth` — Atmosphere & Aerial Depth (0–5)**
   Cohesive sky scattering, clouds/stars, horizon blending, underwater attenuation or atmospheric perspective separating near/mid/far planes.
8. **`color_albedo_tonemapping` — Natural Albedos & Tonemapping (0–5)**
   Physical albedo ranges (non-cartoon greens/saturations), filmic highlight rolloff, shadow detail retention, and cohesive white balance.
9. **`scene_density_composition` — Scene Detail Density & Transitions (0–5)**
   Richness of secondary context props, biome/ground shoulders, trim, debris, vegetation stratification, and focal framing.
10. **`photographic_plausibility` — Overall Photographic Plausibility (0–5)**
    Holistic judgement: how effectively the complete frame sells a real physical place/phenomenon rather than a procedural CG sandbox.

## Allowed Improvement Axes

Reviewers and parallel implementation agents may propose and implement improvements across any rendering dimension:
- **Geometry** (bevels, thickness, overhangs, branching, terrain relief, shoreline skirts, mesh silhouettes)
- **Shaders (TSL / WGSL / GLSL)** (BRDF tweaks, SSR/refraction, SSS translucency, domain-warped anti-tiling, crevice AO, post-processing/bloom/tonemapping)
- **Textures & Materials** (roughness/metalness modulation, normal/bump contrast, weathering masks, `KHR_materials_variants`, wet/dry/snow/soot variation)
- **Lighting & Atmosphere** (key/fill balance, shadow bias/resolution, cloud self-shadowing, IBL intensity, emissive night balance, volumetric/aerial haze)
- **Physics & Simulation Logic** (wave spectrums, MPM surface reconstruction, foam/splash emission, placement distribution, terrain-aware snapping)
- **Scene Detail** (secondary props, curb fillets, gravel/litter scatter, facade trim, wakes, contact skirts)
