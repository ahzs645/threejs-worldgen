/**
 * Shared loading progress overlay, multi-task progress coordinator, event-loop yield helpers,
 * and non-blocking warmup steppers for both vanilla and React Three Fiber demo pages.
 *
 * Strictly DOM-guarded so pure Node/SSR test suites importing shared example modules never throw.
 */

import { installDemoFpsCounter } from './fps-counter.ts'

/** Minimal progress handle returned by {@link DemoLoader.task}. */
export interface LoaderTask {
  readonly id: string
  /** Update task progress in `0..1` and optional status detail text. */
  update(fraction01: number, detail?: string): void
  /** Mark task finished (`fraction = 1`) and optionally override status detail text. */
  done(detail?: string): void
}

/** Options accepted by {@link DemoLoader} and {@link getDemoLoader}. */
export interface DemoLoaderOptions {
  /** Heading shown at the top of the progress card (defaults to `document.title` or `'Loading demo'`). */
  title?: string
}

interface InternalTask {
  readonly id: string
  weight: number
  progress: number
  detail: string
  done: boolean
  updatedAt: number
}

const STYLE_ID = 'demo-loader-style'
const OVERLAY_ID = 'demo-loader'

const LOADER_CSS = `
body[data-demo-loading="true"] #hud {
  visibility: hidden;
}
#${OVERLAY_ID} {
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  pointer-events: none;
  background: radial-gradient(circle at 50% 45%, rgba(13, 17, 23, 0.44), rgba(6, 9, 13, 0.72));
  font: 13px/1.45 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #e6edf3;
}
#${OVERLAY_ID} .dl-card {
  width: min(440px, 100%);
  padding: 18px 20px 16px;
  border-radius: 12px;
  background: rgba(13, 17, 23, 0.88);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  border: 1px solid rgba(139, 148, 158, 0.28);
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.48);
  pointer-events: auto;
}
#${OVERLAY_ID} .dl-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 10px;
}
#${OVERLAY_ID} .dl-title {
  font-size: 14px;
  font-weight: 600;
  color: #f0f6fc;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
#${OVERLAY_ID} .dl-meta {
  flex-shrink: 0;
  font: 12px/1 ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  color: #8b949e;
  font-variant-numeric: tabular-nums;
}
#${OVERLAY_ID} .dl-track {
  position: relative;
  height: 7px;
  border-radius: 999px;
  background: rgba(110, 118, 129, 0.26);
  overflow: hidden;
}
#${OVERLAY_ID} .dl-fill {
  position: relative;
  height: 100%;
  width: 0%;
  border-radius: inherit;
  background: linear-gradient(90deg, #2f81f7 0%, #58a6ff 60%, #79c0ff 100%);
  transition: width 120ms cubic-bezier(0.22, 1, 0.36, 1);
}
#${OVERLAY_ID} .dl-fill::after {
  content: "";
  position: absolute;
  inset: 0;
  background: linear-gradient(90deg, transparent 0%, rgba(255, 255, 255, 0.32) 50%, transparent 100%);
  background-size: 200% 100%;
  animation: dl-sheen 1.4s linear infinite;
}
#${OVERLAY_ID}.dl-error .dl-fill {
  background: linear-gradient(90deg, #da3633, #f85149);
}
#${OVERLAY_ID}.dl-error .dl-fill::after {
  animation: none;
}
#${OVERLAY_ID} .dl-detail {
  margin-top: 10px;
  font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  color: #9da7b3;
  min-height: 17px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
#${OVERLAY_ID}.dl-error .dl-detail {
  color: #ff7b72;
  white-space: normal;
  word-break: break-word;
}
@keyframes dl-sheen {
  from { background-position: 200% 0; }
  to { background-position: -200% 0; }
}
`

const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0)

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()
}

/** Yield control back to the browser event loop so input, timers, and watchdog heartbeats stay responsive. */
export function yieldToMain(): Promise<void> {
  if (typeof setTimeout !== 'function') return Promise.resolve()
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/**
 * Runs `task` once the page has drawn a frame and the main thread is idle: for work that must not delay the first
 * frame, such as baking tree impostors (common 105).
 */
export function afterFirstFrame(task: () => unknown): void {
  const idle = () =>
    typeof requestIdleCallback === 'function'
      ? requestIdleCallback(() => task(), { timeout: 2000 })
      : setTimeout(task, 0)
  if (typeof requestAnimationFrame !== 'function') return void setTimeout(task, 0)
  requestAnimationFrame(() => requestAnimationFrame(idle))
}

/** Yield until the browser paints (or `32 ms` in background tabs), guaranteeing DOM progress bars redraw. */
export function yieldToPaint(): Promise<void> {
  if (typeof requestAnimationFrame !== 'function') return yieldToMain()
  return new Promise((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(fallback)
      void yieldToMain().then(resolve)
    }
    const fallback = setTimeout(finish, 32)
    requestAnimationFrame(() => finish())
  })
}

/** Coordinates weighted progress across sequential or concurrent initialization tasks and renders `#demo-loader`. */
export class DemoLoader {
  private titleText: string
  private readonly tasks = new Map<string, InternalTask>()
  private directProgress = 0
  private maxProgress = 0
  private detailText = 'Preparing demo…'
  private isVisible = false
  private hasFailed = false
  private lastError: string | null = null
  private startMs = nowMs()
  private lastYieldMs = nowMs()

  private rootEl: HTMLDivElement | null = null
  private titleEl: HTMLDivElement | null = null
  private metaEl: HTMLDivElement | null = null
  private fillEl: HTMLDivElement | null = null
  private detailEl: HTMLDivElement | null = null
  private timerId: ReturnType<typeof setInterval> | null = null
  private onWinError: ((ev: ErrorEvent) => void) | null = null
  private onUnhandledRejection: ((ev: PromiseRejectionEvent) => void) | null = null

  constructor(options: DemoLoaderOptions = {}) {
    const docTitle = typeof document !== 'undefined' ? document.title.trim() : ''
    this.titleText = options.title?.trim() || docTitle || 'Loading demo'
  }

  /** Current title displayed in the loader header. */
  get title(): string {
    return this.titleText
  }

  /** Monotonically clamped progress in `0..1`. */
  get progress(): number {
    return this.maxProgress
  }

  /** Latest status detail string. */
  get detail(): string {
    return this.detailText
  }

  /** Whether the loader is currently active / visible. */
  get visible(): boolean {
    return this.isVisible
  }

  /** Whether {@link fail} was called for the current load cycle. */
  get failed(): boolean {
    return this.hasFailed
  }

  /** Recorded error message after {@link fail}, if any. */
  get errorMessage(): string | null {
    return this.lastError
  }

  /** Show (or reset and re-show) the progress overlay, clearing prior task state. */
  show(detail = 'Initializing…', title?: string): this {
    if (title?.trim()) this.titleText = title.trim()
    this.tasks.clear()
    this.directProgress = 0
    this.maxProgress = 0
    this.hasFailed = false
    this.lastError = null
    this.detailText = detail
    this.isVisible = true
    this.startMs = nowMs()
    this.lastYieldMs = this.startMs
    this.ensureDom()
    this.attachListeners()
    this.renderDom()
    return this
  }

  /**
   * Register (or retrieve) a weighted sub-task contributing to the overall progress bar.
   * Multiple concurrent tasks (e.g. `<DemoWorld>` + `<WFCBuilding>`) merge smoothly.
   */
  task(id: string, weight: number, initialDetail = 'Working…'): LoaderTask {
    if (!this.isVisible) this.show(initialDetail)
    const safeWeight = Number.isFinite(weight) && weight > 0 ? weight : 1
    let entry = this.tasks.get(id)
    if (!entry) {
      entry = {
        id,
        weight: safeWeight,
        progress: 0,
        detail: initialDetail,
        done: false,
        updatedAt: nowMs()
      }
      this.tasks.set(id, entry)
      if (!this.detailText || this.tasks.size === 1) {
        this.detailText = initialDetail
      }
      this.recomputeProgress()
      this.renderDom()
    } else {
      entry.weight = safeWeight
    }

    const handle: LoaderTask = {
      id,
      update: (fraction01: number, detail?: string) => {
        const current = this.tasks.get(id)
        if (!current || this.hasFailed) return
        current.progress = Math.max(current.progress, clamp01(fraction01))
        current.updatedAt = nowMs()
        if (detail !== undefined && detail.trim()) {
          current.detail = detail
          this.detailText = detail
        }
        if (current.progress >= 1) current.done = true
        this.recomputeProgress()
        this.renderDom()
      },
      done: (detail?: string) => {
        const current = this.tasks.get(id)
        if (!current || this.hasFailed) return
        current.progress = 1
        current.done = true
        current.updatedAt = nowMs()
        if (detail !== undefined && detail.trim()) {
          current.detail = detail
          this.detailText = detail
        } else {
          // Prefer showing an active remaining task's detail rather than stale finished text.
          const active = this.findMostRecentPendingTask()
          if (active?.detail) this.detailText = active.detail
        }
        this.recomputeProgress()
        this.renderDom()
      }
    }
    return handle
  }

  /** Update overall progress directly (`0..1`) and optional status detail line. */
  set(fraction01: number, detail?: string): this {
    if (!this.isVisible) this.show(detail ?? 'Loading…')
    if (this.hasFailed) return this
    this.directProgress = Math.max(this.directProgress, clamp01(fraction01))
    if (detail !== undefined && detail.trim()) {
      this.detailText = detail
    }
    this.recomputeProgress()
    this.renderDom()
    return this
  }

  /** Update progress and yield to the event loop when `>= 32 ms` have elapsed since the previous yield. */
  async setAsync(fraction01: number, detail?: string): Promise<void> {
    this.set(fraction01, detail)
    const now = nowMs()
    if (now - this.lastYieldMs >= 32) {
      this.lastYieldMs = now
      await yieldToMain()
    }
  }

  /** Returns `true` while at least one registered task has not completed. */
  hasPendingTasks(): boolean {
    for (const t of this.tasks.values()) {
      if (!t.done) return true
    }
    return false
  }

  /** Display an error message in the loader instead of hanging indefinitely. */
  fail(err: unknown): this {
    if (!this.isVisible) this.show('Loading failed')
    this.hasFailed = true
    const message = err instanceof Error ? err.message : typeof err === 'string' ? err : String(err)
    this.lastError = message || 'Unknown error during initialization'
    this.detailText = `Error: ${this.lastError}`
    this.detachListeners()
    this.stopTimer()
    this.renderDom()
    return this
  }

  /** Remove the loading overlay and detach error/timer listeners once the scene is ready. */
  done(): void {
    if (!this.isVisible && !this.rootEl) return
    this.isVisible = false
    this.detachListeners()
    this.stopTimer()
    this.tasks.clear()
    this.directProgress = 1
    this.maxProgress = 1
    this.removeDom()
  }

  private findMostRecentPendingTask(): InternalTask | null {
    let best: InternalTask | null = null
    for (const t of this.tasks.values()) {
      if (t.done) continue
      if (!best || t.updatedAt >= best.updatedAt) best = t
    }
    return best
  }

  private recomputeProgress(): void {
    let weighted = 0
    if (this.tasks.size === 0) {
      weighted = this.directProgress
    } else {
      let sumW = 0
      let sumP = 0
      for (const t of this.tasks.values()) {
        sumW += t.weight
        sumP += t.weight * clamp01(t.progress)
      }
      weighted = Math.max(sumW > 0 ? sumP / sumW : 0, this.directProgress)
    }
    this.maxProgress = Math.max(this.maxProgress, Math.min(1, weighted))
  }

  private ensureDom(): void {
    if (typeof document === 'undefined') return
    if (!document.getElementById(STYLE_ID) && document.head) {
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = LOADER_CSS
      document.head.appendChild(style)
    }
    if (!this.rootEl || !this.rootEl.isConnected) {
      const existing = document.getElementById(OVERLAY_ID) as HTMLDivElement | null
      if (existing) {
        this.rootEl = existing
        this.titleEl = existing.querySelector('.dl-title')
        this.metaEl = existing.querySelector('.dl-meta')
        this.fillEl = existing.querySelector('.dl-fill')
        this.detailEl = existing.querySelector('.dl-detail')
      } else {
        const root = document.createElement('div')
        root.id = OVERLAY_ID
        root.setAttribute('role', 'status')
        root.setAttribute('aria-live', 'polite')

        const card = document.createElement('div')
        card.className = 'dl-card'

        const header = document.createElement('div')
        header.className = 'dl-header'

        const title = document.createElement('div')
        title.className = 'dl-title'

        const meta = document.createElement('div')
        meta.className = 'dl-meta'

        header.append(title, meta)

        const track = document.createElement('div')
        track.className = 'dl-track'
        const fill = document.createElement('div')
        fill.className = 'dl-fill'
        track.appendChild(fill)

        const detail = document.createElement('div')
        detail.className = 'dl-detail'

        card.append(header, track, detail)
        root.appendChild(card)

        const host = document.body ?? document.documentElement
        host?.appendChild(root)

        this.rootEl = root
        this.titleEl = title
        this.metaEl = meta
        this.fillEl = fill
        this.detailEl = detail
      }
    }
    if (document.body) {
      document.body.dataset.demoLoading = 'true'
    }
    this.startTimer()
  }

  private renderDom(): void {
    if (typeof document === 'undefined' || !this.rootEl) return
    const pct = Math.round(this.maxProgress * 100)
    const elapsedSec = Math.max(0, (nowMs() - this.startMs) / 1000).toFixed(1)
    this.rootEl.classList.toggle('dl-error', this.hasFailed)
    if (this.titleEl) this.titleEl.textContent = this.titleText
    if (this.metaEl) this.metaEl.textContent = `${pct}% · ${elapsedSec}s`
    if (this.fillEl) this.fillEl.style.width = `${pct}%`
    if (this.detailEl) this.detailEl.textContent = this.detailText
  }

  private removeDom(): void {
    if (typeof document !== 'undefined' && document.body) {
      delete document.body.dataset.demoLoading
    }
    this.rootEl?.remove()
    this.rootEl = null
    this.titleEl = null
    this.metaEl = null
    this.fillEl = null
    this.detailEl = null
  }

  private startTimer(): void {
    if (typeof setInterval !== 'function' || this.timerId !== null) return
    this.timerId = setInterval(() => {
      if (this.isVisible && !this.hasFailed) this.renderDom()
    }, 100)
  }

  private stopTimer(): void {
    if (this.timerId !== null && typeof clearInterval === 'function') {
      clearInterval(this.timerId)
      this.timerId = null
    }
  }

  private attachListeners(): void {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
    if (!this.onWinError) {
      this.onWinError = (ev: ErrorEvent) => {
        if (this.isVisible && !this.hasFailed) this.fail(ev.error ?? ev.message)
      }
      window.addEventListener('error', this.onWinError)
    }
    if (!this.onUnhandledRejection) {
      this.onUnhandledRejection = (ev: PromiseRejectionEvent) => {
        if (this.isVisible && !this.hasFailed) this.fail(ev.reason)
      }
      window.addEventListener('unhandledrejection', this.onUnhandledRejection)
    }
  }

  private detachListeners(): void {
    if (typeof window === 'undefined' || typeof window.removeEventListener !== 'function') return
    if (this.onWinError) {
      window.removeEventListener('error', this.onWinError)
      this.onWinError = null
    }
    if (this.onUnhandledRejection) {
      window.removeEventListener('unhandledrejection', this.onUnhandledRejection)
      this.onUnhandledRejection = null
    }
  }
}

let sharedLoader: DemoLoader | null = null

/** Return the page-wide singleton {@link DemoLoader}, initializing it cleanly if not yet shown. */
export function getDemoLoader(options?: DemoLoaderOptions): DemoLoader {
  installDemoFpsCounter()
  if (!sharedLoader) {
    sharedLoader = new DemoLoader(options)
  } else if (options?.title?.trim() && !sharedLoader.visible) {
    sharedLoader = new DemoLoader(options)
  }
  return sharedLoader
}

/**
 * Time-sliced terrain warmup: steps `terrain.update(12)` across event-loop yields until nothing remains
 * queued or `totalBudgetMs` cumulative build time has elapsed.
 */
export async function warmTerrainAsync(
  terrain: { update(budget?: number): void; stats: { queued: number; building?: number } } | null | undefined,
  totalBudgetMs = 250,
  onProgress?: (fraction: number, detail: string) => void
): Promise<void> {
  if (!terrain) return
  const budget = Math.max(1, totalBudgetMs)
  const hasWorkers = typeof terrain.stats.building === 'number'
  const startWall = nowMs()
  let spent = 0
  let step = 0
  let settlePasses = 0
  const maxSteps = hasWorkers ? Math.max(16, Math.ceil(budget / 8) + 24) : Math.max(8, Math.ceil(budget / 8) + 4)
  while (step < maxSteps) {
    const t0 = nowMs()
    terrain.update(Math.min(12, Math.max(4, budget - spent)))
    const dt = nowMs() - t0
    spent += Math.max(1, dt)
    step++
    const building = terrain.stats.building ?? 0
    const queued = terrain.stats.queued
    const wallElapsed = nowMs() - startWall
    onProgress?.(Math.min(1, Math.max(spent, hasWorkers ? wallElapsed : 0) / budget), 'Streaming terrain meshes…')
    if (queued === 0 && building === 0) {
      if (!hasWorkers && dt < 10) break
      if (hasWorkers) {
        settlePasses++
        if (settlePasses >= 2 && step >= 2) break
      }
    } else {
      settlePasses = 0
    }
    if (hasWorkers) {
      if (wallElapsed >= Math.max(budget, 1200)) break
      await yieldToPaint()
    } else {
      if (spent >= budget) break
      await yieldToMain()
    }
  }
}

/**
 * Time-sliced river warmup: steps `rivers.update(0, 12)` across event-loop yields until pending river
 * tiles drain or `totalBudgetMs` cumulative build time has elapsed.
 */
export async function warmRiversAsync(
  rivers: { update(dt?: number, budget?: number): void; stats: { pending: number } } | null | undefined,
  totalBudgetMs = 400,
  onProgress?: (fraction: number, detail: string) => void
): Promise<void> {
  if (!rivers) return
  const budget = Math.max(1, totalBudgetMs)
  let spent = 0
  let initialPending = -1
  let step = 0
  const maxSteps = Math.max(8, Math.ceil(budget / 8) + 8)
  while (spent < budget && step < maxSteps) {
    const t0 = nowMs()
    rivers.update(0, Math.min(12, Math.max(4, budget - spent)))
    const dt = nowMs() - t0
    spent += Math.max(1, dt)
    step++
    const pending = rivers.stats.pending
    if (initialPending < 0) initialPending = pending
    const frac =
      pending === 0 ? 1 : initialPending > 0 ? Math.max(spent / budget, 1 - pending / initialPending) : spent / budget
    onProgress?.(Math.min(1, frac), pending > 0 ? `Streaming river channels (${pending} tiles left)…` : 'Rivers ready…')
    if (pending === 0) break
    await yieldToMain()
  }
}

/**
 * Time-sliced grass warmup: steps `grass.update(12)` across event-loop yields until build slices stop
 * exhausting the 12 ms frame slice or `totalBudgetMs` cumulative build time has elapsed.
 */
export async function warmGrassAsync(
  grass: { update(budget?: number): void } | null | undefined,
  totalBudgetMs = 200,
  onProgress?: (fraction: number, detail: string) => void
): Promise<void> {
  if (!grass) return
  const budget = Math.max(1, totalBudgetMs)
  let spent = 0
  let step = 0
  const maxSteps = Math.max(4, Math.ceil(budget / 8) + 4)
  while (spent < budget && step < maxSteps) {
    const t0 = nowMs()
    grass.update(Math.min(12, Math.max(4, budget - spent)))
    const dt = nowMs() - t0
    spent += Math.max(1, dt)
    step++
    onProgress?.(Math.min(1, spent / budget), 'Populating ambient grass…')
    if (dt < 10) break
    await yieldToMain()
  }
}

/** Handle returned by {@link createShaderWarmupDismiss}. */
export interface ShaderWarmupDismiss {
  beforeRender(): void
  afterRender(): void
  reset(): void
}

/**
 * Dismisses `loader` only after rendering at least `minFrames` initial frames and waiting for
 * WebGPU's `device.queue.onSubmittedWorkDone()` (or a 15 s failsafe timeout) so Frame 1-2 shader
 * pipeline compilation completes behind the loading overlay rather than stalling the first live frame.
 */
export function createShaderWarmupDismiss(loader: DemoLoader, renderer?: unknown, minFrames = 4): ShaderWarmupDismiss {
  let frames = 0
  let gpuWaitStarted = false
  let gpuSettled = false
  return {
    reset() {
      frames = 0
      gpuWaitStarted = false
      gpuSettled = false
    },
    beforeRender() {
      if (!loader.visible || loader.failed || loader.hasPendingTasks()) {
        frames = 0
        return
      }
      if (frames === 0) loader.set(0.98, 'Compiling WebGPU shaders…')
    },
    afterRender() {
      if (!loader.visible || loader.failed || loader.hasPendingTasks()) return
      frames++
      if (frames === 2 && !gpuWaitStarted) {
        gpuWaitStarted = true
        const queue = (
          renderer as { backend?: { device?: { queue?: { onSubmittedWorkDone?: () => Promise<void> } } } } | undefined
        )?.backend?.device?.queue
        if (typeof queue?.onSubmittedWorkDone === 'function') {
          let timer: ReturnType<typeof setTimeout> | undefined
          const timeoutPromise = new Promise<void>((r) => {
            timer = setTimeout(r, 15_000)
          })
          void Promise.race([queue.onSubmittedWorkDone().catch(() => {}), timeoutPromise]).finally(() => {
            if (timer !== undefined) clearTimeout(timer)
            gpuSettled = true
          })
        } else {
          gpuSettled = true
        }
      }
      if (frames >= minFrames && gpuSettled && !loader.hasPendingTasks()) {
        loader.done()
      }
    }
  }
}
