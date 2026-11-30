// When a capture has to be answered by. The capture's own budget (`CAPTURE_BUDGET_MS`, pgmaps-capture.ts) runs from the
// scene being settled, but PGMaps' road-view bridge (src/pages/dev-forestry/ExternalRoadRenderer.tsx there) starts its
// 180 s clock when it posts the capture's scene: the build, the first full frame and the capture all come out of it. A
// build of a wide package that takes a minute left the samples their whole 120 s, and the reply came after PGMaps had
// given up (egmont-point-vp01 and marblehead-vp7-lardeau-flats in the engine library's run). A caller that says how
// long it still waits (`timeLeftMs` on the request, as of posting it) gets the samples cut to fit; one that says
// nothing keeps the old budget. No DOM, no three.js: the tests run these in Node.

/** Time kept back from the caller's limit for what follows the last sample, milliseconds: a fixed part... */
export const REPLY_RESERVE_MS = 5_000
/** ...and a part per frame (its flat passes, read-backs and PNG, and the next frame's warm-up renders). */
export const REPLY_RESERVE_PER_FRAME_MS = 3_000
/** The watchdog answers this long before the caller's limit, so its error arrives while the caller still listens. */
export const WATCHDOG_LEAD_MS = 2_000

/**
 * The time (on the engine's clock, `performance.now()`) the caller stops waiting, from a request's `timeLeftMs` and
 * when the request arrived; null when the request does not say (a positive, finite number of milliseconds).
 */
export function replyDeadline(arrivedAt: number, timeLeftMs: unknown): number | null {
  return typeof timeLeftMs === 'number' && Number.isFinite(timeLeftMs) && timeLeftMs > 0 ? arrivedAt + timeLeftMs : null
}

/**
 * When a capture's samples must stop: its own budget from the scene being settled, or sooner when the caller's
 * deadline (less what the frames still need after their samples) comes first. Never before `settledAt`: a frame always
 * keeps its first sample.
 */
export function sampleDeadline(settledAt: number, budgetMs: number, replyBy: number | null, frames: number): number {
  const own = settledAt + budgetMs
  if (replyBy === null) return own
  const reserve = REPLY_RESERVE_MS + REPLY_RESERVE_PER_FRAME_MS * Math.max(1, frames)
  return Math.max(settledAt, Math.min(own, replyBy - reserve))
}

/**
 * How long the watchdog waits from the request's arrival before answering with an error: `WATCHDOG_LEAD_MS` before
 * the caller's deadline when there is one, sooner or later than `fallbackMs` (at once when it has passed: PGMaps'
 * road view leaves less after a long build, its background renders wait 15 min), else `fallbackMs`.
 */
export function watchdogDelay(arrivedAt: number, replyBy: number | null, fallbackMs: number): number {
  if (replyBy === null) return fallbackMs
  return Math.max(0, replyBy - WATCHDOG_LEAD_MS - arrivedAt)
}
