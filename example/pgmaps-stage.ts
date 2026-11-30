// Stage limits for the PGMaps scene's build and captures. Every wait on the GPU (a shader compile, a read-back, the
// queue finishing) and every class bake gets a limit of its own, so a stage that never answers fails the build or the
// capture with its name ("the capture stopped at frame 2 of 3: reading back the passes") instead of hanging: a capture
// that hung kept every later capture queued behind it, and the parent only learnt that the engine took too long.
// No DOM, no three.js: the tests run these in Node.

/** A stage that did not finish in its limit. */
export class StageTimeout extends Error {
  readonly stage: string
  readonly limitMs: number
  constructor(stage: string, limitMs: number, what = 'the capture') {
    super(`${what[0].toUpperCase()}${what.slice(1)} stopped at ${stage}: no answer in ${Math.round(limitMs / 1000)} s.`)
    this.name = 'StageTimeout'
    this.stage = stage
    this.limitMs = limitMs
  }
}

/**
 * Longest a single wait on the GPU may take in a capture (a compile, a read-back, the queue finishing) when the caller
 * does not say how long it waits, ms.
 */
export const GPU_STAGE_MS = 120_000
/** Longest one grown class may take to grow and bake, ms. */
export const BAKE_STAGE_MS = 120_000
/** Longest the ground (terrain, water, cover) may take to build, ms. */
export const GROUND_STAGE_MS = 180_000

/**
 * `work`, or a {@link StageTimeout} naming `stage` once `ms` have passed without it settling. `stage` may be a function,
 * read when the limit runs out (a build's stage moves on while it is waited for). The work itself is not stopped.
 */
export function within<T>(
  work: Promise<T>,
  ms: number,
  stage: string | (() => string),
  what?: string,
  // (wrapped: a browser's setTimeout called as another object's method throws "Illegal invocation")
  timers: { set: typeof setTimeout; clear: typeof clearTimeout } = {
    set: ((fn: () => void, ms: number) => setTimeout(fn, ms)) as typeof setTimeout,
    clear: ((t: ReturnType<typeof setTimeout>) => clearTimeout(t)) as typeof clearTimeout
  }
): Promise<T> {
  if (!(ms > 0) || !Number.isFinite(ms)) return work
  return new Promise<T>((resolve, reject) => {
    const timer = timers.set(
      () => reject(new StageTimeout(typeof stage === 'function' ? stage() : stage, ms, what)),
      ms
    )
    work.then(
      (value) => {
        timers.clear(timer)
        resolve(value)
      },
      (error) => {
        timers.clear(timer)
        reject(error)
      }
    )
  })
}

/** What a build or capture is doing now, for the message of a limit that runs out. */
export class StageTracker {
  current = 'starting'
  set(stage: string): void {
    this.current = stage
  }
}
