import * as THREE from 'three/webgpu'
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { button, folder, levaStore, useControls } from 'leva'
import {
  DEFAULT_FIRE,
  DEFAULT_PRECIPITATION,
  Lightning,
  Precipitation,
  StateField,
  StateLook,
  StormDamage,
  Weather,
  WeatherAtmosphere,
  Wildfire,
  useWeather,
  type LightningImpl,
  type PrecipitationImpl,
  type WeatherAtmosphereImpl,
  type WeatherClock,
  type WeatherInput,
  type WildfireImpl
} from 'threejs-weathering/react'
import { Post, mount, useHud } from '../../shared/r3f-shared'
import { changed, levaSchema, nest, type SchemaOptions } from '../../shared/leva-options'
import { getDemoLoader } from '../../shared/loading'
import {
  FIELD,
  LOOK,
  PANEL,
  PRESETS,
  START_TIME,
  cameraSettings,
  createClouds,
  createEnvironment,
  createFlora,
  createFrame,
  createWater,
  createWorld,
  describe,
  fireInput,
  flashBloom,
  igniteAt,
  panelDefaults,
  postOutput,
  strikeLabel,
  warmUp,
  weatherTheGround,
  type Environment,
  type Sandbox
} from '../shared/weathering-scene'

// threejs-weathering in React Three Fiber: the sandbox of weathering.ts with <Weather>, <Precipitation>, <Lightning>,
// <Wildfire> and <WeatherAtmosphere>. Seeded weather, clouds, wet/snowy/burnt ground, rain, lightning, wildfire and
// forests on a spherical globe (`?surface=plane` selects the flat world); the terrain, sky, forest, grass and water are
// built by the same code (weathering-scene.ts), and every class has the same controls, as leva folders.
const params = new URLSearchParams(location.search)
const planet = params.get('surface') !== 'plane'
const distance = params.has('distance') ? Number(params.get('distance')) : NaN
const world = createWorld(planet)
// Render-space zero handed to <Weather> (and so to its children): `follow` copies the globe's focus into it each frame.
const ORIGIN = [0, 0, 0]
const hud = () => document.getElementById('hud')!

type Tasks = ReturnType<typeof createTasks>
const createTasks = () => {
  const loader = getDemoLoader()
  return {
    maps: loader.task('maps', 40, 'Preparing weather & maps…'),
    flora: loader.task('flora', 30, 'Waiting to grow forest & grass…'),
    water: loader.task('water', 15, 'Waiting for rivers & ocean…'),
    warm: loader.task('warm', 5, 'Warming terrain & flora…')
  }
}

/** leva controls of one class (in the three.js sandbox's order), nested, and their setter. */
function useClass(name: string, defaults: object, opts: SchemaOptions, order: number) {
  const [values, set] = useControls(
    name,
    () => levaSchema(defaults, folder, opts) as any,
    { order },
    []
  ) as unknown as [Record<string, unknown>, (values: Record<string, unknown>) => void]
  return [nest(values), set] as const
}

/** A class with no component: its panel edits merge into the instance, as in the three.js sandbox. */
function useInstancePanel(
  name: string,
  instance: { options: object; set: (input: any) => unknown },
  opts: SchemaOptions,
  order: number
) {
  const [values] = useClass(name, instance.options, opts, order)
  const prev = useRef(values)
  useEffect(() => {
    const diff = changed(values, prev.current)
    prev.current = values
    if (Object.keys(diff).length) instance.set(diff)
  })
}

const flatten = (o: object, path: string[] = []): [string, unknown][] =>
  Object.entries(o).flatMap(([k, v]) =>
    v && typeof v === 'object' && !Array.isArray(v) ? flatten(v, [...path, k]) : [[[...path, k].join('/'), v]]
  )

function Scene() {
  const { gl, scene, camera } = useThree()
  const setThree = useThree((s) => s.set)
  const tasks = useMemo(createTasks, [])
  const [env, setEnv] = useState<Environment | null>(null)
  useEffect(() => {
    let cancelled = false
    let owned: Environment | null = null
    void createEnvironment({
      renderer: gl as unknown as THREE.WebGPURenderer,
      scene: scene as unknown as THREE.Scene,
      camera: camera as THREE.PerspectiveCamera,
      world,
      planet,
      distance,
      hud: hud(),
      mapsTask: tasks.maps
    }).then((e) => {
      if (cancelled) return e.dispose()
      owned = e
      setThree({ controls: (e.sphereControls ?? e.orbitControls) as any }) // for the demo-shot bridge
      setEnv(e)
    })
    return () => {
      cancelled = true
      owned?.dispose()
      setEnv(null)
    }
  }, [gl, scene, camera])
  return env && <WeatherSandbox env={env} tasks={tasks} />
}

function WeatherSandbox({ env, tasks }: { env: Environment; tasks: Tasks }) {
  const field = useMemo(() => new StateField(FIELD), [])
  const look = useMemo(() => new StateLook(LOOK), [])
  useEffect(() => () => field.dispose(), [field])
  const defaults = useMemo(() => panelDefaults(planet, env.isWebGPU), [env])
  const { look: _look, ...fixed } = fireInput(env.isWebGPU)

  const [weather, setWeather] = useClass('Weather', defaults.Weather, PANEL.Weather, 0)
  const [precipitation] = useClass('Precipitation', DEFAULT_PRECIPITATION, PANEL.Precipitation, 1)
  const [lightning] = useClass('Lightning', defaults.Lightning, PANEL.Lightning, 2)
  const [wildfire] = useClass('Wildfire', { ...DEFAULT_FIRE, ...fixed, look: defaults.WildfireLook }, PANEL.Wildfire, 3)

  const rain = useRef<PrecipitationImpl | null>(null)
  const bolts = useRef<LightningImpl | null>(null)
  const atmosphere = useRef<WeatherAtmosphereImpl | null>(null)
  const [fire, setFire] = useState<WildfireImpl | null>(null)
  const fireRef = useRef(fire)
  fireRef.current = fire
  const clock = useRef<WeatherClock | null>(null)
  const strike = useRef<string | undefined>(undefined)
  const [ready, setReady] = useState(false)

  const [{ scale, paused }] = useControls(
    'sandbox',
    () => ({
      surface: {
        value: planet ? 'sphere' : 'plane',
        options: ['plane', 'sphere'],
        label: 'surface (reloads)',
        onChange: (v: string, _: string, ctx: { initial: boolean }) => {
          if (!ctx.initial && (v === 'sphere') !== planet)
            location.search = `?surface=${v === 'sphere' ? 'sphere' : 'plane'}`
        }
      },
      scale: { value: 60, min: 0, max: 3600, step: 1, label: 'time scale (s per s)' },
      paused: false,
      time: {
        value: START_TIME,
        min: 0,
        max: 30 * 86400,
        step: 60,
        label: 'time (scrub)',
        onChange: (v: number, _: string, ctx: { fromPanel: boolean }) => {
          if (ctx.fromPanel && clock.current) clock.current.time = v
        }
      },
      ...Object.fromEntries(
        Object.entries(PRESETS).map(([name, input]) => [
          name,
          button(() => setWeather(Object.fromEntries(flatten(input))))
        ])
      ),
      'ignite centre': button(() => fireRef.current?.ignite(0, 0, 10))
    }),
    { order: 8 },
    []
  ) as unknown as [{ scale: number; paused: boolean }]

  return (
    <Weather
      world={world}
      {...(weather as WeatherInput)}
      seed={7}
      field={field}
      followCamera={false}
      fieldBudget={1}
      timeScale={ready && !paused ? scale : 0}
      startTime={START_TIME}
      origin={ORIGIN}
    >
      <Precipitation ref={rain} {...precipitation} />
      <Lightning
        ref={bolts}
        {...lightning}
        onStrike={(s) => {
          strike.current = strikeLabel(s) ?? strike.current
        }}
      />
      <Wildfire ref={setFire} {...wildfire} {...fixed} />
      {planet && <Atmosphere sunDirection={env.sunDir} atmosphere={atmosphere} defaults={defaults.WeatherAtmosphere} />}
      {fire && (
        <Layers
          env={env}
          field={field}
          fire={fire}
          look={look}
          refs={{ rain, bolts, atmosphere, clock, strike }}
          tasks={tasks}
          scale={scale}
          bloom={wildfire.look.bloom.enabled}
          onReady={() => setReady(true)}
        />
      )}
    </Weather>
  )
}

function Atmosphere({
  sunDirection,
  atmosphere,
  defaults
}: {
  sunDirection: THREE.Vector3
  atmosphere: RefObject<WeatherAtmosphereImpl | null>
  defaults: object
}) {
  const [values] = useClass('WeatherAtmosphere', defaults, PANEL.WeatherAtmosphere, 5)
  return <WeatherAtmosphere ref={atmosphere} {...values} sunDirection={sunDirection} />
}

interface LayerRefs {
  rain: RefObject<PrecipitationImpl | null>
  bolts: RefObject<LightningImpl | null>
  atmosphere: RefObject<WeatherAtmosphereImpl | null>
  clock: RefObject<WeatherClock | null>
  strike: RefObject<string | undefined>
}

/** Clouds, the weathered ground, forest, grass, water and storm damage, built once the fire exists. */
function Layers({
  env,
  field,
  fire,
  look,
  refs,
  tasks,
  scale,
  bloom,
  onReady
}: {
  env: Environment
  field: StateField
  fire: WildfireImpl
  look: StateLook
  refs: LayerRefs
  tasks: Tasks
  scale: number
  bloom: boolean
  onReady: () => void
}) {
  const { weather, clock } = useWeather()
  refs.clock.current = clock
  const [s, setS] = useState<Sandbox | null>(null)
  useEffect(() => {
    let cancelled = false
    const owned: { dispose(): void }[] = []
    void (async () => {
      const clouds = await createClouds(env, weather, tasks.maps)
      owned.push(clouds)
      if (cancelled) return
      weatherTheGround(env, field, fire, look)
      const flora = await createFlora(env, { field: field, fire, params, hud: hud(), floraTask: tasks.flora })
      owned.push(flora)
      if (cancelled) return
      const water = await createWater(env, params, tasks.water)
      const storms = new StormDamage(weather, { field: field })
      const sandbox: Sandbox = {
        env,
        weather,
        field: field,
        rain: refs.rain.current!,
        lightning: refs.bolts.current!,
        fire,
        storms,
        clouds,
        atmosphere: refs.atmosphere.current,
        flora,
        water
      }
      await warmUp(sandbox)
      tasks.warm.done('Terrain & flora warmed')
      if (cancelled) return
      setS(sandbox)
      onReady()
    })()
    return () => {
      cancelled = true
      for (const o of owned) o.dispose()
    }
  }, [])
  return s && <Running s={s} look={look} clock={clock} strike={refs.strike} scale={scale} bloom={bloom} />
}

function Running({
  s,
  look,
  clock,
  strike,
  scale,
  bloom
}: {
  s: Sandbox
  look: StateLook
  clock: WeatherClock
  strike: RefObject<string | undefined>
  scale: number
  bloom: boolean
}) {
  const { gl, camera, scene } = useThree()
  const frame = useMemo(() => createFrame(s), [s])
  useInstancePanel('WeatherClouds', s.clouds, PANEL.WeatherClouds, 4)
  useInstancePanel('StateLook', look, PANEL.StateLook, 6)
  useInstancePanel('StormDamage', s.storms, PANEL.StormDamage, 7)

  const t = useRef({ last: performance.now(), now: 0, dt: 0, fps: 60, listened: 0 })
  const lightningBloom = useRef<ReturnType<typeof postOutput>['lightningBloom']>(null)
  // Before <Weather> (-1) steps the clock and the state field: controls and the floating origin.
  useFrame(() => {
    const c = t.current
    c.now = performance.now()
    c.dt = Math.min(0.1, (c.now - c.last) / 1000)
    c.fps = c.fps * 0.95 + (1 / Math.max(1e-3, c.dt)) * 0.05
    c.last = c.now
    s.env.shaderTime.value = clock.time % 3600
    frame.follow()
    const o = s.env.sphereControls?.origin
    if (o) for (let i = 0; i < 3; i++) ORIGIN[i] = o[i]
    if (c.now - c.listened > 500) {
      c.listened = c.now
      levaStore.setValueAtPath('sandbox.time', clock.time, false) // the scrub slider follows the clock
    }
  }, -2)
  // After it, before the components update: sun, sky, clouds and lighting from the weather.
  useFrame(() => {
    const c = t.current
    frame.light(clock.time, c.dt, c.now, false)
    if (lightningBloom.current) lightningBloom.current.strength.value = flashBloom(s.lightning.flash)
  }, -0.5)
  useHud(() => describe(s, { fps: t.current.fps, time: clock.time, scale, strike: strike.current }))

  useEffect(() => {
    const el = gl.domElement
    const onDown = (e: PointerEvent) => igniteAt(e, camera, s.env.height, s.fire)
    el.addEventListener('pointerdown', onDown)
    return () => el.removeEventListener('pointerdown', onDown)
  }, [gl, camera, s])
  useEffect(() => {
    const { env, ...rest } = s
    Object.assign(window, { ...rest, world, clock, scene, camera, renderer: gl, terrain: env.terrain, sky: env.sky })
    Object.assign(window, { controls: env.sphereControls ?? env.orbitControls }) // for the console
  }, [s])

  return (
    <>
      <primitive object={s.clouds.object} />
      <Post
        key={String(bloom)}
        output={(color) => {
          const post = postOutput(s.fire, color, bloom)
          lightningBloom.current = post.lightningBloom
          return post.output
        }}
      />
    </>
  )
}

const cam = cameraSettings(planet)
mount(<Scene />, cam, { toneMapping: THREE.AgXToneMapping, toneMappingExposure: 1 })
