import * as THREE from 'three/webgpu'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { useControls } from 'leva'
import { SurfaceControls, WorldTerrain, useWorld, type WorldInput, type WorldTerrainImpl } from 'threejs-biomes/react'
import { setTreeEnvironment } from 'threejs-trees'
import { mount, useHud, useOptions } from '../../shared/r3f-shared'
import { changed, type SchemaOptions } from '../../shared/leva-options'
import { getDemoLoader } from '../../shared/loading'
import { worldWorkers } from '../../shared/world-workers'
import {
  MAP_MODES,
  PANEL,
  TERRAIN_INPUT,
  VIEWS,
  applyInitialView,
  createBiomesScene,
  createSky,
  createUi,
  initialSun,
  jumpView,
  readParams,
  terrainPanelTarget,
  type BiomesScene,
  type Sky
} from '../shared/terrain-scene'

// threejs-biomes in React Three Fiber: the sandbox of terrain.ts with useWorld and <WorldTerrain>. Every World and
// terrain option live, flat world (`?surface=plane`) or planet, ant to orbit, with the same sky, water, flora, HUD,
// map and URL framing (../shared/terrain-scene.ts). `?embed` (the landing page's hero) stays on terrain.ts.
const P = { ...readParams(location.search), embed: false }
const loader = getDemoLoader()
const TASKS = {
  maps: P.planet ? loader.task('maps', 45, 'Waiting to bake planet textures…') : null,
  water: loader.task('water', 15, 'Waiting to build ocean & rivers…'),
  flora: loader.task('flora', 25, 'Preparing biome flora…')
}
const mapCtx = (document.getElementById('map') as HTMLCanvasElement).getContext('2d')!
const pool = worldWorkers()

/** Calls `apply` with just what changed in `values` since the last call (after `delay` ms of quiet). */
function useEdits(values: Record<string, any>, apply: (edit: Record<string, any>) => void, delay = 0) {
  const applied = useRef(values)
  const key = JSON.stringify(values)
  useEffect(() => {
    const edit = changed(values, applied.current)
    if (!Object.keys(edit).length) return
    const t = setTimeout(() => {
      applied.current = values
      apply(edit)
    }, delay)
    return () => clearTimeout(t)
  }, [key])
}

/** leva controls for a live instance's options, applied with its `set`. */
function LiveOptions({
  name,
  instance,
  opts
}: {
  name: string
  instance: { options: object; set(input: any): unknown }
  opts: SchemaOptions
}) {
  const values = useOptions(name, structuredClone(instance.options), opts, true)
  useEdits(values, (edit) => instance.set(edit))
  return null
}

function Biomes() {
  const world = useWorld(P.worldInput)
  const camera = useThree((s) => s.camera) as unknown as THREE.PerspectiveCamera
  const gl = useThree((s) => s.gl) as unknown as THREE.WebGPURenderer
  const scene = useThree((s) => s.scene) as unknown as THREE.Scene
  const setState = useThree((s) => s.set)
  const ui = useMemo(() => createUi(P), [])
  const biomes = useRef<BiomesScene | null>(null)

  // Panel: World, WorldTerrain, then the sandbox folder (the instance folders follow once the sky exists).
  const worldValues = useOptions('World', structuredClone(world.options), PANEL.World)
  useEdits(
    worldValues,
    (edit) => {
      world.set(edit as WorldInput)
      biomes.current?.worldChanged()
    },
    180
  )
  const terrainValues = useOptions('WorldTerrain', terrainPanelTarget(), PANEL.WorldTerrain)
  // The trees and rocks on this terrain take the same voxel style.
  useEdits(terrainValues.material, (edit) => {
    const { voxel, voxelSize } = edit
    if (voxel !== undefined || voxelSize !== undefined) setTreeEnvironment({ voxel, voxelSize })
  })

  const sun0 = initialSun(P)
  const [sandbox, setSandbox] = useControls('sandbox', () => ({
    'surface (reloads)': { value: ui.surface, options: ['plane', 'sphere'] },
    ...(P.planet ? { view: { value: ui.view, options: VIEWS } } : {}),
    'sun longitude': { value: sun0.azimuth, min: Math.min(0, sun0.azimuth), max: 360, step: 1 },
    'sun tilt': { value: sun0.elevation, min: -20, max: 60, step: 1 },
    map: { value: ui.map, options: MAP_MODES },
    mapSize: { value: ui.mapSize, min: 2000, max: 200_000, step: 1000 },
    fog: ui.fog
  })) as unknown as [Record<string, any>, (values: Record<string, any>) => void]
  ui.map = sandbox.map
  ui.mapSize = sandbox.mapSize
  ui.fog = sandbox.fog

  const [controls, setControls] = useState<SurfaceControls | null>(null)
  useEffect(() => {
    const c = new SurfaceControls(camera, gl.domElement, world, { distance: P.initialDistance, minElevation: 0.05 })
    setControls(c)
    setState({ controls: c as any }) // for the demo-shot API
    return () => {
      c.dispose()
      setControls(null)
    }
  }, [camera, gl, world])

  const [sky, setSky] = useState<Sky | null>(null)
  const skyRef = useRef<Sky | null>(null)
  useEffect(() => {
    if (!controls) return
    let off = false
    let made: Sky | null = null
    void createSky({ world, scene, camera, params: P, tasks: TASKS }).then((s) => {
      if (off) return s.dispose()
      made = s
      // Before the terrain mounts, so it streams the chosen view first.
      applyInitialView(world, controls, s, P)
      // The demo-shot bridge applied `?cam=` when the controls mounted, before this view: apply it again on top, as
      // the vanilla page (which installs it after the view) does, so the same URL frames the same shot.
      ;(window as { __DEMO_SHOT__?: { applyView(search: string): void } }).__DEMO_SHOT__?.applyView(location.search)
      skyRef.current = s
      setSky(s)
      setSandbox({ 'sun longitude': s.sunState.azimuth, 'sun tilt': s.sunState.elevation })
    })
    return () => {
      off = true
      skyRef.current = null
      made?.dispose()
      setSky(null)
    }
  }, [world, scene, camera, controls])

  const [terrain, setTerrain] = useState<WorldTerrainImpl | null>(null)
  useEffect(() => {
    if (!sky || !terrain || !controls) return
    let off = false
    let made: BiomesScene | null = null
    void createBiomesScene({ renderer: gl, scene, camera, controls, world, terrain, sky, params: P, ui, tasks: TASKS })
      .then(async (b) => {
        if (off) return b.dispose()
        made = b
        await b.warm()
        if (off) return
        biomes.current = b
        Object.assign(window, { world, terrain, controls, sky, biomes: b, ocean: b.ocean, rivers: b.rivers })
      })
      .catch((err) => loader.fail(err))
    return () => {
      off = true
      biomes.current = null
      made?.dispose()
    }
  }, [sky, terrain, controls])

  // Sandbox folder.
  useEffect(() => {
    if (sandbox['surface (reloads)'] !== ui.surface)
      location.search = `?surface=${sandbox['surface (reloads)'] === 'sphere' ? 'sphere' : 'plane'}`
  }, [sandbox['surface (reloads)']])
  useEdits({ view: sandbox.view }, ({ view }) => {
    if (!skyRef.current || !controls) return
    const s = skyRef.current
    jumpView(view, world, controls, s, P)
    setSandbox({ 'sun longitude': s.sunState.azimuth, 'sun tilt': s.sunState.elevation })
  })
  useEffect(() => {
    const s = skyRef.current
    if (!s) return
    s.sunState.azimuth = sandbox['sun longitude']
    s.sunState.elevation = sandbox['sun tilt']
    s.updateSunDir()
  }, [sandbox['sun longitude'], sandbox['sun tilt']])
  useEffect(() => biomes.current?.invalidateMap(), [sandbox.map, sandbox.mapSize])
  const map = useRef(sandbox.map)
  map.current = sandbox.map
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'm') setSandbox({ map: MAP_MODES[(MAP_MODES.indexOf(map.current) + 1) % MAP_MODES.length] })
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [])

  // Before <WorldTerrain>'s own useFrame: camera, floating origins, sun, sky, water and fog for this frame.
  useFrame((_, delta) => {
    const b = biomes.current
    if (!b) return
    b.update(Math.min(0.1, delta))
    b.drawMap(mapCtx)
  }, -1)
  useHud(() => biomes.current?.describe() ?? '')

  return (
    <>
      {controls && <LiveOptions name="SurfaceControls" instance={controls} opts={PANEL.SurfaceControls} />}
      {sky?.clouds && <LiveOptions name="WeatherClouds" instance={sky.clouds} opts={PANEL.WeatherClouds} />}
      {sky && <LiveOptions name="WeatherAtmosphere" instance={sky.atmosphere} opts={PANEL.WeatherAtmosphere} />}
      {sky && controls && (
        <WorldTerrain
          ref={setTerrain}
          world={world}
          pool={pool}
          {...TERRAIN_INPUT}
          {...terrainValues}
          origin={controls.origin}
        />
      )}
    </>
  )
}

mount(<Biomes />, { fov: 52, near: 0.1, far: 1e7 }, { toneMapping: THREE.AgXToneMapping, toneMappingExposure: 1.05 })
