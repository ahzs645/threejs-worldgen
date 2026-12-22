# 17: States, triggers and blending (threejs-character)

**What to build:** An animation such as running is a state: the character's current state, such as running, walking or turning. Blend between states based on triggers, which are environmental or personal reasons for change. For example, an agent can have a trigger that changes it from running to ragdoll when it is hit at a certain velocity. Once that velocity is met, the agent stops running and switches to ragdoll.

**Blocked by:** None (can start immediately).

**Status:** resolved

- [x] Behaviour described in the imported issue body is implemented: package `threejs-character` (states, triggers,
      blending), on top of `threejs-ragdoll`
- [x] A state machine: states play a clip or a 1D blend tree (idle, walk, run by ground speed, shared phase);
      transitions with conditions, exit times, `'*'` sources, phase-synced smoothstep crossfades, non-interruptible
      fades (`packages/character/test/animation.test.ts`)
- [x] JSON triggers → actions: impact velocity/impulse, contact tags, fall height, slope, nearby tagged objects,
      time in state, ragdoll settled, variables, seeded `chance`, `all`/`any`/`not`; actions `setState`, `ragdoll`
      (powered/limp, strength curve, target state), `motorStrength`, `getUp`, `setVar`/`addVar`, `emit`; priority,
      cooldown, once; validated with clear errors (`packages/character/test/triggers.test.ts`)
- [x] A hit at a set velocity stops the run and switches to a ragdoll that keeps the run's momentum; a settled
      ragdoll gets up from its lying side, blending from its frozen pose (head moves < 5 cm in the switch frame), and
      runs on (`packages/character/test/character.test.ts`)
- [x] Deterministic (no `Math.random`; same inputs give bit-identical bodies), plain three.js first with
      `<Character>` in `threejs-character/react`
- [x] Vanilla and R3F sandboxes (`example/character/`) with the FPS counter, every option live in the shared panel
      manifest and covered by `check:options`

The rest of the CHARACTERS.md list (Mixamo/glTF bone map and retargeting, partial ragdoll, foot IK, effector layers,
solver-driven contact triggers) moved to common 81; the landing page and thumbnail to common 82.

**Type:** task · imported from GitHub

## Imported issue

- Imported from: [#30](https://github.com/AskAlice/threejs-worldgen/issues/30)
- State: OPEN
- Milestone: threejs-worldgen · M3 — Characters (CHARACTERS.md)
- Labels: enhancement, ready-for-agent, story, project:threejs-worldgen, area:characters
- Packages: shared
- Opened: 2026-10-13

## Request

An animation such as running is a state: the character's current state, such as running, walking or turning. Blend between states based on triggers, which are environmental or personal reasons for change. For example, an agent can have a trigger that changes it from running to ragdoll when it is hit at a certain velocity. Once that velocity is met, the agent stops running and switches to ragdoll.

Per CHARACTERS.md: Mixamo/glTF bone map + retargeting, poses as data, state machine with blend trees and synced crossfades, JSON triggers (impact velocity, contact tags, fall height, timers, chance, …) → actions (change state, full/partial ragdoll, motor strength curve, get up), foot IK on HeightFn terrain, MoGraph-style effector layers.

---
<sub>Migrated from Linear ASK-28 · created 2026-10-09 by Alice Knag · </sub>
<!-- linear-id: ASK-28 -->

## Comments

- **2026-12-08** — Reconciled against working tree: nothing has been implemented. There is no `threejs-character` workspace under `packages/`, and `packages/*/src` and `example/` have no state machine, blend tree, trigger or Mixamo/retargeting code. Everything still remains: the bone map and retargeting, state machine and crossfades, JSON triggers and actions, foot IK and effector layers.
- **2026-12-08** — `threejs-ragdoll` (common 16) is built with this in mind: `place(position, quaternion, pose, velocity)` hands an animated pose to physics at the moment of a hit, `setTarget(pose)` takes sampled clip poses (one quaternion per body), `setStrength(curve, bodies?)` ramps strength per body over time, and `readPose`, `settled`, `kineticEnergy` and `atLimit` read it back for blending out. Contact reports for hit triggers are common 77.
- **2026-12-08** — Built `packages/character` (threejs-character 0.1.0; root workspaces, tsconfig paths, typedoc entry
  points and the example vite package list each gained one entry). A `Character` owns a `threejs-ragdoll` Ragdoll and
  draws through it in both modes: animated, it samples procedural clips (idle, walk, run, turn, flinch, protect,
  getUpBack, getUpFront) into poses and places the bodies kinematically; on a `ragdoll` action it `place`s the ragdoll
  at the world pose with the run's velocity, `setStrength`s the curve and `setTarget`s the target state's pose; on
  `getUp` it reads `readPose`, picks the clip by the pelvis' facing, aligns the heading and blends the frozen pose
  into the clip. Hits come in through `character.hit({ body, impulse, speed, tag })` until common 77's contact
  reports can feed the same `impact`/`contact` conditions. Evidence: 28 new tests (9 triggers, 11 graph/clips,
  8 character), `npm test` 772/772, `npm run typecheck`, `check:options`, `check:manifests` all pass. Demos at 1280×720,
  WebGPU: vanilla 59.8 fps, R3F 59.9 fps (ragdoll pages measured alongside: 59.9 and 35.2); WebGL fallback 39.1 and
  31.7 fps. Earlier runs under GPU contention from parallel agents read 27–32 fps on both. Screenshots show the run, the knockdown → getUpBack and getUpFront
  rising (kept outside the repo). Follow-ups: common 81 (rest of CHARACTERS.md), 82 (landing page).
