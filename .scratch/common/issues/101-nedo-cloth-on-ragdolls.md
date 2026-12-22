# 101: NeDO cloth on ragdolls (WebGPU)

**What to build:** Run NeDO, the Neural Deformable Optimizer (https://github.com/zhojyu/nedo), with its pretrained
checkpoint in three.js WebGPU, and use it for garments on `threejs-ragdoll`.

Done so far:

- `scripts/nedo/export.py` turns `checkpoints/2026-12-05.pt` into `packages/ragdoll/src/nedo/weights.ts` (113,574
  float16 parameters, base64) and writes a torch reference forward pass to `packages/ragdoll/test/fixtures/nedo-golden.json`.
- `src/nedo/network.ts` (CPU reference network) and `src/nedo/model.ts` (cloth model, NeDO's energy gradients, CPU step).
- `src/cloth.ts` `NedoCloth`: the whole solver in TSL compute (predict, gradient gather, RMS, encoder, graph block,
  scale head, apply, finish, normals), up to 16 capsules plus a ground plane, drawn straight from the storage buffer.
- `src/ragdoll-cloth.ts` `RagdollCloth`: a cape or skirt pinned to the chest or hips, capsules interpolated across
  1/300 s substeps, re-dressed after a teleport; `<RagdollCloth>` in `threejs-ragdoll/react`.
- The ragdoll sandbox (R3F and vanilla) has a `garment` choice (cape, skirt, none) and a `RagdollCloth` panel class.

**Blocked by:** None (can start immediately).

**Status:** ready-for-human

**Type:** feature

- [x] CPU network matches torch on the checkpoint (max update error 3e-9)
- [x] Stretching and bending gradients match finite differences; a pinned cloth swings as a pendulum on the CPU solver
- [x] WebGPU kernels match the CPU reference step for step (3e-8 m after one step, SwiftShader WebGPU)
- [x] Cape hangs on a standing ragdoll, survives falls forward and backward (finite, no vertex inside a capsule)
- [x] Both sandbox variants load with the cape and no errors (SwiftShader WebGPU)
- [ ] Frame time measured on a real GPU (blocked on 2026-12-10: the loaded NVIDIA module 580 doesn't match
      nvidia-utils 620, Vulkan sees no device; needs a reboot)
- [ ] Decide whether to port NeDO's cloth-cloth contact and DAT (crumpled capes pass through themselves)
- [ ] Decide whether the cloth should replace the skinned cloak and robe outfits (ticket 89) instead of layering on them

## Comments

2026-12-10: First version. Limits on purpose: no self-collision, no two-way coupling, and the ground is one plane
fitted under the pelvis each frame. The default capsule margin is 3 cm so the cape clears the skinned tabard.
