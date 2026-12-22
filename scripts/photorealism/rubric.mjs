// 10-question / 50-point quantitative photorealism survey rubric, deterministic score computation,
// JSON schema for Gemini 4 Neon & Claude Opus 5.5, and structured prompt builder.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

export const RUBRIC_QUESTIONS = [
  {
    id: 'lighting_contrast_shadow',
    index: 1,
    factor: 'Lighting & Shadow Contrast',
    maxScore: 5,
    prompt:
      'Rate the direct-to-ambient lighting ratio, shadow sharpness/contact, and light-direction plausibility (0 = unlit/flat or broken shadows, 3 = credible CG directional key + fill, 5 = crisp photographic sunlight/night falloff and shadow penumbras).'
  },
  {
    id: 'grounding_contact_shadows',
    index: 2,
    factor: 'Grounding & Contact AO',
    maxScore: 5,
    prompt:
      'Rate how solidly objects/vegetation/buildings sit into the ground or water with zero floating gaps and convincing contact ambient occlusion / plinths / skirt interfaces (0 = visibly floating/detached, 5 = physically rooted with natural crevice AO).'
  },
  {
    id: 'material_pbr_response',
    index: 3,
    factor: 'PBR Material Differentiation',
    maxScore: 5,
    prompt:
      'Rate material specular/roughness/metalness differentiation across surfaces (stone/brick matte, foliage SSS translucency, glass Fresnel/reflections, wet asphalt/water speculars, metal vs rubber — 0 = plastic/uniform, 5 = physically distinct PBR behavior).'
  },
  {
    id: 'micro_detail_texture_scale',
    index: 4,
    factor: 'Micro-Detail & Texture Scale',
    maxScore: 5,
    prompt:
      'Rate fine surface texture resolution, normal/bump relief, grain/grit/aggregate readability, and real-world metric scale (0 = blurry flat untextured polygons or wildly mismatched masonry scale, 5 = sharp photographic micro-relief at camera distance).'
  },
  {
    id: 'geometry_silhouette_proportions',
    index: 5,
    factor: 'Geometry & Silhouette Fidelity',
    maxScore: 5,
    prompt:
      'Rate geometric craft: architectural/vehicular/botanical proportions, chamfers, thickness, overhangs, branching, and silhouette breakup vs. blocky box primitives (0 = crude primitives, 5 = intricate real-world silhouette at the viewed distance).'
  },
  {
    id: 'anti_tiling_artifact_freedom',
    index: 6,
    factor: 'Anti-Tiling & Artifact Freedom',
    maxScore: 5,
    prompt:
      'Rate absence of repeating grid/texture tiling, visible UV seams, Z-fighting, coplanar ghosts, moire shimmer, hard LOD borders, or clipping intersections (0 = severe seams/Z-fighting/repetitive grid, 5 = seamless and artifact-free).'
  },
  {
    id: 'atmosphere_sky_depth',
    index: 7,
    factor: 'Atmosphere & Aerial Depth',
    maxScore: 5,
    prompt:
      'Rate integration of sky/clouds/stars, atmospheric scattering, horizon haze, and distance perspective separating foreground, midground, and horizon (0 = harsh cutout background or flat fog wall, 5 = cohesive physical depth cueing).'
  },
  {
    id: 'color_albedo_tonemapping',
    index: 8,
    factor: 'Natural Albedos & Tonemapping',
    maxScore: 5,
    prompt:
      'Rate physical realism of colors (non-neon foliage/albedos, balanced shadows not crushed pitch-black, highlights not blown out, cohesive white balance & filmic contrast — 0 = cartoonish/oversaturated or clipped, 5 = natural filmic color rendition).'
  },
  {
    id: 'scene_density_composition',
    index: 9,
    factor: 'Scene Detail Density & Transitions',
    maxScore: 5,
    prompt:
      'Rate richness of believable secondary detail and biome/material transitions (shoreline foam, path shoulders, architectural trim/rooftop clutter/storefronts, leaf/rock scatter, debris/splashes — 0 = sterile empty stage, 5 = lived-in natural/architectural richness).'
  },
  {
    id: 'photographic_plausibility',
    index: 10,
    factor: 'Overall Photographic Plausibility',
    maxScore: 5,
    prompt:
      'Rate overall suspension of disbelief: does the image read as an authentic photograph (or physical phenomenon) rather than a procedural WebGL/CG test scene? (0 = unmistakably synthetic toy/wireframe/glitch, 3 = solid 3D showcase, 5 = photographic realism).'
  }
]

export const MAX_SCORE_OUT_OF_50 = RUBRIC_QUESTIONS.reduce((sum, q) => sum + q.maxScore, 0) // 50
export const MAX_SPECIFIC_SCORE_OUT_OF_10 = 10
export const MAX_TOTAL_SCORE_OUT_OF_60 = MAX_SCORE_OUT_OF_50 + MAX_SPECIFIC_SCORE_OUT_OF_10 // 60

export const SUGGESTION_CATEGORIES = ['geometry', 'shader', 'material', 'lighting', 'physics', 'scene-detail', 'other']

/** JSON schema for one model's structured review across one or more screenshots. */
export const REVIEW_OUTPUT_SCHEMA = {
  type: 'object',
  required: ['reviews'],
  properties: {
    reviews: {
      type: 'array',
      items: {
        type: 'object',
        required: ['shotId', 'questions', 'specificQuestions', 'summary', 'suggestions'],
        properties: {
          shotId: { type: 'string' },
          questions: {
            type: 'array',
            minItems: 10,
            maxItems: 10,
            items: {
              type: 'object',
              required: ['id', 'score', 'rationale'],
              properties: {
                id: { type: 'string' },
                score: { type: 'number', minimum: 0, maximum: 5 },
                rationale: { type: 'string' }
              }
            }
          },
          specificQuestions: {
            type: 'array',
            minItems: 2,
            maxItems: 2,
            items: {
              type: 'object',
              required: ['question', 'score', 'answer'],
              properties: {
                question: { type: 'string' },
                score: { type: 'number', minimum: 0, maximum: 5 },
                answer: { type: 'string' }
              }
            }
          },
          summary: { type: 'string' },
          defectsObserved: { type: 'array', items: { type: 'string' } },
          suggestions: {
            type: 'array',
            minItems: 2,
            maxItems: 6,
            items: {
              type: 'object',
              required: [
                'title',
                'category',
                'targetFiles',
                'expectedBenefit',
                'effort',
                'description',
                'codebaseChange'
              ],
              properties: {
                title: { type: 'string' },
                category: { type: 'string', enum: SUGGESTION_CATEGORIES },
                targetFiles: { type: 'array', items: { type: 'string' }, minItems: 1 },
                expectedBenefit: { type: 'number', minimum: 1, maximum: 10 },
                effort: { type: 'number', minimum: 1, maximum: 5 },
                description: { type: 'string' },
                codebaseChange: { type: 'string' }
              }
            }
          }
        }
      }
    }
  }
}

const round1 = (n) => Math.round(n * 10) / 10

/**
 * Deterministically normalize and sum a review's 10 identical general questions (`/50`) plus
 * its 2 photo-specific diagnostic questions (`/10`) into `/50`, `/10`, and `/60` totals.
 */
export function computeScore(review) {
  const byId = new Map()
  for (const item of review?.questions ?? []) {
    if (item && typeof item.id === 'string') {
      const clamped = Math.max(0, Math.min(5, Number(item.score) || 0))
      byId.set(item.id, round1(clamped))
    }
  }
  const normalizedQuestions = RUBRIC_QUESTIONS.map((q) => ({
    id: q.id,
    factor: q.factor,
    maxScore: q.maxScore,
    score: byId.get(q.id) ?? 0,
    rationale: review?.questions?.find((x) => x.id === q.id)?.rationale ?? ''
  }))
  const normalizedSpecific = (review?.specificQuestions ?? []).map((sq) => ({
    question: String(sq?.question ?? ''),
    maxScore: 5,
    score: round1(Math.max(0, Math.min(5, Number(sq?.score) || 0))),
    answer: String(sq?.answer ?? '')
  }))

  const scoreOutOf50 = round1(normalizedQuestions.reduce((acc, q) => acc + q.score, 0))
  const specSum = normalizedSpecific.reduce((acc, q) => acc + q.score, 0)
  const specificScoreOutOf10 =
    normalizedSpecific.length === 0
      ? 0
      : normalizedSpecific.length === 2
        ? round1(specSum)
        : round1((specSum / normalizedSpecific.length) * 2)
  const totalScoreOutOf60 = round1(scoreOutOf50 + specificScoreOutOf10)

  return {
    scoreOutOf50,
    specificScoreOutOf10,
    totalScoreOutOf60,
    maxScore: MAX_SCORE_OUT_OF_50,
    maxSpecificScore: MAX_SPECIFIC_SCORE_OUT_OF_10,
    maxTotalScore: MAX_TOTAL_SCORE_OUT_OF_60,
    percent: round1((scoreOutOf50 / MAX_SCORE_OUT_OF_50) * 100),
    totalPercent: round1((totalScoreOutOf60 / MAX_TOTAL_SCORE_OUT_OF_60) * 100),
    questions: normalizedQuestions,
    specificQuestions: normalizedSpecific
  }
}

/** Build the complete dual-model survey prompt for a batch of captured screenshots. */
export function buildReviewPrompt(shotsWithPaths, modelLabel = 'Reviewer') {
  const rubricText = RUBRIC_QUESTIONS.map((q) => `${q.index}. \`${q.id}\` (0-5) — **${q.factor}**: ${q.prompt}`).join(
    '\n'
  )

  const shotLines = shotsWithPaths
    .map(
      (s, i) =>
        `### Shot ${i + 1}: \`${s.shotId}\`\n` +
        `- Package: \`${s.pkg}\` | Type: \`${s.kind}\` | URL: \`${s.url}\`\n` +
        `- **What this photo is supposed to show (Intended Subject):** ${s.subject || `${s.pkg} ${s.kind} scene (${s.shotId})`}\n` +
        `- **Screenshot Image:** \`${s.imagePath}\`\n` +
        `- Relevant source files to inspect before proposing edits: ${(s.sourceFiles ?? []).map((f) => `\`${f}\``).join(', ')}`
    )
    .join('\n\n')

  return `You are **${modelLabel}** performing a rigorous, evidence-based photorealism visual review for \`threejs-worldgen\`.

## Your Task
For EACH shot below (one single-pass review per subject):
1. Read **What this photo is supposed to show (Intended Subject)** first, then open and carefully inspect its screenshot image. Judge BOTH photographic realism AND whether the expected subject, setting, lighting/time-of-day, and hero elements actually appear clearly in frame (flag missing, occluded, or off-subject elements explicitly in \`defectsObserved\` and score them down).
2. Read the listed relevant source files in the repository so your codebase improvement suggestions name exact real file paths, symbols, parameters, shaders (TSL), materials/textures, geometry builders, physics/simulation logic, or scene detail composition.
3. Score ALL **10 fixed general photorealism questions** (exact same 10 general questions asked for every image, \`0–5\` each = **50 points total** — never grade-inflate; be tough, clinical, and honest like a film VFX lookdev lead!):
${rubricText}
   Scoring anchors: \`0\` broken/blank/severe artifacts · \`1\` crude untextured CG · \`2\` obvious procedural/synthetic CG · \`3\` solid realtime 3D demo · \`4\` convincing AAA/offline lookdev · \`5\` indistinguishable from a real photograph.
4. Also write **exactly 2 photo-specific diagnostic questions** (\`0–5\` each = **10 points total**, giving **60 points combined** with the 50-point general rubric) in \`specificQuestions\` tailored strictly to what determines photorealism in THIS exact shot (e.g. wave crest foam breakup, awning fabric drape, bark pore depth, flame blackbody rolloff, asphalt joint transition), each scored 0–5 with a concise answer.
5. Propose **2–5 concrete, high-leverage codebase improvements** in \`suggestions\` (geometry, TSL shader nodes, procedural textures/materials, lighting/shadows/post, physics/logic, or adding authentic secondary scene detail). Each suggestion MUST specify:
   - \`title\` (crisp imperative action),
   - \`category\` (\`geometry\` | \`shader\` | \`material\` | \`lighting\` | \`physics\` | \`scene-detail\` | \`other\`),
   - \`targetFiles\` (exact repo-relative paths that would be edited, e.g. \`["packages/grass/src/materials.ts"]\`),
   - \`expectedBenefit\` (\`1–10\` potential photorealism uplift),
   - \`effort\` (\`1–5\` implementation complexity),
   - \`description\` (what visually looks non-photorealistic in this shot and why),
   - \`codebaseChange\` (exact algorithmic / shader / geometry / material change to implement in \`targetFiles\`).

${shotLines}

Return ONLY valid JSON matching the requested schema (root object \`{ "reviews": [...] }\`).`
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const manifestIdx = args.indexOf('--manifest')
  if (manifestIdx !== -1 && args[manifestIdx + 1]) {
    const manifest = JSON.parse(readFileSync(args[manifestIdx + 1], 'utf8'))
    const okShots = (manifest.shots ?? []).filter((s) => s.ok && s.imagePath)
    console.log(buildReviewPrompt(okShots))
  } else {
    console.log(
      JSON.stringify(
        {
          maxScore: MAX_SCORE_OUT_OF_50,
          maxSpecificScore: MAX_SPECIFIC_SCORE_OUT_OF_10,
          maxTotalScore: MAX_TOTAL_SCORE_OUT_OF_60,
          questions: RUBRIC_QUESTIONS
        },
        null,
        2
      )
    )
  }
}
