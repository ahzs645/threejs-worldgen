---
name: photoreal-review
description: >-
  Screenshot any threejs-worldgen package OR demo URL, run a high-concurrency dual-model 50+10 point
  quantitative photorealism survey (50 pts from 10 identical general questions asked for every image +
  10 pts from 2 photo-specific diagnostic questions) on both Gemini 4 Neon and Claude Opus 5.5,
  persist scores, feedback, and photos side-by-side in per-package folders (`review-<timestamp>.json` +
  `review-<timestamp>-photo.jpg`), extract & reuse shared cross-package rendering primitives,
  aggregate and group top suggestions by modified files, and dispatch parallel implementation agents
  across geometry, shaders, textures/materials, lighting, physics/logic, and scene detail.
  Use when asked to review, score, or improve the photorealism of any package or demo page in this repository.
---

# Photorealism Visual Review & Parallel Improvement Pipeline

Works in both **Antigravity** and **Claude Code**.

## Inputs

Accepts either:
- **A package name**: e.g. `city`, `threejs-city`, `grass`, `wave-function-collapse`, `wfc`, `water`, `particles`, `worldgen`, or `all`.
- **A demo page URL or path**: e.g. `http://localhost:8460/demo/city/vanilla/city.html`, `/demo/water/vanilla/water.html?preset=storm`, `wave-function-collapse/vanilla/volume-editor.html`, or a published URL.

## Store Layout (Per Package)

All review artifacts for each package live in `.scratch/photorealism/<pkg>/`:
- `review-<timestamp>.json` — feedback, defects observed, `/50` rubric scores (from both **Gemini 4 Neon** and **Claude Opus 5.5**), shot-specific Q&A, and ranked/status-tracked codebase suggestions for that screenshot & round.
- `review-<timestamp>-photo.jpg` — the exact JPEG screenshot evaluated by that review, stored directly beside `review-<timestamp>.json`.
- `history.json` — chronological multi-round index linking every `review-<timestamp>.json` + `review-<timestamp>-photo.jpg`, latest `/50` scores per `shotId`, and open/done suggestion totals.

Example:
```text
.scratch/photorealism/
  wave-function-collapse/
    history.json
    review-2026-12-07T04-12-10-001Z.json
    review-2026-12-07T04-12-10-001Z-photo.jpg
    review-2026-12-07T04-12-10-002Z.json
    review-2026-12-07T04-12-10-002Z-photo.jpg
```

## Procedure

### 1. Ensure Dev Server & Capture Screenshots

Verify the dev server is responding (`http://localhost:8460/demo/demos.html`); start `npm run dev` in the background if it is down.

Pick the next round ID for the resolved package (check `.scratch/photorealism/<pkg>/history.json` — e.g. `round-001`, `round-002`, ...) and run:

```bash
node scripts/photorealism/capture.mjs --target "<package-or-url>" --round <roundId> --concurrency 4
```

Output:
- Clean viewport JPEGs saved directly into `.scratch/photorealism/<pkg>/review-<timestamp>-photo.jpg` (pass `--out-dir <dir>` only for unreviewed smoke-check captures so no orphaned photos sit inside `<pkg>/`)
- Capture manifest at `.scratch/photorealism/runs/<roundId>/capture-manifest.json` linking each `shotId` to its `reviewTimestamp`, `photo`, and `imagePath`.

Verify every target shot succeeded with zero fatal runtime/shader errors before reviewing.

### 2. High-Concurrency Dual-Model 50 + 10 Point Photorealism Survey (`gemini-4-neon` + `claude-opus-5-5`)

> Keep screenshot image reads inside delegated review workers only (never load bulk photos into the coordinator context). Split large packages or multi-package sweeps into batches of 2–5 shots and dispatch **6–10 concurrent review workers** in parallel across both models.

Generate the standardized **50-point general rubric** (the exact same 10 general questions asked for every image) **+ 10-point photo-specific rubric** (2 subject-specific diagnostic questions × 5 pts = 10 pts, 60 pts total):

```bash
node scripts/photorealism/rubric.mjs --manifest .scratch/photorealism/runs/<roundId>/capture-manifest.json
```

See [references/rubric.md](references/rubric.md) for the exact 10 identical general questions (`0–5` each = **out of 50**) plus the **2 photo-specific diagnostic questions (`0–5` each = out of 10)**.

Dispatch **both** models in parallel against the captured screenshots and each shot's relevant `sourceFiles`:

1. **Gemini 4 Neon** (`gemini-4-neon`):
   - **Via T3 Code MCP (`delegate_task`):** `target: { providerInstanceId: "antigravity_2", driverKind: "antigravity", model: "gemini-4-neon", options: { thought_level: "high" } }`
   - **Fallback in Antigravity workflow / CLI:** `run_workflow` `agent(model="pro")` (write each batch `{ reviews: [...] }` via `write_file` to `.scratch/photorealism/runs/<roundId>/batches/<batchId>.json` and return a tiny flat status object via `finish`) OR `gemini -m gemini-4-neon -p ... -o json`
2. **Claude Opus 5.5** (`claude-opus-5-5`):
   - **Via T3 Code MCP (`delegate_task`):** `target: { providerInstanceId: "claudeAgent", driverKind: "claudeAgent", model: "claude-opus-5-5", options: { effort: "medium" } }`
   - **Fallback in Claude Code / CLI:** subagent or `claude -p --model claude-opus-5-5 ...`

Each reviewer must first read **What this photo is supposed to show (Intended Subject)** (`shot.subject`, `shot.pkg`, `shot.kind`, `shot.url` — automatically injected by `rubric.mjs`), inspect the captured photo(s), read the relevant codebase source files, score all **10 identical general questions (`0–5`, out of 50)** judging both visual realism and whether the expected subject/hero elements actually appear in frame, write and score **exactly 2 photo-specific diagnostic questions (`0–5` each, out of 10)**, and return structured JSON `{ reviews: [...] }` proposing concrete codebase improvements (geometry, TSL shaders, materials/textures, lighting/shadows/atmosphere, physics/simulation logic, or secondary scene detail) with exact repo-relative `targetFiles`.

**Single-pass rule:** Run **one review per subject per model** (`gemini-4-neon` + `claude-opus-5-5`). Never launch recursive fix -> re-review -> fix loops.

Persist **both** models' JSON outputs into `.scratch/photorealism/<pkg>/` so each `review-<timestamp>.json` merges both models' feedback side-by-side with its `review-<timestamp>-photo.jpg`:

```bash
node scripts/photorealism/store.mjs ingest --round <roundId> --model gemini-4-neon --input <gemini-reviews.json> --manifest .scratch/photorealism/runs/<roundId>/capture-manifest.json
node scripts/photorealism/store.mjs ingest --round <roundId> --model claude-opus-5-5 --input <claude-reviews.json> --manifest .scratch/photorealism/runs/<roundId>/capture-manifest.json
```

### 3. Generalize Recurring Themes, Aggregate, Rank & Group by Modified File

```bash
node scripts/photorealism/aggregate.mjs --package <pkg> --round <roundId> --top 15
```

Before dispatching package edits, scan the backlog for recurring cross-package requests (shadow frustum/bias calibration, ground-contact AO, contact shadow decals, grazing-angle specular AA, physical Fresnel glass, world-space micro-relief, backlit foliage SSS) and implement them **once** in leaf package `threejs-sky` (`packages/sky/src/shadows.ts` & `packages/sky/src/shading.ts`), then have downstream packages import and reuse those shared primitives instead of duplicating TSL shader/shadow code.

Optionally pass an LLM ranker's consolidated JSON ordering via `--apply-ranking <ranking.json>`. Every suggestion `#1..#N` has its rank stored permanently inside its `review-<timestamp>.json` file (so suggestions outside the top cut stay organized beside their screenshot photo for subsequent rounds).

`aggregate.mjs` uses union-find over `targetFiles` to partition the top suggestions into **disjoint file-owner groups** (`dispatch-plan.json`), ensuring parallel implementation agents never edit conflicting files.

### 4. Dispatch Parallel Implementation Agents (High Concurrency)

Launch all disjoint file-owner groups concurrently (target **6–10 concurrent workers** when independent packages/groups exist) owning strictly `group.targetFiles`:
- **When T3 Code MCP is available (`mcp_t3-code_delegate_task`), prefer spawning visible child agents (`role: "implementation"`, `isolation: "worktree"`)** so every agent appears visibly in the T3 Code thread list while modifying the source files; fall back to Antigravity `run_workflow` `workspace="branch"` or Claude Code worktree `Agent` only when `t3-code` is unavailable.
- Always reuse shared `threejs-sky` primitives (`configureDirectionalShadow`, `contactAONode`, `applyContactAO`, `createContactShadowDecal`, `specularAARoughnessNode`, `worldMicroReliefNode`, `glassFresnelColorNode`, `applyPhysicalGlass`, `backlitSSSNode`) rather than re-implementing shadows or PBR effects per package.
- Respect repo invariants: parametric JSON options, deterministic seeds, plain three.js first + R3F parity where applicable, JSDoc on any new exports (for TypeDoc), NEVER break public package exports or edit `.prove-it/snapshots/*/exports.txt`.
- Run `npm run typecheck`, `npm run check:options`, `npm run check:manifests`, and relevant package tests in the worker branch/worktree.

### 5. Integrate, Verify Single-Pass Completion & Show Before/After Photos

> **Strictly single-pass, non-recursive:** Do NOT iterate fix -> review -> fix -> review. Run one dual-model survey per subject, implement shared primitives + disjoint improvements once, capture After photos for Before/After comparison in chat, and stop (unless the user explicitly starts a fresh round).

1. Apply/merge all worker patches into the working branch and resolve any minor integration edge cases.
2. Mark implemented suggestion IDs `done` in the store:
   ```bash
   node scripts/photorealism/store.mjs mark-done --package <pkg> --ids <id1,id2,...> --round <roundId>
   ```
3. Verify: `npm run typecheck`, affected `node --conditions=worldgen-source --test ...`, `npm run check:options`, `npm run check:manifests`, and scoped `npx biome check --write <touched-files>`.
4. Re-capture After screenshots (`node scripts/photorealism/capture.mjs --target ... --out-dir ...` so unreviewed After-only verification shots do not create orphan unreviewed images inside `<pkg>/`) and present all **Before & After photos** in chat alongside a **Package Averages table (sorted highest to lowest)** with clickable links to each photo used for every package.
