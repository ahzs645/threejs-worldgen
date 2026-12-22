// Aggregates per-package `review-<timestamp>.json` files across models, applies global benefit
// rankings, keeps all lower-ranked suggestions organized in each review JSON right beside its
// `review-<timestamp>-photo.jpg`, and groups top suggestions by modified files via union-find.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { RUBRIC_QUESTIONS, computeScore } from './rubric.mjs'
import { DEFAULT_STORE_ROOT, listPackageDirs, listPackageReviews, packageDir, updatePackageHistory } from './store.mjs'

function readJson(path, fallback) {
  if (!existsSync(path)) return fallback
  return JSON.parse(readFileSync(path, 'utf8'))
}

function writeJson(path, data) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

/** Load the active review record per `shotId` across `<storeRoot>/<pkg>/review-*.json`. */
export function loadScreenshotRecords(storeRoot = DEFAULT_STORE_ROOT, pkg = 'all', roundId = null) {
  const pkgs = pkg === 'all' ? listPackageDirs(storeRoot) : [pkg]
  const byShot = new Map()
  for (const p of pkgs) {
    const records = listPackageReviews(storeRoot, p)
    for (const rec of records) {
      if (roundId && rec.roundId !== roundId) {
        if (!byShot.has(rec.shotId)) byShot.set(rec.shotId, rec)
        continue
      }
      byShot.set(rec.shotId, rec)
    }
  }
  return [...byShot.values()]
}

/**
 * Group ranked suggestions into conflict-free parallel work groups using union-find over `targetFiles`:
 * any two suggestions that share a modified file are placed into the same work group so parallel
 * agents never collide on file writes.
 */
export function groupSuggestionsByFile(suggestions) {
  const n = suggestions.length
  const parent = Array.from({ length: n }, (_, i) => i)
  const find = (x) => (parent[x] === x ? x : (parent[x] = find(parent[x])))
  const union = (a, b) => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent[rb] = ra
  }

  const byFile = new Map()
  for (let i = 0; i < n; i++) {
    for (const rawFile of suggestions[i].targetFiles ?? []) {
      const f = String(rawFile).trim().replace(/^\.\//, '')
      if (!f) continue
      const prev = byFile.get(f)
      if (prev === undefined) byFile.set(f, i)
      else union(prev, i)
    }
  }

  const groupsMap = new Map()
  for (let i = 0; i < n; i++) {
    const root = find(i)
    let g = groupsMap.get(root)
    if (!g) {
      g = { indices: [], files: new Set(), pkgSet: new Set() }
      groupsMap.set(root, g)
    }
    g.indices.push(i)
    for (const f of suggestions[i].targetFiles ?? []) g.files.add(String(f).trim().replace(/^\.\//, ''))
    for (const shotId of suggestions[i].affectedShotIds ?? [suggestions[i].shotId]) {
      g.pkgSet.add(String(shotId).split('/')[0])
    }
  }

  const groups = [...groupsMap.values()].map((g, idx) => {
    const items = g.indices.map((i) => suggestions[i]).sort((a, b) => (a.rank ?? 9999) - (b.rank ?? 9999))
    const files = [...g.files].sort()
    const pkgs = [...g.pkgSet].sort()
    const primaryPkg = pkgs[0] || 'repo'
    const slug = `group-${String(idx + 1).padStart(2, '0')}-${primaryPkg}-${createHash('sha1').update(files.join(',')).digest('hex').slice(0, 6)}`
    return {
      groupId: slug,
      packages: pkgs,
      targetFiles: files,
      topRank: Math.min(...items.map((x) => x.rank ?? 9999)),
      suggestionIds: items.flatMap((x) => x.memberSuggestionIds ?? [x.id]),
      suggestions: items
    }
  })

  groups.sort((a, b) => a.topRank - b.topRank)
  return groups
}

/**
 * Aggregate scores & open suggestions across `<storeRoot>/<pkg>/review-*.json` files, optionally
 * applying an agent ranking payload `{ ranked: [{ id, rank, benefitScore?, mergeMemberIds?, rationale? }] }`,
 * persist ranks back into each `review-<timestamp>.json`, and output `dispatch-plan.json` + `REPORT.md`.
 */
export function aggregateAndPlan({
  storeRoot = DEFAULT_STORE_ROOT,
  pkg = 'all',
  roundId = null,
  top = 15,
  rankingPayload = null,
  outDir = null
}) {
  const records = loadScreenshotRecords(storeRoot, pkg, roundId)

  const modelTotals = new Map()
  const factorTotals = new Map(RUBRIC_QUESTIONS.map((q) => [q.id, []]))
  const shotSummaries = []

  for (const rec of records) {
    const byModel = rec.reviewsByModel ?? {}
    let specSum = 0
    let specCount = 0
    for (const [m, rev] of Object.entries(byModel)) {
      if (!modelTotals.has(m)) modelTotals.set(m, [])
      modelTotals.get(m).push(rev.scoreOutOf50)
      specSum += rev.specificScoreOutOf10 ?? computeScore(rev).specificScoreOutOf10
      specCount += 1
      for (const q of rev.questions ?? []) {
        if (factorTotals.has(q.id)) factorTotals.get(q.id).push(q.score)
      }
    }
    const avg50 = rec.averageScoreOutOf50 ?? null
    const avgSpec = rec.averageSpecificOutOf10 ?? (specCount > 0 ? Math.round((specSum / specCount) * 10) / 10 : null)
    const avgTotal60 =
      rec.averageTotalOutOf60 ??
      (typeof avg50 === 'number' && typeof avgSpec === 'number' ? Math.round((avg50 + avgSpec) * 10) / 10 : null)
    shotSummaries.push({
      shotId: rec.shotId,
      pkg: rec.pkg,
      kind: rec.kind,
      url: rec.url,
      roundId: rec.roundId,
      reviewFile: rec._fileName,
      photoFile: rec.photo ?? null,
      averageScoreOutOf50: avg50,
      averageSpecificOutOf10: avgSpec,
      averageTotalOutOf60: avgTotal60,
      scoresByModel: Object.fromEntries(Object.entries(byModel).map(([m, r]) => [m, r.scoreOutOf50])),
      openSuggestions: (rec.suggestions ?? []).filter((s) => s.status !== 'done').length
    })
  }

  const avg = (arr) => (arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : null)
  const overallScores = shotSummaries.map((s) => s.averageScoreOutOf50).filter((v) => typeof v === 'number')
  const overallSpecScores = shotSummaries.map((s) => s.averageSpecificOutOf10).filter((v) => typeof v === 'number')
  const overallTotalScores = shotSummaries.map((s) => s.averageTotalOutOf60).filter((v) => typeof v === 'number')
  const envScores = shotSummaries
    .filter((s) => s.kind === 'environment')
    .map((s) => s.averageScoreOutOf50)
    .filter((v) => typeof v === 'number')
  const fgScores = shotSummaries
    .filter((s) => s.kind !== 'environment')
    .map((s) => s.averageScoreOutOf50)
    .filter((v) => typeof v === 'number')

  const pool = []
  const byId = new Map()
  for (const rec of records) {
    const shotScore = rec.averageScoreOutOf50 ?? 35
    for (const s of rec.suggestions ?? []) {
      if (s.status === 'done') continue
      const modelBoost = 1 + Math.max(0, (s.proposedByModels?.length ?? 1) - 1) * 0.28
      const lowScoreNeed = 1 + Math.max(0, 42 - shotScore) / 40
      const defaultScore = Math.round(s.expectedBenefit * modelBoost * lowScoreNeed * 100) / 100
      const entry = {
        ...s,
        shotScoreOutOf50: shotScore,
        affectedShotIds: [s.shotId],
        memberSuggestionIds: [s.id],
        defaultScore,
        rankingRationale: null
      }
      pool.push(entry)
      byId.set(s.id, entry)
    }
  }

  let rankedItems = []
  if (rankingPayload && Array.isArray(rankingPayload.ranked) && rankingPayload.ranked.length > 0) {
    const consumed = new Set()
    const ordered = [...rankingPayload.ranked].sort((a, b) => (a.rank ?? 9999) - (b.rank ?? 9999))
    for (const rItem of ordered) {
      const primary = byId.get(rItem.id)
      if (!primary || consumed.has(primary.id)) continue
      consumed.add(primary.id)
      const affected = new Set(primary.affectedShotIds)
      const members = new Set(primary.memberSuggestionIds)
      const files = new Set(primary.targetFiles)
      const models = new Set(primary.proposedByModels ?? [])

      for (const mid of rItem.mergeMemberIds ?? []) {
        const extra = byId.get(mid)
        if (!extra || consumed.has(mid)) continue
        consumed.add(mid)
        for (const sid of extra.affectedShotIds) affected.add(sid)
        for (const msid of extra.memberSuggestionIds) members.add(msid)
        for (const f of extra.targetFiles) files.add(f)
        for (const m of extra.proposedByModels ?? []) models.add(m)
      }

      if (Array.isArray(rItem.targetFiles) && rItem.targetFiles.length > 0) {
        for (const f of rItem.targetFiles) files.add(f)
      }

      rankedItems.push({
        ...primary,
        title: rItem.title || primary.title,
        targetFiles: [...files].sort(),
        affectedShotIds: [...affected].sort(),
        memberSuggestionIds: [...members].sort(),
        proposedByModels: [...models].sort(),
        benefitScore: rItem.benefitScore ?? primary.defaultScore,
        rankingRationale: rItem.rationale ?? null
      })
    }
    const unranked = pool
      .filter((x) => !consumed.has(x.id))
      .sort((a, b) => b.defaultScore - a.defaultScore || a.effort - b.effort)
    rankedItems = [...rankedItems, ...unranked]
  } else {
    rankedItems = [...pool].sort((a, b) => b.defaultScore - a.defaultScore || a.effort - b.effort)
  }

  rankedItems = rankedItems.map((item, idx) => ({ ...item, rank: idx + 1 }))
  const topItems = rankedItems.slice(0, top)
  const groups = groupSuggestionsByFile(topItems)

  const rankByMemberId = new Map()
  for (const item of rankedItems) {
    for (const mid of item.memberSuggestionIds) {
      rankByMemberId.set(mid, {
        rank: item.rank,
        mergedIntoId: item.id === mid ? null : item.id
      })
    }
  }
  const groupByMemberId = new Map()
  for (const g of groups) {
    for (const mid of g.suggestionIds) groupByMemberId.set(mid, g.groupId)
  }

  const touchedPkgs = new Set()
  for (const rec of records) {
    let changed = false
    for (const s of rec.suggestions ?? []) {
      if (s.status === 'done') continue
      const meta = rankByMemberId.get(s.id)
      const gid = groupByMemberId.get(s.id) ?? null
      if (meta && (s.rank !== meta.rank || s.fileGroup !== gid || s.mergedIntoId !== meta.mergedIntoId)) {
        s.rank = meta.rank
        s.fileGroup = gid
        s.mergedIntoId = meta.mergedIntoId
        changed = true
      }
    }
    if (changed && rec._recordPath) {
      const copy = { ...rec }
      delete copy._recordPath
      delete copy._fileName
      writeJson(rec._recordPath, copy)
      touchedPkgs.add(rec.pkg)
    }
  }
  for (const p of touchedPkgs) updatePackageHistory(storeRoot, p)

  const byPkgMap = new Map()
  for (const s of shotSummaries) {
    let bucket = byPkgMap.get(s.pkg)
    if (!bucket) {
      bucket = { pkg: s.pkg, scores50: [], scoresSpec10: [], scoresTotal60: [], photos: [] }
      byPkgMap.set(s.pkg, bucket)
    }
    if (typeof s.averageScoreOutOf50 === 'number') bucket.scores50.push(s.averageScoreOutOf50)
    if (typeof s.averageSpecificOutOf10 === 'number') bucket.scoresSpec10.push(s.averageSpecificOutOf10)
    if (typeof s.averageTotalOutOf60 === 'number') bucket.scoresTotal60.push(s.averageTotalOutOf60)
    if (s.photoFile) {
      bucket.photos.push({
        shotId: s.shotId,
        roundId: s.roundId,
        photoFile: s.photoFile,
        scoreOutOf50: s.averageScoreOutOf50
      })
    }
  }
  const packageAverages = [...byPkgMap.values()]
    .map((b) => ({
      pkg: b.pkg,
      shotsCount: b.photos.length || b.scores50.length,
      averageScoreOutOf50: avg(b.scores50),
      averageSpecificOutOf10: avg(b.scoresSpec10),
      averageTotalOutOf60: avg(b.scoresTotal60),
      photos: b.photos.sort((a, b2) => a.shotId.localeCompare(b2.shotId))
    }))
    .sort(
      (a, b) =>
        (b.averageScoreOutOf50 ?? -1) - (a.averageScoreOutOf50 ?? -1) ||
        (b.averageTotalOutOf60 ?? -1) - (a.averageTotalOutOf60 ?? -1) ||
        a.pkg.localeCompare(b.pkg)
    )

  const summary = {
    generatedAt: new Date().toISOString(),
    scope: pkg,
    roundId: roundId ?? 'latest',
    totalShots: shotSummaries.length,
    overallAverageOutOf50: avg(overallScores),
    overallSpecificOutOf10: avg(overallSpecScores),
    overallTotalOutOf60: avg(overallTotalScores),
    environmentAverageOutOf50: avg(envScores),
    foregroundAverageOutOf50: avg(fgScores),
    averageByModel: Object.fromEntries([...modelTotals.entries()].map(([m, arr]) => [m, avg(arr)])),
    packageAverages,
    averageByQuestion: RUBRIC_QUESTIONS.map((q) => ({
      id: q.id,
      factor: q.factor,
      averageOutOf5: avg(factorTotals.get(q.id) ?? [])
    })),
    openBacklogCount: rankedItems.length,
    topSelectedCount: topItems.length,
    workGroupCount: groups.length
  }

  const dest = outDir ?? (pkg === 'all' ? storeRoot : packageDir(storeRoot, pkg))

  const backlogOut = {
    summary,
    shots: shotSummaries.sort((a, b) => (a.averageScoreOutOf50 ?? 50) - (b.averageScoreOutOf50 ?? 50)),
    rankedBacklog: rankedItems
  }
  const dispatchPlanOut = {
    summary,
    topCount: topItems.length,
    groups
  }

  writeJson(join(dest, 'ranked-backlog.json'), backlogOut)
  writeJson(join(dest, 'dispatch-plan.json'), dispatchPlanOut)
  writeFileSync(join(dest, 'REPORT.md'), formatMarkdownReport(summary, shotSummaries, rankedItems, groups, pkg), 'utf8')

  return { summary, shotSummaries, rankedItems, groups, outDir: dest }
}

function formatMarkdownReport(summary, shots, ranked, groups, scopePkg) {
  const prefixFor = (s) => (scopePkg === 'all' ? `${s.pkg}/` : '')
  const lines = [
    `# Photorealism Review Report (${summary.scope} · ${summary.roundId})`,
    '',
    `- **Shots Reviewed:** ${summary.totalShots}`,
    `- **Overall Average:** **${summary.overallAverageOutOf50 ?? 'n/a'} / 50** general + **${summary.overallSpecificOutOf10 ?? 'n/a'} / 10** specific = **${summary.overallTotalOutOf60 ?? 'n/a'} / 60** total (Environments: ${summary.environmentAverageOutOf50 ?? 'n/a'}/50 · Foreground: ${summary.foregroundAverageOutOf50 ?? 'n/a'}/50)`,
    `- **By Model:** ${
      Object.entries(summary.averageByModel)
        .map(([m, v]) => `\`${m}\`: **${v}/50**`)
        .join(' · ') || 'none'
    }`,
    `- **Open Suggestion Backlog:** ${summary.openBacklogCount} total (Top ${summary.topSelectedCount} grouped into ${summary.workGroupCount} conflict-free parallel file groups)`,
    '',
    '## Package Averages (Highest to Lowest)',
    '',
    '| Rank | Package | Avg / 50 | Specific / 10 | Total / 60 | Shots | Photos |',
    '|---|---|---|---|---|---|---|',
    ...(summary.packageAverages ?? []).map((p, idx) => {
      const pfx = scopePkg === 'all' ? `${p.pkg}/` : ''
      const links = p.photos.map((ph) => `[${ph.shotId.replace(`${p.pkg}/`, '')}](${pfx}${ph.photoFile})`).join(' · ')
      return `| ${idx + 1} | \`${p.pkg}\` | **${p.averageScoreOutOf50 ?? 'n/a'}** | ${p.averageSpecificOutOf10 ?? 'n/a'} | ${p.averageTotalOutOf60 ?? 'n/a'} | ${p.shotsCount} | ${links} |`
    }),
    '',
    '## Rubric Factor Averages (out of 5)',
    '',
    '| # | Factor | Avg / 5 |',
    '|---|---|---|',
    ...summary.averageByQuestion.map((q, i) => `| ${i + 1} | ${q.factor} | **${q.averageOutOf5 ?? 'n/a'}** |`),
    '',
    '## Lowest-Scoring Shots First',
    '',
    '| Shot ID | Kind | General / 50 | Specific / 10 | Total / 60 | Models | Files |',
    '|---|---|---|---|---|---|---|',
    ...[...shots]
      .sort((a, b) => (a.averageScoreOutOf50 ?? 50) - (b.averageScoreOutOf50 ?? 50))
      .map((s) => {
        const ms = Object.entries(s.scoresByModel)
          .map(([m, v]) => `${m}: ${v}`)
          .join(', ')
        const pfx = prefixFor(s)
        const links = [
          s.reviewFile ? `[review](${pfx}${s.reviewFile})` : null,
          s.photoFile ? `[photo](${pfx}${s.photoFile})` : null
        ]
          .filter(Boolean)
          .join(' · ')
        return `| \`${s.shotId}\` | ${s.kind} | **${s.averageScoreOutOf50 ?? 'n/a'}** | ${s.averageSpecificOutOf10 ?? 'n/a'} | **${s.averageTotalOutOf60 ?? 'n/a'}** | ${ms} | ${links} |`
      }),
    '',
    `## Top ${summary.topSelectedCount} Parallel Work Groups (Grouped by Modified Files)`,
    ''
  ]

  for (const g of groups) {
    lines.push(`### \`${g.groupId}\` (${g.suggestions.length} suggestion(s))`)
    lines.push(`- **Files:** ${g.targetFiles.map((f) => `\`${f}\``).join(', ')}`)
    for (const s of g.suggestions) {
      lines.push(
        `- **#${s.rank}** \`${s.id}\` [${s.category}, benefit ${s.expectedBenefit}/10, effort ${s.effort}/5] — **${s.title}** (shots: ${s.affectedShotIds.map((id) => `\`${id}\``).join(', ')})`
      )
    }
    lines.push('')
  }

  const remaining = ranked.slice(summary.topSelectedCount)
  if (remaining.length > 0) {
    lines.push(`## Remaining Stored Backlog (#${summary.topSelectedCount + 1}–#${ranked.length})`)
    lines.push(
      'All remaining items stay saved in `.scratch/photorealism/<pkg>/review-<timestamp>.json` right beside their `-photo.jpg`:'
    )
    lines.push('')
    for (const s of remaining.slice(0, 40)) {
      lines.push(
        `- **#${s.rank}** \`${s.shotId}\` [${s.category}, benefit ${s.expectedBenefit}/10] — ${s.title} (${s.targetFiles.join(', ')})`
      )
    }
    if (remaining.length > 40) lines.push(`- … and ${remaining.length - 40} more in \`ranked-backlog.json\`.`)
    lines.push('')
  }

  return lines.join('\n')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const flag = (name, def = null) => {
    const idx = args.indexOf(`--${name}`)
    return idx !== -1 ? args[idx + 1] : def
  }
  const has = (name) => args.includes(`--${name}`)
  const pkg = has('all') ? 'all' : flag('package', 'all')
  const roundId = flag('round', null)
  const top = Number(flag('top', '15'))
  const storeRoot = flag('store', DEFAULT_STORE_ROOT)
  const rankPath = flag('apply-ranking', null)
  const rankingPayload = rankPath && existsSync(rankPath) ? readJson(rankPath, null) : null
  const outDir = flag('out', null)

  const res = aggregateAndPlan({ storeRoot, pkg, roundId, top, rankingPayload, outDir })
  console.log(
    `aggregate: ${res.summary.totalShots} shots (avg ${res.summary.overallAverageOutOf50 ?? 'n/a'}/50), ${res.summary.openBacklogCount} open suggestions -> top ${res.summary.topSelectedCount} in ${res.groups.length} disjoint file group(s) -> ${res.outDir}`
  )
}
