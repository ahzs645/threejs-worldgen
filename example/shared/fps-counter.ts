/**
 * Shared top-left FPS counter badge (`#demo-fps`) automatically mounted across all interactive demos.
 * Strictly DOM-guarded so Node/SSR tests importing shared example modules never throw.
 */

export interface DemoFpsStats {
  fps: number
  frameMs: number
  samples: number
}

export interface DemoFpsHandle {
  getStats(): DemoFpsStats
  dispose(): void
}

const STYLE_ID = 'demo-fps-style'
const BADGE_ID = 'demo-fps'
const OFFSET_TOP_PX = 44

const FPS_CSS = `
body[data-demo-loading="true"] #${BADGE_ID} {
  visibility: hidden;
}
#${BADGE_ID} {
  position: fixed;
  left: 10px;
  top: 10px;
  z-index: 9998;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border-radius: 6px;
  background: rgba(13, 17, 23, 0.84);
  border: 1px solid rgba(255, 255, 255, 0.16);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  font: 600 12px/1.2 ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  color: #f0f6fc;
  pointer-events: none;
  user-select: none;
  white-space: nowrap;
}
#${BADGE_ID} .dfps-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: #8b949e;
  flex-shrink: 0;
}
#${BADGE_ID}[data-tier="good"] .dfps-dot { background: #3fb950; }
#${BADGE_ID}[data-tier="ok"] .dfps-dot { background: #d29922; }
#${BADGE_ID}[data-tier="low"] .dfps-dot { background: #f85149; }
[data-demo-fps-offset="true"] {
  top: ${OFFSET_TOP_PX}px !important;
}
`

let singleton: DemoFpsHandle | null = null

function parsePx(value: string): number {
  const n = Number.parseFloat(value)
  return Number.isFinite(n) ? n : Infinity
}

function offsetTopLeftChrome(): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return
  if (typeof window.getComputedStyle !== 'function') return
  for (const id of ['hud', 'panel']) {
    const el = document.getElementById(id)
    if (!el || el.dataset.demoFpsOffset === 'true') continue
    const cs = window.getComputedStyle(el)
    if (cs.position !== 'fixed') continue
    const left = parsePx(cs.left)
    const top = parsePx(cs.top)
    if (left <= 48 && top <= 36) {
      el.dataset.demoFpsOffset = 'true'
    }
  }
}

/**
 * Installs a singleton rolling FPS badge in the top-left corner (`#demo-fps`).
 * Skipped automatically in `?embed` mode or non-DOM environments.
 */
export function installDemoFpsCounter(): DemoFpsHandle | null {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null
  if (singleton) return singleton
  try {
    const params = new URLSearchParams(window.location?.search ?? '')
    if (params.has('embed')) return null
  } catch {
    // Ignore restricted location access in unusual environments.
  }

  if (!document.getElementById(STYLE_ID)) {
    const style = document.createElement('style')
    style.id = STYLE_ID
    style.textContent = FPS_CSS
    ;(document.head ?? document.documentElement)?.appendChild(style)
  }

  let badge = document.getElementById(BADGE_ID) as HTMLDivElement | null
  let textEl: HTMLSpanElement | null = null
  if (!badge) {
    badge = document.createElement('div')
    badge.id = BADGE_ID
    badge.setAttribute('aria-label', 'Frames per second')
    const dot = document.createElement('span')
    dot.className = 'dfps-dot'
    textEl = document.createElement('span')
    textEl.className = 'dfps-text'
    textEl.textContent = '-- fps'
    badge.append(dot, textEl)
    ;(document.body ?? document.documentElement)?.appendChild(badge)
  } else {
    textEl = badge.querySelector('.dfps-text') as HTMLSpanElement | null
  }

  offsetTopLeftChrome()
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', offsetTopLeftChrome, { once: true })
  }

  const samples: number[] = []
  let lastFrame = 0
  let lastPaint = 0
  let lastText = ''
  let lastTier = ''
  let rafId = 0
  let disposed = false
  const stats: DemoFpsStats = { fps: 0, frameMs: 0, samples: 0 }

  ;(window as unknown as { __DEMO_FPS__?: DemoFpsStats }).__DEMO_FPS__ = stats

  const tick = (now: number) => {
    if (disposed) return
    if (document.body?.dataset.demoLoading === 'true') {
      samples.length = 0
      lastFrame = 0
    } else {
      if (lastFrame > 0) {
        const dt = now - lastFrame
        // Ignore background-tab suspensions (> 1s) so resuming doesn't corrupt the rolling average.
        if (dt > 0 && dt < 1000) {
          samples.push(dt)
          if (samples.length > 24) samples.shift()
        }
      }
      lastFrame = now
    }

    if (samples.length >= 2 && now - lastPaint >= 200) {
      lastPaint = now
      let sum = 0
      for (let i = 0; i < samples.length; i++) sum += samples[i]
      const avgMs = sum / samples.length
      const fps = avgMs > 0 ? 1000 / avgMs : 0
      stats.fps = Math.round(fps * 10) / 10
      stats.frameMs = Math.round(avgMs * 10) / 10
      stats.samples = samples.length

      const tier = fps >= 50 ? 'good' : fps >= 30 ? 'ok' : 'low'
      const text = `${Math.round(fps)} fps · ${avgMs.toFixed(1)} ms`
      if (badge && tier !== lastTier) {
        badge.dataset.tier = tier
        lastTier = tier
      }
      if (textEl && text !== lastText) {
        textEl.textContent = text
        lastText = text
      }
      offsetTopLeftChrome()
    }

    if (typeof window.requestAnimationFrame === 'function') {
      rafId = window.requestAnimationFrame(tick)
    }
  }

  if (typeof window.requestAnimationFrame === 'function') {
    rafId = window.requestAnimationFrame(tick)
  }

  const handle: DemoFpsHandle = {
    getStats: () => ({ ...stats }),
    dispose() {
      if (disposed) return
      disposed = true
      if (rafId && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId)
      }
      badge?.remove()
      if (singleton === handle) singleton = null
    }
  }

  singleton = handle
  return handle
}
