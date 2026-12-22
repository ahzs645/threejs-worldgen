# 77: Ragdoll colliders beyond the heightfield (props, trees, other ragdolls)

**Status:** resolved

**Blocked by:** None (can start immediately). Wanted by common 17 (impact triggers) and 18 (crowds).

`threejs-ragdoll` (common 16) collides with the ground height function and with itself only. A ragdoll falls through
props, tree trunks, buildings, vehicles and other ragdolls. CHARACTERS.md asks for a Jolt adapter (Rapier fallback);
common 16 shipped its own small deterministic XPBD solver instead (no new dependency), so this ticket decides how the
rest of the world collides with it.

- [x] Decide: simple static colliders in the own solver (capsules, boxes, spheres; tree trunks and props as proxies)
      plus ragdoll-against-ragdoll capsule pairs, or a Jolt/Rapier adapter behind the same `RagdollSim` API
      — own solver: `ColliderSet` (sphere, capsule, box; grid broadphase) and `RagdollWorld` (ragdoll pairs, sweep
      and prune), no new dependency
- [x] A ragdoll dropped onto a prop or against a trunk stops on it and settles; two ragdolls pile up instead of
      passing through each other
- [x] Contact reports (body, point, normal, impulse) per step, so a character can trigger on hits (common 17)
- [x] Determinism and the stability tests still hold

## Comments
- **2026-12-08** — `threejs-character` (common 17) is waiting on these reports. Its triggers read `TriggerContext.hits`,
  a list of `{ body, impulse, speed, tag }` for the current step, which `Character.hit()` fills today. The solver
  should drain one event per new or strengthened contact each step:
  - `body`: the ragdoll body name
  - `tag`: the tag of the other collider
  - impulse, as a vector and a magnitude
  - relative normal speed
  - contact point

  The `impact` and `contact` conditions then work unchanged. Partial ragdoll also needs a per-body kinematic mode;
  that is tracked in common 81.
- **2026-12-08** — Done in the own XPBD solver, no Jolt or Rapier: the acceptance needs simple shapes, ragdoll pairs
  and a deterministic contact stream, which the solver already does, and an engine would add a WASM dependency and
  give up bit-identical replays.
  - `ColliderSet` (`packages/ragdoll/src/colliders.ts`) holds sphere, capsule and box colliders (rotated boxes,
    tags), plain JSON, in a uniform X/Z grid. A query looks only at the cells under it: 2 m among 5000 colliders
    visits fewer than 40. The narrowphase is signed distance at the capsule's ends and at its deepest point
    (closed form for spheres and capsules, golden section for boxes), so a limb lies flat on a crate.
  - The solver step is split into begin, solve, finish and end phases. `RagdollWorld`
    (`packages/ragdoll/src/world.ts`) steps its members in lockstep substeps, finds body pairs once per step (sweep
    on X over the sims, then body bounds) and solves them two-sided with friction. A `kinematic` member (an animated
    character placed every frame) is an obstacle that hears its hits.
  - Contact events (`ContactEvent`: body, other tag (`ground`, collider tag, other `sim.tag`), impulse vector and
    magnitude, relative normal speed, point, normal) come from `ContactTracker`: one per new pair, or per pair whose
    impulse grows by more than `contactThreshold` (new option, 2 N·s) from one step to the next. They are drained
    with `drainContacts()`, and at most 256 wait if nobody drains.
  - `threejs-character` drains them every tick into `TriggerContext.hits`, so `impact` and `contact` work unchanged;
    `hit()` stays the manual path. It also takes `colliders`, and it sets its sim kinematic while animated.
  - Tests: `packages/ragdoll/test/contacts.test.ts` (15, TDD: distances, broadphase vs brute force, crate, trunk,
    boulder, pile, kinematic, tracker filtering, landing events, pressed-harder events, ragdoll-pair tags, same seed
    gives the same contact stream bit for bit, 4-ragdoll pile on a crate never gains energy) and 3 new in
    `packages/character/test/character.test.ts` (physics feeds triggers, ragdoll thrown into a standing character in
    a world knocks it down, `hit()` still works). The existing ragdoll determinism and stability tests pass
    unchanged.
  - Cost: 100 animated characters 1.7–2.1 ms/frame before and after (node, noise). Ragdoll demo 59.9 fps and
    character demo 59.8 fps on WebGPU; the ragdoll HUD shows the hardest contact event.
