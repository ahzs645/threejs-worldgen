import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, readFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { normalizeDemoHref, resolveTarget, SHOT_CATALOG, PACKAGES } from './photorealism/catalog.mjs'
import {
  computeScore,
  RUBRIC_QUESTIONS,
  MAX_SCORE_OUT_OF_50,
  MAX_SPECIFIC_SCORE_OUT_OF_10,
  MAX_TOTAL_SCORE_OUT_OF_60
} from './photorealism/rubric.mjs'
import {
  ingestReviews,
  markSuggestionsDone,
  screenshotRecordPath,
  packageDir,
  packageHistoryPath,
  listPackageReviews
} from './photorealism/store.mjs'
import { aggregateAndPlan, groupSuggestionsByFile } from './photorealism/aggregate.mjs'

describe('photorealism toolkit', () => {
  it('resolves package names, aliases, localhost URLs, and GitHub Pages URLs cleanly', () => {
    const byPkg = resolveTarget('threejs-city')
    assert.equal(byPkg.matchedBy, 'package')
    assert.equal(byPkg.pkg, 'city')
    assert.ok(byPkg.shots.length >= 4)

    const byAlias = resolveTarget('wfc')
    assert.equal(byAlias.pkg, 'wave-function-collapse')
    assert.ok(byAlias.shots.some((s) => s.url.includes('grammar.html')))

    const byUrl = resolveTarget('http://localhost:8460/demo/water/vanilla/water.html?preset=storm')
    assert.equal(byUrl.matchedBy, 'url')
    assert.equal(byUrl.pkg, 'water')
    assert.equal(byUrl.shots[0].shotId, 'water/env-coast-storm')

    const adHoc = resolveTarget('https://askalice.github.io/threejs-worldgen/demo/grass/react/corn-r3f.html?seed=99')
    assert.equal(adHoc.matchedBy, 'url')
    assert.equal(adHoc.pkg, 'grass')
    assert.equal(adHoc.shots[0].url, 'grass/react/corn-r3f.html?seed=99')

    assert.equal(normalizeDemoHref('population.html'), 'city/vanilla/city.html')
    assert.equal(PACKAGES.length, 15)
    assert.ok(SHOT_CATALOG.length >= 50)
  })

  it('computes exact /50 general + /10 photo-specific (/60 total) scores deterministically', () => {
    assert.equal(RUBRIC_QUESTIONS.length, 10)
    assert.equal(MAX_SCORE_OUT_OF_50, 50)
    assert.equal(MAX_SPECIFIC_SCORE_OUT_OF_10, 10)
    assert.equal(MAX_TOTAL_SCORE_OUT_OF_60, 60)
    const scored = computeScore({
      questions: RUBRIC_QUESTIONS.map((q, idx) => ({
        id: q.id,
        score: idx < 5 ? 4 : 3,
        rationale: 'ok'
      })),
      specificQuestions: [
        { question: 'Contact AO under facade?', score: 4.5, answer: 'Crisp.' },
        { question: 'Fresnel glass reflections?', score: 3.5, answer: 'Clear sky bounce.' }
      ]
    })
    assert.equal(scored.scoreOutOf50, 35)
    assert.equal(scored.specificScoreOutOf10, 8)
    assert.equal(scored.totalScoreOutOf60, 43)
    assert.equal(scored.maxScore, 50)
    assert.equal(scored.maxSpecificScore, 10)
    assert.equal(scored.maxTotalScore, 60)
    assert.equal(scored.percent, 70)

    // Legacy 3-question normalization stays scaled to /10
    const legacy = computeScore({
      questions: RUBRIC_QUESTIONS.map((q) => ({ id: q.id, score: 4, rationale: 'ok' })),
      specificQuestions: [
        { question: 'q1', score: 4, answer: 'a1' },
        { question: 'q2', score: 4, answer: 'a2' },
        { question: 'q3', score: 4, answer: 'a3' }
      ]
    })
    assert.equal(legacy.scoreOutOf50, 40)
    assert.equal(legacy.specificScoreOutOf10, 8)
    assert.equal(legacy.totalScoreOutOf60, 48)
  })

  it('persists dual-model reviews and multi-round pairs as review-<ts>.json beside review-<ts>-photo.jpg per package', (t) => {
    // The store converts PNG captures to JPEG through Pillow, which CI runners do not have.
    if (spawnSync('python3', ['-c', 'import PIL']).status !== 0) return t.skip('python3 with Pillow not available')
    const dir = mkdtempSync(join(tmpdir(), 'wg-store-test-'))
    try {
      const png1 = join(dir, 'tmp1.png')
      const png2 = join(dir, 'tmp2.png')
      execFileSync('python3', [
        '-c',
        'import sys; from PIL import Image; Image.new("RGB", (64, 36), (40, 80, 120)).save(sys.argv[1]); Image.new("RGB", (64, 36), (120, 90, 40)).save(sys.argv[2])',
        png1,
        png2
      ])
      const q = (val) => RUBRIC_QUESTIONS.map((x) => ({ id: x.id, score: val, rationale: 'test' }))
      ingestReviews({
        storeRoot: dir,
        roundId: 'round-001',
        modelId: 'gemini-4-neon',
        timestamp: '2026-12-07T04:01:00.000Z',
        reviews: [
          {
            shotId: 'city/fg-town-street',
            imagePath: png1,
            questions: q(3),
            specificQuestions: [
              { question: 'Do curbs touch asphalt?', score: 3, answer: 'Mostly.' },
              { question: 'Are facade reveals sharp?', score: 3.5, answer: 'Good.' }
            ],
            summary: 'Decent street framing.',
            suggestions: [
              {
                title: 'Add ambient occlusion strips at building base',
                category: 'shader',
                targetFiles: ['packages/city/src/materials.ts'],
                expectedBenefit: 8,
                effort: 2,
                description: 'Base looks ungrounded.',
                codebaseChange: 'Add contact AO gradient'
              }
            ]
          }
        ]
      })

      ingestReviews({
        storeRoot: dir,
        roundId: 'round-001',
        modelId: 'claude-opus-5-5',
        timestamp: '2026-12-07T04:02:00.000Z',
        reviews: [
          {
            shotId: 'city/fg-town-street',
            questions: q(4),
            specificQuestions: [
              { question: 'Window contrast?', score: 4, answer: 'Crisp.' },
              { question: 'Sidewalk contact AO?', score: 4.5, answer: 'Strong.' }
            ],
            summary: 'Clean facade alignment.',
            suggestions: [
              {
                title: 'Add ambient occlusion strips at building base',
                category: 'shader',
                targetFiles: ['packages/city/src/materials.ts'],
                expectedBenefit: 9,
                effort: 2,
                description: 'Wall-sidewalk contact is bright.',
                codebaseChange: 'Add AO near y=0'
              },
              {
                title: 'Vary sidewalk paver joint roughness',
                category: 'material',
                targetFiles: ['packages/props/src/roads.ts'],
                expectedBenefit: 6,
                effort: 2,
                description: 'Sidewalk looks uniform.',
                codebaseChange: 'Modulate roughness by paver cell noise'
              }
            ]
          }
        ]
      })

      const cityDir = packageDir(dir, 'city')
      const recFile = screenshotRecordPath(dir, 'city', 'city/fg-town-street')
      assert.ok(existsSync(recFile))
      assert.equal(dirname(recFile), cityDir)
      const rec = JSON.parse(readFileSync(recFile, 'utf8'))
      assert.equal(rec.roundId, 'round-001')
      assert.equal(rec.averageScoreOutOf50, 35) // avg of 30 and 40
      assert.equal(rec.averageSpecificOutOf10, 7.5) // avg of 6.5 and 8.5
      assert.equal(rec.averageTotalOutOf60, 42.5)
      assert.match(rec.photo, /^review-.*-photo\.jpg$/)
      const photoFile = join(cityDir, rec.photo)
      assert.ok(existsSync(photoFile))
      assert.equal(readFileSync(photoFile).slice(0, 2).toString('hex'), 'ffd8') // real JPEG SOI
      assert.equal(rec.suggestions.length, 2)
      const ao = rec.suggestions.find((s) => s.title.includes('ambient occlusion'))
      assert.deepEqual(ao.proposedByModels, ['gemini-4-neon', 'claude-opus-5-5'])
      assert.equal(ao.seenCount, 2)

      // Next round creates a distinct paired review-<ts>.json + review-<ts>-photo.jpg inside <pkg>/
      ingestReviews({
        storeRoot: dir,
        roundId: 'round-002',
        modelId: 'gemini-4-neon',
        timestamp: '2026-12-07T05:00:00.000Z',
        reviews: [
          {
            shotId: 'city/fg-town-street',
            imagePath: png2,
            questions: q(4.5),
            summary: 'Much better.',
            suggestions: []
          }
        ]
      })
      const reviews = listPackageReviews(dir, 'city')
      assert.equal(reviews.length, 2)
      const r2 = reviews[1]
      assert.equal(r2.roundId, 'round-002')
      assert.equal(r2.averageScoreOutOf50, 45)
      assert.ok(existsSync(join(cityDir, r2.photo)))
      assert.notEqual(r2.photo, rec.photo)

      const jpgs = readdirSync(cityDir).filter((f) => f.endsWith('-photo.jpg'))
      assert.equal(jpgs.length, 2)

      // Plan + union-find file grouping on round-001 (active open suggestions)
      const plan = aggregateAndPlan({ storeRoot: dir, pkg: 'all', roundId: 'round-001', top: 1 })
      assert.equal(plan.summary.openBacklogCount, 2)
      assert.equal(plan.groups.length, 1)
      assert.equal(rec.suggestions[0].id.startsWith('sugg-'), true)

      const grouped = groupSuggestionsByFile([
        { id: 'a', shotId: 'x/1', rank: 1, targetFiles: ['a.ts', 'shared.ts'] },
        { id: 'b', shotId: 'x/2', rank: 2, targetFiles: ['b.ts', 'shared.ts'] },
        { id: 'c', shotId: 'y/1', rank: 3, targetFiles: ['c.ts'] }
      ])
      assert.equal(grouped.length, 2)
      assert.deepEqual(grouped[0].targetFiles, ['a.ts', 'b.ts', 'shared.ts'])
      assert.deepEqual(grouped[1].targetFiles, ['c.ts'])

      const done = markSuggestionsDone({ storeRoot: dir, pkg: 'city', ids: [ao.id], commit: 'abc1234' })
      assert.equal(done.length, 1)
      const hist = JSON.parse(readFileSync(packageHistoryPath(dir, 'city'), 'utf8'))
      assert.equal(hist.totals.doneSuggestions, 1)
      assert.equal(hist.totals.openSuggestions, 1)
      assert.equal(hist.reviews.length, 2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
