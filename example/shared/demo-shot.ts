import * as THREE from 'three/webgpu'
import { installUploadLog } from './upload-log.ts'

/** Minimal OrbitControls / SurfaceControls shape supported by {@link installDemoShot}. */
export type DemoShotControlsLike = object

interface OrbitTargetControls {
  target?: THREE.Vector3
  update?: () => void
  /** SurfaceControls: planet-centred focus, which is render-space zero (the floating origin). */
  origin?: readonly number[]
  /** SurfaceControls: puts the camera at `position` looking at `focus`, both planet-centred. */
  lookFrom?: (position: [number, number, number], focus: [number, number, number]) => void
}

/** True for SurfaceControls-like controls: render space is relative to their planet-centred `origin`. */
function isSurface(
  ctrl: OrbitTargetControls | null | undefined
): ctrl is Required<Pick<OrbitTargetControls, 'origin' | 'lookFrom'>> & OrbitTargetControls {
  return typeof ctrl?.lookFrom === 'function' && Array.isArray(ctrl.origin)
}

/** Configuration passed to {@link installDemoShot}. */
export interface DemoShotTarget {
  camera: THREE.Camera
  scene: THREE.Scene
  renderer?: THREE.WebGPURenderer
  controls?: DemoShotControlsLike | null
  follow?: (target?: THREE.Vector3, dt?: number) => void
  setSun?: (elevationDeg: number, azimuthDeg: number) => void
  setNight?: (night: number) => void
  setWeather?: (states: Record<string, number>) => void
  extras?: Record<string, unknown>
}

const CLEAN_STYLE_ID = 'demo-shot-clean'
const CLEAN_CSS =
  '#hud, #demo-fps, #demo-loader, #help, #map, #toolbar, #controls-bar, #panel, #ui, #controls, .lil-gui, #leva__root { display: none !important; }\n' +
  'canvas[style*="position: fixed"][style*="left: 12px"] { display: none !important; }\n'

/** Shows or hides demo UI overlays (`#hud`, `#help`, `#map`, `.lil-gui`, `#leva__root`, etc.). */
export function setDemoChrome(visible: boolean): void {
  if (typeof document === 'undefined') return
  const existing = document.getElementById(CLEAN_STYLE_ID)
  if (visible) {
    existing?.remove()
    return
  }
  if (!existing) {
    const style = document.createElement('style')
    style.id = CLEAN_STYLE_ID
    style.textContent = CLEAN_CSS
    document.head.appendChild(style)
  }
}

/** Hides UI chrome immediately when `?clean` or `?nohud` is present in `search`. */
export function applyCleanChromeFromSearch(search = typeof location !== 'undefined' ? location.search : ''): boolean {
  if (!search) return false
  const params = new URLSearchParams(search)
  const clean = params.has('clean') || params.has('nohud')
  if (clean) setDemoChrome(false)
  return clean
}

/**
 * Debug hook, opt-in with `?forestdebug`: appends a scatter instance to `window.__SCATTERS__` so headless captures can
 * read its stats and force LOD tiers (forest baseline, `.scratch/common/research/forest-baseline.md`). No-op otherwise.
 */
export function exposeScatterForDebug(scatter: unknown): void {
  if (typeof window === 'undefined' || !new URLSearchParams(location.search).has('forestdebug')) return
  const w = window as unknown as { __SCATTERS__?: unknown[] }
  ;(w.__SCATTERS__ ??= []).push(scatter)
}

/** Comma-separated finite numbers of `name` in `params` if there are exactly `n` of them, else null. */
function numbers(params: URLSearchParams, name: string, n: number): number[] | null {
  const v = params.get(name)?.split(',').map(Number)
  return v?.length === n && v.every(Number.isFinite) ? v : null
}

/** `?sun=elevation,azimuth` (degrees) of a query string, or null. */
export function urlSun(search: string): [number, number] | null {
  return numbers(new URLSearchParams(search), 'sun', 2) as [number, number] | null
}

/**
 * Installs `window.__DEMO_SHOT__` for deterministic screenshot framing and clean-chrome toggling
 * across both vanilla and React Three Fiber demo pages. A later install keeps the fields it leaves unset from the
 * earlier one, so an R3F page's camera bridge and `createDemoWorld` (which brings `setSun`) add up instead of
 * replacing each other. Every install applies the URL's view, `?cam=x,y,z,tx,ty,tz` (render-space metres, as
 * `getCamera` reports them; on SurfaceControls pages that is relative to the focus at that moment) and
 * `?sun=elevation,azimuth` (degrees), so a reference view opens from its URL (forest gate, common 110).
 */
export function installDemoShot(targetOrGetter: DemoShotTarget | (() => DemoShotTarget | null)): void {
  if (typeof window === 'undefined') return
  const previous = (window as { __DEMO_SHOT__?: { target?: () => DemoShotTarget | null } }).__DEMO_SHOT__?.target
  const resolve = (): DemoShotTarget | null => {
    const own = typeof targetOrGetter === 'function' ? targetOrGetter() : targetOrGetter
    const before = previous?.()
    if (!own || !before) return own ?? before ?? null
    return { ...before, ...Object.fromEntries(Object.entries(own).filter(([, v]) => v != null)) } as DemoShotTarget
  }

  const api = {
    target: resolve,
    /** Applies `cam` and `sun` from a query string (see {@link installDemoShot}). */
    applyView(search: string) {
      const params = new URLSearchParams(search)
      const cam = numbers(params, 'cam', 6)
      if (cam) api.setCamera([cam[0], cam[1], cam[2]], [cam[3], cam[4], cam[5]])
      const sun = urlSun(search)
      if (sun) api.setSun(sun[0], sun[1])
    },
    get camera() {
      return resolve()?.camera ?? null
    },
    get controls() {
      return resolve()?.controls ?? null
    },
    get scene() {
      return resolve()?.scene ?? null
    },
    get renderer() {
      return resolve()?.renderer ?? null
    },
    setCamera(pos: readonly [number, number, number], target?: readonly [number, number, number]) {
      const state = resolve()
      if (!state) return
      const { camera, controls, follow } = state
      const ctrl = controls as OrbitTargetControls | null | undefined
      camera.position.set(pos[0], pos[1], pos[2])
      if (target) {
        if (ctrl?.target instanceof THREE.Vector3) {
          ctrl.target.set(target[0], target[1], target[2])
          ctrl.update?.()
          camera.position.set(pos[0], pos[1], pos[2])
          camera.lookAt(ctrl.target)
        } else if (isSurface(ctrl)) {
          // Render space is relative to the focus at call time; lookFrom wants planet-centred points.
          const [ox, oy, oz] = ctrl.origin
          ctrl.lookFrom([pos[0] + ox, pos[1] + oy, pos[2] + oz], [target[0] + ox, target[1] + oy, target[2] + oz])
          ctrl.update?.()
        } else {
          camera.lookAt(target[0], target[1], target[2])
        }
      } else {
        ctrl?.update?.()
      }
      camera.updateMatrixWorld()
      const followVec =
        ctrl?.target instanceof THREE.Vector3
          ? ctrl.target
          : target
            ? new THREE.Vector3(target[0], target[1], target[2])
            : undefined
      follow?.(followVec, 0)
    },
    getCamera() {
      const state = resolve()
      if (!state) return null
      const p = state.camera.position
      const ctrl = state.controls as OrbitTargetControls | null | undefined
      const t = ctrl?.target instanceof THREE.Vector3 ? ctrl.target : null
      return {
        position: [p.x, p.y, p.z] as [number, number, number],
        // SurfaceControls orbit their focus, which is render-space zero.
        target: t
          ? ([t.x, t.y, t.z] as [number, number, number])
          : isSurface(ctrl)
            ? ([0, 0, 0] as [number, number, number])
            : null
      }
    },
    setChrome: setDemoChrome,
    setSun(elevationDeg: number, azimuthDeg: number) {
      resolve()?.setSun?.(elevationDeg, azimuthDeg)
    },
    setNight(night: number) {
      resolve()?.setNight?.(night)
    },
    setWeather(states: Record<string, number>) {
      resolve()?.setWeather?.(states)
    },
    get extras() {
      return resolve()?.extras ?? {}
    }
  }

  Object.assign(window, { __DEMO_SHOT__: api })
  api.applyView(location.search)
  installUploadLog(() => (window as { __DEMO_SHOT__?: typeof api }).__DEMO_SHOT__?.renderer)
}
