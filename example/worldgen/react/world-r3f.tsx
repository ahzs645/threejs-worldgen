import * as THREE from 'three/webgpu'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useFrame, useThree } from '@react-three/fiber'
import { Leva, LevaInputs, useControls } from 'leva'
import { changed } from '../../shared/leva-options'
import { getDemoLoader } from '../../shared/loading'
import { mount, useSpec } from '../../shared/r3f-shared'
import { panels } from '../shared/world.panel'
import {
  VIEW_PRESETS,
  WEATHER_PRESETS,
  WorldShowcase,
  parseSeed,
  parseViewPreset,
  parseWeatherPreset,
  type PanelTarget,
  type ViewPreset,
  type WeatherPreset
} from '../shared/world-scene'

// The combined world showcase in React Three Fiber: the scene of world.ts (a globe surface with coastal, forest and
// river views, sky, weather, clouds, ocean, rivers, forests, grass and fauna, and an orbital view of the planet on the
// same seed), built by the same WorldShowcase (../shared/world-scene.ts) on the canvas's renderer and drawn in place
// of R3F's own render. The panel is leva, from the same manifest (world.panel.ts): the showcase folder plus one
// folder per package class, applied to the live instances.
const params = new URLSearchParams(location.search)
const embed = params.has('embed')
const initialView = parseViewPreset(params.get('view') ?? params.get('preset'))
const hudEl = document.getElementById('hud')
const viewsEl = document.getElementById('views')
const viewButtons = viewsEl ? Array.from(viewsEl.querySelectorAll<HTMLButtonElement>('button[data-view]')) : []

function setHud(text: string) {
  if (hudEl) hudEl.textContent = text
}

/** Applies a leva folder's edits (only the options that changed since the last render) to its instance. */
function useApply(target: PanelTarget | undefined, values: Record<string, unknown>) {
  const last = useRef(values)
  useEffect(() => {
    const edit = changed(values, last.current)
    last.current = values
    if (target && Object.keys(edit).length) target.instance.set(edit)
  })
}

/** One leva folder per package class of the surface view, starting from the live instances' options. */
function PackageControls({ show }: { show: WorldShowcase }) {
  const t = useMemo(() => Object.fromEntries(show.panelTargets().map((c) => [c.name, c])), [show])
  const spec = (pkg: string, name: string) => ({ ...panels[pkg][name], target: t[name]?.options })
  const c = { collapsed: true }
  useApply(t.WorldTerrain, useSpec('WorldTerrain', spec('threejs-biomes', 'WorldTerrain'), c))
  useApply(t.Sky, useSpec('Sky', spec('threejs-sky', 'Sky'), c))
  useApply(t.Weather, useSpec('Weather', spec('threejs-weathering', 'Weather'), c))
  useApply(t.WeatherClouds, useSpec('WeatherClouds', spec('threejs-weathering', 'WeatherClouds'), c))
  useApply(t.Precipitation, useSpec('Precipitation', spec('threejs-weathering', 'Precipitation'), c))
  useApply(t.Lightning, useSpec('Lightning', spec('threejs-weathering', 'Lightning'), c))
  useApply(t.StateLook, useSpec('StateLook', spec('threejs-weathering', 'StateLook'), c))
  useApply(t.Ocean, useSpec('Ocean', spec('threejs-water', 'Ocean'), c))
  useApply(t.Rivers, useSpec('Rivers', spec('threejs-water', 'Rivers'), c))
  useApply(t.Grass, useSpec('Grass', spec('threejs-grass', 'Grass'), c))
  useApply(t.Scatter, useSpec('Scatter', spec('threejs-scatter', 'Scatter'), c))
  useApply(t.FishSchools, useSpec('FishSchools', spec('threejs-fauna', 'FishSchools'), c))
  useApply(t.BirdFlocks, useSpec('BirdFlocks', spec('threejs-fauna', 'BirdFlocks'), c))
  return null
}

/** The showcase folder (world.ts's lil-gui `showcase` folder), kept in sync with the keys and view buttons. */
function ShowcaseControls({ show }: { show: WorldShowcase }) {
  const ui = show.ui
  const fromPanel = (ctx: { initial: boolean; fromPanel: boolean }) => ctx.fromPanel && !ctx.initial
  const [, set] = useControls('showcase', () => ({
    view: {
      value: ui.view,
      options: [...VIEW_PRESETS],
      label: 'view preset',
      onChange: (v: ViewPreset, _: string, ctx) => fromPanel(ctx) && void show.setView(v)
    },
    weather: {
      value: ui.weather,
      options: [...WEATHER_PRESETS],
      label: 'weather preset',
      onChange: (w: WeatherPreset, _: string, ctx) => fromPanel(ctx) && show.setWeather(w)
    },
    timeOfDay: {
      value: ui.timeOfDay,
      min: 0,
      max: 24,
      step: 0.05,
      label: 'time of day',
      onChange: (h: number, _: string, ctx) => fromPanel(ctx) && show.setTimeOfDay((ui.timeOfDay = h))
    },
    timeScale: {
      value: ui.timeScale,
      min: 0,
      max: 3600,
      step: 1,
      label: 'orbit weather speed',
      onChange: (v: number) => void (ui.timeScale = v)
    },
    paused: { value: ui.paused, onChange: (v: boolean) => void (ui.paused = v) },
    sunLongitude: {
      value: ui.sunLongitude,
      min: -180,
      max: 180,
      step: 1,
      label: 'orbit sun lon',
      onChange: (v: number) => {
        ui.sunLongitude = v
        show.updateOrbitSun()
      }
    },
    sunTilt: {
      value: ui.sunTilt,
      min: -20,
      max: 60,
      step: 1,
      label: 'orbit sun tilt',
      onChange: (v: number) => {
        ui.sunTilt = v
        show.updateOrbitSun()
      }
    },
    seed: {
      value: ui.seed,
      type: LevaInputs.STRING, // a seed may be a word; leva would make '7' a number
      label: 'seed (enter)',
      onChange: (raw: string, _: string, ctx) => {
        if (!fromPanel(ctx) || raw === ui.seed) return
        ui.seed = raw
        void show.rebuildForSeed(parseSeed(raw))
      }
    },
    voxel: {
      value: ui.voxel,
      min: 0,
      max: 1,
      step: 0.01,
      label: 'voxel (all)',
      onChange: (v: number) => {
        ui.voxel = v
        show.applyVoxel()
      }
    },
    voxelSize: {
      value: ui.voxelSize,
      min: 0.25,
      max: 8,
      step: 0.25,
      label: 'voxel size (all)',
      onChange: (v: number) => {
        ui.voxelSize = v
        show.applyVoxel()
      }
    }
  }))
  const [surfaceId, setSurfaceId] = useState(0)
  useEffect(() => {
    let surface = show.surface
    const syncButtons = () => {
      for (const btn of viewButtons) {
        const on = btn.dataset.view === show.activeView
        btn.classList.toggle('active', on)
        btn.setAttribute('aria-pressed', String(on))
      }
    }
    show.onChange = () => {
      syncButtons()
      set({ view: ui.view, weather: ui.weather })
      if (show.surface !== surface) {
        surface = show.surface
        setSurfaceId((id) => id + 1)
      }
    }
    syncButtons()
    const offs = viewButtons.map((btn) => {
      const onClick = () => {
        const target = btn.dataset.view as ViewPreset | undefined
        if (target) void show.setView(target)
      }
      btn.addEventListener('click', onClick)
      return () => btn.removeEventListener('click', onClick)
    })
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return
      if (e.key === '1') void show.setView('coastal')
      else if (e.key === '2') void show.setView('forest')
      else if (e.key === '3') void show.setView('river')
      else if (e.key === '4') void show.setView('orbit')
      else if (e.key.toLowerCase() === 'w') show.cycleWeather()
    }
    addEventListener('keydown', onKey)
    return () => {
      show.onChange = () => {}
      for (const off of offs) off()
      removeEventListener('keydown', onKey)
    }
  }, [show, set, ui])
  return show.surface ? <PackageControls key={surfaceId} show={show} /> : null
}

function Showcase() {
  const gl = useThree((s) => s.gl) as unknown as THREE.WebGPURenderer
  const size = useThree((s) => s.size)
  const [show, setShow] = useState<WorldShowcase | null>(null)

  useEffect(() => {
    const isWebGPU = Boolean((gl.backend as unknown as { isWebGPUBackend?: boolean }).isWebGPUBackend)
    getDemoLoader().task(
      initialView === 'orbit' ? 'orbit' : 'surface',
      88,
      initialView === 'orbit' ? 'Baking planetary globe & atmosphere…' : 'Generating temperate region & terrain…'
    )
    const s = new WorldShowcase(
      { renderer: gl, isWebGPU, impostors: params.get('impostors') !== '0', initialView, setHud },
      {
        seed: parseSeed(params.get('seed')),
        weather: parseWeatherPreset(params.get('weather')),
        voxel: params.has('voxel') ? Number(params.get('voxel')) : 0,
        voxelSize: params.has('voxelSize') ? Number(params.get('voxelSize')) : 1,
        embed
      }
    )
    let disposed = false
    void s.init().then(() => {
      if (disposed) return s.dispose()
      s.applyVoxel()
      s.expose()
      setShow(s)
    })
    return () => {
      disposed = true
      s.dispose()
      setShow(null)
    }
  }, [gl])

  useEffect(() => show?.setAspect(size.width / size.height), [show, size.width, size.height])

  // Draws the showcase's own scene and camera instead of R3F's (a positive priority takes over the render).
  useFrame(() => {
    const rt = show?.update()
    if (!show || !rt) return
    gl.render(rt.scene, rt.camera)
    show.afterRender()
  }, 1)

  return show ? <ShowcaseControls show={show} /> : null
}

if (embed) {
  for (const id of ['hud', 'controls-bar']) document.getElementById(id)?.style.setProperty('display', 'none')
  const levaRoot = document.body.appendChild(document.createElement('div'))
  createRoot(levaRoot).render(<Leva hidden />)
}

mount(<Showcase />, { fov: 50, near: 0.5, far: 500_000 }, { toneMapping: THREE.AgXToneMapping, toneMappingExposure: 1 })
