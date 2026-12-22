# 84: Crowd far LOD from baked bone-matrix textures

**Status:** resolved

**Blocked by:** None (can start immediately).

`threejs-crowd` (common 18) has two LOD tiers: an active ragdoll or full-rate animation near the focus, and
reduced-rate animation (`farHz`, ticks staggered over frames) beyond `lodDistance`. Every agent still poses its 15
ragdoll bodies on the CPU (clip sampling is most of the crowd's cost) and writes 15 instance matrices a frame. That
holds 120 agents at 50–58 fps, but not thousands. The far tier CHARACTERS.md asks for is GPU animation: clips baked
once into a bone-matrix texture and played in the vertex shader, with no CPU pose.

- [x] Bake each `threejs-character` clip (and the locomotion blend-tree speeds) into a texture of per-frame body
      matrices, from the same `CLIPS` the CPU samples
- [x] Far agents draw from the texture (one draw per body part or one skinned instanced mesh), with clip, phase,
      heading and position per instance; no `Character.update` while far (no CPU pose/clip sampling while far; steering
      and graph advance at staggered `farHz` ticks with `Character.posed = false`)
- [x] Hand-off far ↔ mid keeps the phase, so there is no pop at `lodDistance`
- [x] A 1000-agent demo setting runs at ≥30 fps on WebGPU and WebGL

## Comments

- Implemented `bakeClips` and `BakedCrowd` (`packages/crowd/src/baked.ts`), baking all `CLIPS` and neighbouring blend-tree motion pairs through the same `sampleClip` + `poseFromAngles` + `blendPoses` + `RagdollSim.place` path into an `RGBAFormat`/`FloatType` `DataTexture` (per-body quaternion + root-relative centre).
- Far agents render in one instanced draw (`Crowd.far`) using interleaved vertex/instance buffers (3 vertex buffers total, staying within WebGPU's 8-buffer limit), TSL `textureLoad` with dynamic zero-weight clip skipping, `normalLocal` rotation, and 24-bit packed sRGB look colours. Works on both WebGPU and WebGL2 with zero validation/console errors.
- Added `Character.posed` and `Character.samples()` (`packages/character/src/character.ts`, `graph.ts`), skipping CPU clip sampling and body posing while far (`far` agents are removed from `RagdollWorld` and switch tiers on the tick after their far tick so phase carries over cleanly; verified `< 2 cm` near→far and `< 6 cm` far→near in `packages/crowd/test/baked.test.ts`).
- Raised `count` slider range to `1000` (and `radius` to `120`) in `example/crowd/shared/crowd.panel.ts`.
- Paired A/B results on dev port 5263 (`example/crowd/vanilla/crowd.html`, screenshots in `/tmp/w3l-crowd-lod`):
  - WebGPU 120 agents: `5.15 ms → 1.80–1.91 ms` CPU/frame (`40.6 → 57.6–60.0 fps`)
  - WebGPU 500 agents: `20.20 ms → 5.02–7.42 ms` CPU/frame (`34.2 → 58.5–59.5 fps`)
  - WebGPU 1000 agents: `7.73–8.57 ms` CPU/frame (`54.5–58.5 fps`)
  - WebGL2 120 agents: `8.61 ms → 2.76–3.04 ms` CPU/frame (`43.5 → 47.3 fps`)
  - WebGL2 500 agents: `30.75 ms → 7.03–9.49 ms` CPU/frame (`24.1 → 43.8–57.1 fps`)
  - WebGL2 1000 agents: `17.17 ms` CPU/frame (`34.8 fps`, steady-state >30 fps)
