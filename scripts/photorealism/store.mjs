// Persistent per-package photorealism review & photo store.
// Organized by package folder (`.scratch/photorealism/<pkg>/`), where each review session
// saves feedback, /50 scores, and ranked suggestions in `review-<timestamp>.json` right beside
// its screenshot `review-<timestamp>-photo.jpg`, plus a package-level `history.json`.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SHOT_CATALOG } from './catalog.mjs'
import { computeScore, SUGGESTION_CATEGORIES } from './rubric.mjs'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
export const DEFAULT_STORE_ROOT = join(ROOT, '.scratch/photorealism')

const NON_PACKAGE_DIRS = new Set(['runs', 'patches', 'packages'])

/** Safe filename slug for a `shotId` (e.g. `city/fg-town-street` -> `fg-town-street`). */
export function shotFileSlug(shotId, pkg) {
  const prefix = `${pkg}/`
  const rest = shotId.startsWith(prefix) ? shotId.slice(prefix.length) : shotId
  return rest.replace(/[^a-z0-9._-]+/gi, '-').replace(/^-|-$/g, '') || 'shot'
}

/** Filesystem-safe sortable ISO timestamp for filenames (e.g. `2026-12-07T04-01-18-001Z`). */
export function formatReviewTimestamp(dateOrIso = new Date()) {
  const d = dateOrIso instanceof Date ? dateOrIso : new Date(dateOrIso)
  const valid = Number.isNaN(d.getTime()) ? new Date() : d
  return valid.toISOString().replace(/[:.]/g, '-')
}

/** Deterministic suggestion ID keyed by screenshot + target files + normalized title. */
export function makeSuggestionId(shotId, targetFiles, title) {
  const filesKey = [...new Set((targetFiles ?? []).map((f) => String(f).trim()).filter(Boolean))].sort().join(',')
  const normTitle = String(title ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
  const hash = createHash('sha1').update(`${shotId}|${filesKey}|${normTitle}`).digest('hex').slice(0, 10)
  const pkgSlug = shotId.split('/')[0].replace(/[^a-z0-9]+/gi, '')
  return `sugg-${pkgSlug}-${hash}`
}

function readJson(path, fallback) {
  if (!existsSync(path)) return fallback
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return fallback
  }
}

function writeJson(path, data) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

export function packageDir(storeRoot = DEFAULT_STORE_ROOT, pkg) {
  return join(storeRoot, pkg)
}

export function reviewJsonPath(storeRoot = DEFAULT_STORE_ROOT, pkg, ts) {
  return join(packageDir(storeRoot, pkg), `review-${ts}.json`)
}

export function reviewPhotoPath(storeRoot = DEFAULT_STORE_ROOT, pkg, ts) {
  return join(packageDir(storeRoot, pkg), `review-${ts}-photo.jpg`)
}

/** Alias pointing to the latest review JSON matching `shotId` (or fallback filename) inside `<pkg>/`. */
export function screenshotRecordPath(storeRoot = DEFAULT_STORE_ROOT, pkg, shotId) {
  const recs = listPackageReviews(storeRoot, pkg).filter((r) => r.shotId === shotId)
  if (recs.length > 0) return recs[recs.length - 1]._recordPath
  return join(packageDir(storeRoot, pkg), `review-${shotFileSlug(shotId, pkg)}.json`)
}

export function packageHistoryPath(storeRoot = DEFAULT_STORE_ROOT, pkg) {
  return join(packageDir(storeRoot, pkg), 'history.json')
}

/** Discover all package directories directly inside `storeRoot` containing reviews or `history.json`. */
export function listPackageDirs(storeRoot = DEFAULT_STORE_ROOT) {
  if (!existsSync(storeRoot)) return []
  return readdirSync(storeRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !NON_PACKAGE_DIRS.has(d.name) && !d.name.startsWith('.'))
    .map((d) => d.name)
    .filter((name) => {
      const dir = join(storeRoot, name)
      const entries = readdirSync(dir)
      return entries.some((f) => f === 'history.json' || (f.startsWith('review-') && f.endsWith('.json')))
    })
    .sort()
}

/** Load all `review-*.json` records inside `<storeRoot>/<pkg>/` sorted chronologically. */
export function listPackageReviews(storeRoot = DEFAULT_STORE_ROOT, pkg) {
  const dir = packageDir(storeRoot, pkg)
  if (!existsSync(dir)) return []
  const files = readdirSync(dir)
    .filter((f) => f.startsWith('review-') && f.endsWith('.json') && !f.endsWith('-photo.json'))
    .sort()
  const records = []
  for (const f of files) {
    const full = join(dir, f)
    const rec = readJson(full, null)
    if (rec?.shotId) records.push({ ...rec, _recordPath: full, _fileName: f })
  }
  return records
}

/** Allocate a unique `YYYY-MM-DDTHH-MM-SS-mmmZ` timestamp inside `<storeRoot>/<pkg>/`. */
export function allocateReviewTimestamp(storeRoot = DEFAULT_STORE_ROOT, pkg, preferredIso = new Date().toISOString()) {
  const baseMs = Number.isNaN(new Date(preferredIso).getTime()) ? Date.now() : new Date(preferredIso).getTime()
  for (let offset = 0; offset < 10_000; offset++) {
    const ts = formatReviewTimestamp(new Date(baseMs + offset))
    if (!existsSync(reviewJsonPath(storeRoot, pkg, ts)) && !existsSync(reviewPhotoPath(storeRoot, pkg, ts))) {
      return ts
    }
  }
  return formatReviewTimestamp(new Date())
}

/** Convert/copy any captured image (`.png` or `.jpg`) to `<pkg>/review-<ts>-photo.jpg` cleanly. */
export function ensureReviewPhotoJpg(srcPath, destJpgPath, quality = 86) {
  if (!destJpgPath) return false
  if (srcPath && resolve(srcPath) === resolve(destJpgPath) && existsSync(destJpgPath)) return true
  if (!srcPath || !existsSync(srcPath)) return existsSync(destJpgPath)

  mkdirSync(dirname(destJpgPath), { recursive: true })
  const ext = extname(srcPath).toLowerCase()
  if (ext === '.jpg' || ext === '.jpeg') {
    copyFileSync(srcPath, destJpgPath)
    return true
  }

  const py = spawnSync(
    'python3',
    [
      '-c',
      'import sys; from PIL import Image; im = Image.open(sys.argv[1]).convert("RGB"); im.save(sys.argv[2], "JPEG", quality=int(sys.argv[3]), optimize=True)',
      srcPath,
      destJpgPath,
      String(quality)
    ],
    { stdio: 'pipe', timeout: 15_000 }
  )
  if (py.status === 0 && existsSync(destJpgPath)) return true
  copyFileSync(srcPath, destJpgPath)
  return true
}

function normalizeModelId(modelId) {
  const m = String(modelId ?? '')
    .trim()
    .toLowerCase()
  if (m.includes('opus')) return 'claude-opus-5-5'
  if (m.includes('fable')) return 'claude-fable-5-2'
  if (m.includes('neon')) return 'gemini-4-neon'
  return String(modelId ?? 'unknown').trim()
}

function normalizeSuggestion(raw, shotId, roundId, modelId, timestamp) {
  const category = SUGGESTION_CATEGORIES.includes(raw.category) ? raw.category : 'other'
  const targetFiles = [...new Set((raw.targetFiles ?? []).map((f) => String(f).trim()).filter(Boolean))].sort()
  const id = raw.id || makeSuggestionId(shotId, targetFiles, raw.title)
  return {
    id,
    shotId,
    title: String(raw.title ?? '').trim(),
    category,
    targetFiles: targetFiles.length ? targetFiles : [`packages/${shotId.split('/')[0]}/src/index.ts`],
    description: String(raw.description ?? '').trim(),
    codebaseChange: String(raw.codebaseChange ?? '').trim(),
    expectedBenefit: Math.max(1, Math.min(10, Number(raw.expectedBenefit) || 5)),
    effort: Math.max(1, Math.min(5, Number(raw.effort) || 3)),
    proposedByModels: [modelId],
    firstSeenRound: roundId,
    lastSeenRound: roundId,
    lastUpdated: timestamp,
    seenCount: 1,
    status: 'open',
    rank: null,
    fileGroup: null,
    mergedIntoId: null,
    implementedInCommit: null,
    implementedInRound: null
  }
}

function findShotMeta(shotId, extraShotMeta) {
  return (
    extraShotMeta?.get(shotId) ??
    SHOT_CATALOG.find((s) => s.shotId === shotId) ?? {
      shotId,
      pkg: shotId.split('/')[0] || 'unknown',
      scene: '',
      url: '',
      kind: 'foreground',
      subject: '',
      sourceFiles: []
    }
  )
}

function extractTsFromPhotoFilename(photoPath) {
  if (!photoPath) return null
  const m = String(photoPath).match(/review-([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9-]+Z)-photo\.jpg$/i)
  return m ? m[1] : null
}

/**
 * Ingest structured model reviews for a `roundId` and `modelId` into `.scratch/photorealism/<pkg>/`,
 * placing each review as `review-<timestamp>.json` right alongside `review-<timestamp>-photo.jpg`.
 * Dual-model reviews (e.g. Gemini 4 Neon + Claude Fable 5.2) for the same `(shotId, roundId)` merge
 * into the same `review-<timestamp>.json` + `review-<timestamp>-photo.jpg` pair.
 */
export function ingestReviews({
  storeRoot = DEFAULT_STORE_ROOT,
  roundId,
  modelId,
  reviews,
  shotMetaMap,
  timestamp = new Date().toISOString()
}) {
  const normModel = normalizeModelId(modelId)
  const touchedPkgs = new Set()
  const results = []

  for (const rawReview of reviews) {
    const shotId = rawReview?.shotId
    if (!shotId) continue
    const meta = findShotMeta(shotId, shotMetaMap)
    const pkg = meta.pkg || shotId.split('/')[0]
    touchedPkgs.add(pkg)

    const existingForPkg = listPackageReviews(storeRoot, pkg)
    const priorSameShot = existingForPkg.filter((r) => r.shotId === shotId && r.roundId !== roundId)
    const priorDoneById = new Map()
    for (const prev of priorSameShot) {
      for (const s of prev.suggestions ?? []) {
        if (s.status === 'done') priorDoneById.set(s.id, s)
      }
    }

    const existingSameRound = existingForPkg.find((r) => r.shotId === shotId && r.roundId === roundId)
    const srcImage = rawReview.imagePath ?? meta.imagePath ?? null
    const preferredTs =
      existingSameRound?.reviewTimestamp ??
      meta.reviewTimestamp ??
      extractTsFromPhotoFilename(srcImage) ??
      allocateReviewTimestamp(storeRoot, pkg, timestamp)

    const jsonPath = existingSameRound?._recordPath ?? reviewJsonPath(storeRoot, pkg, preferredTs)
    const photoName = existingSameRound?.photo ?? `review-${preferredTs}-photo.jpg`
    const destJpgPath = join(packageDir(storeRoot, pkg), photoName)
    const hasPhoto = ensureReviewPhotoJpg(srcImage, destJpgPath)

    const scored = computeScore(rawReview)
    const baseRecord = existingSameRound
      ? { ...existingSameRound }
      : {
          shotId,
          pkg,
          scene: meta.scene ?? '',
          url: meta.url ?? '',
          kind: meta.kind ?? 'foreground',
          subject: meta.subject ?? '',
          sourceFiles: meta.sourceFiles ?? [],
          roundId,
          timestamp,
          reviewTimestamp: preferredTs,
          photo: hasPhoto || existsSync(destJpgPath) ? photoName : null,
          averageScoreOutOf50: scored.scoreOutOf50,
          averageSpecificOutOf10: scored.specificScoreOutOf10,
          averageTotalOutOf60: scored.totalScoreOutOf60,
          reviewsByModel: {},
          suggestions: []
        }

    delete baseRecord._recordPath
    delete baseRecord._fileName

    baseRecord.scene = baseRecord.scene || meta.scene || ''
    baseRecord.url = baseRecord.url || meta.url || ''
    baseRecord.subject = baseRecord.subject || meta.subject || ''
    if (meta.sourceFiles?.length) baseRecord.sourceFiles = meta.sourceFiles
    if (hasPhoto || existsSync(destJpgPath)) baseRecord.photo = photoName
    baseRecord.reviewsByModel = baseRecord.reviewsByModel ?? {}
    baseRecord.suggestions = baseRecord.suggestions ?? []

    baseRecord.reviewsByModel[normModel] = {
      model: normModel,
      timestamp,
      scoreOutOf50: scored.scoreOutOf50,
      specificScoreOutOf10: scored.specificScoreOutOf10,
      totalScoreOutOf60: scored.totalScoreOutOf60,
      maxScore: scored.maxScore,
      maxSpecificScore: scored.maxSpecificScore,
      maxTotalScore: scored.maxTotalScore,
      percent: scored.percent,
      totalPercent: scored.totalPercent,
      questions: scored.questions,
      specificQuestions: scored.specificQuestions,
      summary: String(rawReview.summary ?? ''),
      defectsObserved: Array.isArray(rawReview.defectsObserved) ? rawReview.defectsObserved : []
    }

    const roundRevs = Object.values(baseRecord.reviewsByModel)
    const roundAvg50 =
      Math.round((roundRevs.reduce((a, r) => a + r.scoreOutOf50, 0) / Math.max(1, roundRevs.length)) * 10) / 10
    const roundAvg10 =
      Math.round(
        (roundRevs.reduce((a, r) => a + (r.specificScoreOutOf10 ?? computeScore(r).specificScoreOutOf10), 0) /
          Math.max(1, roundRevs.length)) *
          10
      ) / 10
    const roundAvg60 = Math.round((roundAvg50 + roundAvg10) * 10) / 10
    baseRecord.averageScoreOutOf50 = roundAvg50
    baseRecord.averageSpecificOutOf10 = roundAvg10
    baseRecord.averageTotalOutOf60 = roundAvg60

    for (const rawSugg of rawReview.suggestions ?? []) {
      const candidate = normalizeSuggestion(rawSugg, shotId, roundId, normModel, timestamp)
      const prevDone = priorDoneById.get(candidate.id)
      if (prevDone) {
        candidate.firstSeenRound = prevDone.firstSeenRound ?? candidate.firstSeenRound
        candidate.seenCount = (prevDone.seenCount ?? 1) + 1
        candidate.reopenedFromRound = prevDone.implementedInRound ?? prevDone.lastSeenRound
      }
      const existing = baseRecord.suggestions.find((s) => s.id === candidate.id)
      if (existing) {
        if (!existing.proposedByModels.includes(normModel)) existing.proposedByModels.push(normModel)
        existing.lastSeenRound = roundId
        existing.lastUpdated = timestamp
        existing.seenCount += 1
        existing.expectedBenefit = Math.max(existing.expectedBenefit, candidate.expectedBenefit)
        if (candidate.codebaseChange.length > existing.codebaseChange.length) {
          existing.codebaseChange = candidate.codebaseChange
        }
        if (candidate.description.length > existing.description.length) {
          existing.description = candidate.description
        }
        if (existing.status === 'done' && roundId !== existing.implementedInRound) {
          existing.reopenedInRound = roundId
        }
      } else {
        baseRecord.suggestions.push(candidate)
      }
    }

    writeJson(jsonPath, baseRecord)
    results.push({
      shotId,
      pkg,
      scoreOutOf50: scored.scoreOutOf50,
      specificScoreOutOf10: scored.specificScoreOutOf10,
      totalScoreOutOf60: scored.totalScoreOutOf60,
      roundAvg: roundAvg50,
      path: jsonPath,
      photoPath: baseRecord.photo ? destJpgPath : null
    })
  }

  for (const pkg of touchedPkgs) {
    updatePackageHistory(storeRoot, pkg)
  }

  return results
}

/** Recompute `<storeRoot>/<pkg>/history.json` from all `review-<ts>.json` files in `<pkg>/`. */
export function updatePackageHistory(storeRoot = DEFAULT_STORE_ROOT, pkg) {
  const records = listPackageReviews(storeRoot, pkg)
  const roundMap = new Map()
  const latestByShot = new Map()

  for (const rec of records) {
    let agg = roundMap.get(rec.roundId)
    if (!agg) {
      agg = {
        roundId: rec.roundId,
        timestamp: rec.timestamp,
        shotCount: 0,
        scores: [],
        specScores: [],
        totalScores: [],
        byModel: {}
      }
      roundMap.set(rec.roundId, agg)
    }
    agg.shotCount += 1
    if (typeof rec.averageScoreOutOf50 === 'number') agg.scores.push(rec.averageScoreOutOf50)
    const specAvg =
      typeof rec.averageSpecificOutOf10 === 'number'
        ? rec.averageSpecificOutOf10
        : (() => {
            const revs = Object.values(rec.reviewsByModel ?? {})
            if (!revs.length) return null
            const s = revs.reduce((a, r) => a + (r.specificScoreOutOf10 ?? computeScore(r).specificScoreOutOf10), 0)
            return Math.round((s / revs.length) * 10) / 10
          })()
    if (typeof specAvg === 'number') agg.specScores.push(specAvg)
    const totAvg =
      typeof rec.averageTotalOutOf60 === 'number'
        ? rec.averageTotalOutOf60
        : typeof rec.averageScoreOutOf50 === 'number' && typeof specAvg === 'number'
          ? Math.round((rec.averageScoreOutOf50 + specAvg) * 10) / 10
          : null
    if (typeof totAvg === 'number') agg.totalScores.push(totAvg)
    for (const [m, mr] of Object.entries(rec.reviewsByModel ?? {})) {
      if (!agg.byModel[m]) agg.byModel[m] = []
      agg.byModel[m].push(mr.scoreOutOf50)
    }

    // Chronological order ensures later reviews become latest for that shotId
    latestByShot.set(rec.shotId, rec)
  }

  const avg = (arr) => (arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : null)
  const rounds = [...roundMap.values()].map((r) => ({
    roundId: r.roundId,
    timestamp: r.timestamp,
    shotCount: r.shotCount,
    averageScoreOutOf50: avg(r.scores),
    averageSpecificOutOf10: avg(r.specScores),
    averageTotalOutOf60: avg(r.totalScores),
    averageByModel: Object.fromEntries(Object.entries(r.byModel).map(([m, arr]) => [m, avg(arr)]))
  }))

  let openSuggestions = 0
  let doneSuggestions = 0
  const reviewsList = records.map((rec) => {
    const open = (rec.suggestions ?? []).filter((s) => s.status !== 'done').length
    const done = (rec.suggestions ?? []).filter((s) => s.status === 'done').length
    openSuggestions += open
    doneSuggestions += done
    return {
      shotId: rec.shotId,
      roundId: rec.roundId,
      timestamp: rec.timestamp,
      reviewFile: rec._fileName,
      photoFile: rec.photo ?? null,
      scoreOutOf50: rec.averageScoreOutOf50,
      models: Object.keys(rec.reviewsByModel ?? {}).sort(),
      openSuggestions: open,
      doneSuggestions: done
    }
  })

  const screenshots = [...latestByShot.values()].map((rec) => ({
    shotId: rec.shotId,
    latestRoundId: rec.roundId,
    latestReviewFile: rec._fileName,
    latestPhotoFile: rec.photo ?? null,
    latestScoreOutOf50: rec.averageScoreOutOf50,
    openSuggestions: (rec.suggestions ?? []).filter((s) => s.status !== 'done').length
  }))

  const history = {
    pkg,
    updatedAt: new Date().toISOString(),
    screenshots,
    reviews: reviewsList,
    rounds,
    totals: { openSuggestions, doneSuggestions }
  }
  writeJson(packageHistoryPath(storeRoot, pkg), history)
  return history
}

/** Mark specific suggestion IDs (or merged group member IDs) as `done` across `<storeRoot>/<pkg>/review-*.json`. */
export function markSuggestionsDone({
  storeRoot = DEFAULT_STORE_ROOT,
  pkg = 'all',
  ids,
  commit = null,
  status = 'done',
  roundId = null
}) {
  const wanted = new Set(ids)
  const pkgs = pkg === 'all' ? listPackageDirs(storeRoot) : [pkg]
  const updated = []

  for (const p of pkgs) {
    const records = listPackageReviews(storeRoot, p)
    let pkgChanged = false
    for (const rec of records) {
      let changed = false
      for (const s of rec.suggestions ?? []) {
        if (wanted.has(s.id) || (s.mergedIntoId && wanted.has(s.mergedIntoId))) {
          s.status = status
          if (commit) s.implementedInCommit = commit
          if (roundId) s.implementedInRound = roundId
          s.lastUpdated = new Date().toISOString()
          changed = true
          updated.push({ pkg: p, shotId: rec.shotId, id: s.id, status })
        }
      }
      if (changed) {
        const cleanRec = { ...rec }
        delete cleanRec._recordPath
        delete cleanRec._fileName
        writeJson(rec._recordPath, cleanRec)
        pkgChanged = true
      }
    }
    if (pkgChanged) updatePackageHistory(storeRoot, p)
  }
  return updated
}

/**
 * Migrate legacy `<storeRoot>/packages/<pkg>/screenshots/*.json` + `rounds/<r>/shots/*.png` records
 * directly into `<storeRoot>/<pkg>/review-<ts>.json` and `<storeRoot>/<pkg>/review-<ts>-photo.jpg`.
 */
export function migrateLegacyStore(storeRoot = DEFAULT_STORE_ROOT) {
  const legacyRoot = join(storeRoot, 'packages')
  if (!existsSync(legacyRoot)) return { migrated: 0, packages: [] }

  const pkgs = readdirSync(legacyRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort()

  let migrated = 0
  for (const pkg of pkgs) {
    const shotsDir = join(legacyRoot, pkg, 'screenshots')
    if (!existsSync(shotsDir)) continue
    const files = readdirSync(shotsDir)
      .filter((f) => f.endsWith('.json'))
      .sort()
    const existing = listPackageReviews(storeRoot, pkg)

    for (const f of files) {
      const legacyRec = readJson(join(shotsDir, f), null)
      if (!legacyRec?.shotId) continue

      for (const round of legacyRec.rounds ?? []) {
        if (existing.some((r) => r.shotId === legacyRec.shotId && r.roundId === round.roundId)) continue

        const modelTimestamps = Object.values(round.reviewsByModel ?? {})
          .map((m) => m.timestamp)
          .filter(Boolean)
          .sort()
        const tsIso = modelTimestamps[0] ?? round.timestamp ?? new Date().toISOString()
        const ts = allocateReviewTimestamp(storeRoot, pkg, tsIso)
        const photoName = `review-${ts}-photo.jpg`
        const destJpg = reviewPhotoPath(storeRoot, pkg, ts)
        const hasPhoto = ensureReviewPhotoJpg(round.imagePath, destJpg)

        const roundSuggestions = (legacyRec.suggestions ?? []).filter(
          (s) =>
            s.lastSeenRound === round.roundId ||
            s.firstSeenRound === round.roundId ||
            (legacyRec.rounds?.length ?? 1) === 1
        )

        const migratedRecord = {
          shotId: legacyRec.shotId,
          pkg,
          scene: legacyRec.scene ?? '',
          url: legacyRec.url ?? '',
          kind: legacyRec.kind ?? 'foreground',
          subject: legacyRec.subject ?? '',
          sourceFiles: legacyRec.sourceFiles ?? [],
          roundId: round.roundId,
          timestamp: tsIso,
          reviewTimestamp: ts,
          photo: hasPhoto ? photoName : null,
          averageScoreOutOf50: round.averageScoreOutOf50 ?? legacyRec.latestScoreOutOf50 ?? null,
          reviewsByModel: round.reviewsByModel ?? {},
          suggestions: roundSuggestions
        }
        writeJson(reviewJsonPath(storeRoot, pkg, ts), migratedRecord)
        migrated += 1
      }
    }
    updatePackageHistory(storeRoot, pkg)
  }

  return { migrated, packages: pkgs }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const cmd = args[0]
  const flag = (name, def = null) => {
    const idx = args.indexOf(`--${name}`)
    return idx !== -1 ? args[idx + 1] : def
  }
  const storeRoot = flag('store', DEFAULT_STORE_ROOT)

  if (cmd === 'ingest') {
    const inputPath = flag('input')
    const roundId = flag('round', 'round-001')
    const modelId = flag('model', 'gemini-4-neon')
    const manifestPath = flag('manifest')
    if (!inputPath) {
      console.error(
        'Usage: store.mjs ingest --input <reviews.json> --round <id> --model <name> [--manifest <capture.json>]'
      )
      process.exit(1)
    }
    const raw = JSON.parse(readFileSync(inputPath, 'utf8'))
    const reviews = Array.isArray(raw) ? raw : (raw.reviews ?? [])
    const shotMetaMap = new Map()
    if (manifestPath && existsSync(manifestPath)) {
      const man = JSON.parse(readFileSync(manifestPath, 'utf8'))
      for (const s of man.shots ?? []) shotMetaMap.set(s.shotId, s)
    }
    const res = ingestReviews({ storeRoot, roundId, modelId, reviews, shotMetaMap })
    console.log(`store ingest: updated ${res.length} review(s) for model=${modelId} round=${roundId}`)
  } else if (cmd === 'mark-done') {
    const pkg = flag('package', 'all')
    const idsCsv = flag('ids', '')
    const commit = flag('commit', null)
    const roundId = flag('round', null)
    const ids = idsCsv
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    const res = markSuggestionsDone({ storeRoot, pkg, ids, commit, roundId })
    console.log(`store mark-done: updated ${res.length} suggestion(s)`)
  } else if (cmd === 'migrate-legacy') {
    const res = migrateLegacyStore(storeRoot)
    console.log(`store migrate-legacy: migrated ${res.migrated} review(s) across ${res.packages.length} package(s)`)
  } else {
    console.error('Unknown command. Use `ingest`, `mark-done`, or `migrate-legacy`.')
    process.exit(1)
  }
}
