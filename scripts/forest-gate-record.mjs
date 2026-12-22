// The forest gate's decisions that need no GPU, kept apart from the gate so `npm test` can import them: what
// `forest-gate.mjs --record` writes (common 143), and what a page load that failed and the whole run come to (common 157).

/**
 * Exit status for "retry later" (sysexits EX_TEMPFAIL): the GPU lock wait timed out, --record skipped busy views, or a
 * page lost its load to a host network change twice.
 */
export const TEMPFAIL = 75
/** Chrome aborts loads in flight with this when the host's network interfaces change (Docker adds and drops veths). */
export const NETWORK_CHANGED = 'net::ERR_NETWORK_CHANGED'

/**
 * What a page load that failed (`errors`: the failure and the page's console and network errors) on its `attempt`th
 * navigation comes to: `retry` (navigate again) on the first when Chrome aborted it with net::ERR_NETWORK_CHANGED,
 * `LATER` (its views are not run, and the gate exits 75) when the retry was aborted that way too, else `FAIL`.
 */
export function pageLoadStatus(attempt, errors) {
  if (!errors.some((e) => e.includes(NETWORK_CHANGED))) return 'FAIL'
  return attempt < 2 ? 'retry' : 'LATER'
}

/** The gate's exit status: 1 when a view failed; else 75 when a view is `LATER` or --record `skipped` one; else 0. */
export function exitStatus(results, skipped) {
  if (results.some((r) => r.status !== 'ok' && r.status !== 'LATER')) return 1
  return results.some((r) => r.status === 'LATER') || skipped.length ? TEMPFAIL : 0
}

/**
 * The baseline views after a record run: `prev` (the baseline's views) with each measured view replaced by its passes
 * merged, keeping the better fps and the worse main thread, upload and GPU memory, so the next run's noise (the gallery
 * switches between about 460 and 800 KB of upload per frame) stays inside the tolerance. Passes measured while the
 * 1-minute load was at or above `busyLoad` are dropped; a view with no other pass keeps its `prev` entry (or none) and
 * is listed in `skipped` with the loads it was measured at.
 */
export function recordViews(prev, results, busyLoad) {
  const views = { ...prev }
  const skipped = []
  const passes = Map.groupBy(
    results.filter((r) => r.fps != null),
    (r) => r.key
  )
  for (const [key, runs] of passes) {
    const calm = runs.filter((r) => r.load < busyLoad)
    if (!calm.length) {
      skipped.push({ key, loads: runs.map((r) => r.load), kept: key in views })
      continue
    }
    const worst = (k) => {
      const v = calm.map((r) => r[k]).filter((x) => x != null)
      return v.length ? Math.max(...v) : null
    }
    views[key] = {
      fps: Math.max(...calm.map((r) => r.fps)),
      mainMs: worst('mainMs'),
      uploadKB: worst('uploadKB'),
      gpuMB: worst('gpuMB'),
      errors: Math.max(...calm.map((r) => r.errors?.length ?? 0))
    }
  }
  return { views, skipped }
}
