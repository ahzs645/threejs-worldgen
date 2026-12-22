import * as THREE from 'three/webgpu'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal, useFrame, useThree } from '@react-three/fiber'
import { useControls } from 'leva'
import {
  City,
  DEFAULT_CITY,
  mergeOptions,
  type CityImpl,
  type CityInput,
  type SettlementSize
} from 'threejs-city/react'
import { Props } from 'threejs-props/react'
import {
  DEFAULT_PLANNER_MAP,
  demoSitesAsync,
  drawPlannerMapAsync,
  panels,
  PLANNER_MODES,
  plannerPopulationAsync,
  siteInput,
  type PlannerMapOptions
} from '../shared/city.panel'
import {
  cameraHeight,
  cityGlobeSunAngles,
  createCityTrafficController,
  createCityTreeSystemAsync,
  isExcludedByCity,
  setTreeEnvironment,
  shadowHalfExtent,
  syncCityGrassWeather,
  type CityTreeSystem
} from '../shared/city-scenery'
import { createGlobeWorld } from '../../shared/globe'
import { changed } from '../../shared/leva-options'
import { getDemoLoader } from '../../shared/loading'
import { DemoWorld, View, mount, useDemoWorld, useHud, useSpec } from '../../shared/r3f-shared'

// threejs-city in React Three Fiber: one <City> on a spherical threejs-biomes world, placed by the settlement planner
// (generatePopulation, then planCities). The `size` control is the class picker: it moves to a settlement of that
// class, farmstead to metropolis; a farm's hay bales and fences are a threejs-props <Props> in the city's frame.
// Every City option is a control (the same panel manifest as city.ts: city.panel.ts lists the few left out, and why),
// and every control is a <City> prop: looks and weather update instantly, layout changes regenerate in place.
const world = createGlobeWorld({ seed: 11 })

/** A farm's hay bales and pasture fences, in the city's frame-local group. */
function FarmProps({ city }: { city: CityImpl }) {
  const [plan, setPlan] = useState(city.plan)
  useFrame(() => void (city.plan !== plan && setPlan(city.plan)))
  const placements = plan?.farm?.props
  return placements?.length ? createPortal(<Props placements={placements} />, city.local) : null
}

/** Street, park & Plains/Utah outskirts trees/scrub, ambient traffic, hemisphere fill, and grass weather sync. */
function CityScenery({
  city,
  target,
  onReady
}: {
  city: CityImpl | null
  target: readonly [number, number, number]
  onReady?: () => void
}) {
  const { scene, camera } = useThree()
  const demoWorld = useDemoWorld()
  const [treeSystem, setTreeSystem] = useState<CityTreeSystem | null>(null)
  const trafficCtrl = useMemo(() => createCityTrafficController(), [])
  const targetVec = useMemo(() => new THREE.Vector3(), [])
  const lastShadowHalf = useRef(180)
  const lastWeatherKey = useRef('')
  const warmedRiverKey = useRef('')
  const lastRiverKeyRef = useRef('')
  const riverStepsRef = useRef(0)
  const waitFramesRef = useRef(0)
  const cityStepsRef = useRef(0)
  const cityDoneRef = useRef(false)

  useEffect(() => {
    cityDoneRef.current = false
    cityStepsRef.current = 0
  }, [city])

  useEffect(() => {
    let cancelled = false
    let owned: CityTreeSystem | null = null
    const task = getDemoLoader().task('trees', 15, 'Generating urban trees & scrub…')
    void createCityTreeSystemAsync(world, undefined, (f, d) => {
      if (!cancelled) task.update(f, d)
    })
      .then((sys) => {
        if (cancelled) {
          sys.dispose()
          return
        }
        owned = sys
        scene.add(sys.group)
        setTreeSystem(sys)
        task.done('Urban vegetation ready')
      })
      .catch((err) => {
        if (!cancelled) getDemoLoader().fail(err)
      })
    return () => {
      cancelled = true
      owned?.dispose()
      setTreeSystem(null)
    }
  }, [scene])

  useEffect(() => {
    scene.add(trafficCtrl.traffic.object)
    return () => {
      trafficCtrl.dispose()
    }
  }, [scene, trafficCtrl])

  useFrame((_, dt) => {
    if (!city) return
    const loader = getDemoLoader()
    if (loader.visible && !cityDoneRef.current) {
      const cityTask = loader.task('city-build', 15)
      if (city.stats.ready && city.stats.modularReady) {
        cityDoneRef.current = true
        cityTask.done('City geometry ready')
      } else if (city.stats.ready) {
        cityTask.update(0.92, 'Loading modular & Blender buildings…')
      } else {
        cityStepsRef.current++
        cityTask.update(Math.min(0.88, cityStepsRef.current * 0.08), 'Generating city blocks & lots…')
      }
    }

    targetVec.set(target[0], target[1], target[2])
    const riverKey = `${target[0].toFixed(0)}|${target[2].toFixed(0)}`
    if (lastRiverKeyRef.current !== riverKey) {
      lastRiverKeyRef.current = riverKey
      riverStepsRef.current = 0
      waitFramesRef.current = 0
      if (!city.stats.ready) cityDoneRef.current = false
    }
    if (
      demoWorld?.rivers &&
      city.plan &&
      warmedRiverKey.current !== riverKey &&
      camera.position.distanceToSquared(targetVec) < 1e7
    ) {
      camera.updateMatrixWorld()
      demoWorld.rivers.update(0, 12)
      demoWorld.terrain?.update(12)
      riverStepsRef.current++
      const pending = demoWorld.rivers.stats.pending
      loader
        .task('city-scenery', 10)
        .update(
          pending === 0 ? 1 : Math.min(0.95, riverStepsRef.current * 0.1),
          pending > 0 ? `Streaming river & city terrain (${pending} tiles left)…` : 'City scenery ready…'
        )
      if (pending === 0 || riverStepsRef.current >= 10) {
        warmedRiverKey.current = riverKey
        loader.task('city-scenery', 10).done('City scenery ready')
        onReady?.()
      }
    } else if (demoWorld && city.plan && warmedRiverKey.current !== riverKey) {
      if (!demoWorld.rivers) {
        warmedRiverKey.current = riverKey
        loader.task('city-scenery', 10).done('City scenery ready')
        onReady?.()
      } else {
        waitFramesRef.current++
        if (waitFramesRef.current >= 10) {
          warmedRiverKey.current = riverKey
          loader.task('city-scenery', 10).done('City scenery ready')
          onReady?.()
        }
      }
    }
    if (treeSystem?.sync(city)) demoWorld?.grass?.update(12)
    if (trafficCtrl.sync(city, world)) lastWeatherKey.current = ''

    const camHeight = cameraHeight(camera, world)
    const half = shadowHalfExtent(camHeight)
    if (half !== lastShadowHalf.current && demoWorld) {
      lastShadowHalf.current = half
      demoWorld.setShadowExtent(half)
    }

    const sky = demoWorld?.sky ?? null
    const nightLevel = Math.max(city.options.facade.night, sky?.night ?? 0)
    city.uniforms.night.value = nightLevel
    if (demoWorld) {
      demoWorld.renderer.toneMappingExposure = THREE.MathUtils.lerp(0.85, 1.15, sky?.night ?? 0)
    }

    const roadW = city.options.weather.roads
    const wKey = `${roadW.wetness}|${roadW.snow}|${roadW.burn}|${roadW.damage}|${nightLevel.toFixed(2)}`
    if (wKey !== lastWeatherKey.current) {
      lastWeatherKey.current = wKey
      syncCityGrassWeather(demoWorld?.grass, roadW)
      trafficCtrl.traffic.fleet.set({ lights: nightLevel, states: roadW, castShadow: false })
    }
    setTreeEnvironment({
      sun: sky?.sun ?? null,
      wetness: roadW.wetness,
      snow: roadW.snow,
      burn: roadW.burn,
      damage: roadW.damage
    })
    trafficCtrl.update(Math.min(0.05, dt), camera, city, camHeight)
  })

  return <hemisphereLight args={['#c4dcff', '#5e5545', 0.25 * (1 - (city?.options.facade.night ?? 0) * 0.85)]} />
}

function Scene() {
  // Only the edited controls: the rest stays unset, so each size class's own road and district rules apply (as in city.ts).
  const options = changed(useSpec('City', panels['threejs-city'].City), DEFAULT_CITY) as CityInput
  const [plannerData, setPlannerData] = useState<{
    best: Awaited<ReturnType<typeof demoSitesAsync>>
    population: Awaited<ReturnType<typeof plannerPopulationAsync>>
  } | null>(null)

  useEffect(() => {
    let cancelled = false
    const loader = getDemoLoader()
    const task = loader.task('planner', 20, 'Sampling regional population…')
    void demoSitesAsync(world, (f, d) => {
      if (!cancelled) task.update(f, d)
    })
      .then(async (bestFn) => {
        const pop = await plannerPopulationAsync(world)
        if (cancelled) return
        task.done('Regional sites planned')
        setPlannerData({ best: bestFn, population: pop })
      })
      .catch((err) => {
        if (!cancelled) loader.fail(err)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const site = useMemo(
    () => (plannerData ? plannerData.best((options.size ?? DEFAULT_CITY.size) as SettlementSize) : null),
    [plannerData, options.size]
  )
  const map = useControls('Map', {
    visible: { value: DEFAULT_PLANNER_MAP.visible },
    mode: { value: DEFAULT_PLANNER_MAP.mode, options: PLANNER_MODES },
    hexResolution: { value: DEFAULT_PLANNER_MAP.hexResolution, min: -1, max: 10, step: 1 },
    settlements: { value: DEFAULT_PLANNER_MAP.settlements },
    networks: { value: DEFAULT_PLANNER_MAP.networks }
  })
  useEffect(() => {
    if (!plannerData || !site) return
    const canvas = document.getElementById('map') as HTMLCanvasElement | null
    if (!canvas) return
    let cancelled = false
    void drawPlannerMapAsync(
      canvas,
      world,
      plannerData.population,
      { ...map, mode: map.mode as PlannerMapOptions['mode'] },
      [site.x, site.z]
    ).catch((err) => {
      if (!cancelled) console.error(err)
    })
    return () => {
      cancelled = true
    }
  }, [plannerData, map.visible, map.mode, map.hexResolution, map.settlements, map.networks, site])

  const [impl, setImpl] = useState<CityImpl | null>(null)
  const [envReady, setEnvReady] = useState(false)
  const [sceneryReady, setSceneryReady] = useState(false)
  const implRef = useRef<CityImpl | null>(null)
  implRef.current = impl
  useEffect(() => {
    setSceneryReady(false)
  }, [site?.x, site?.z, envReady])
  useEffect(() => void Object.assign(window, { city: impl, world }), [impl])

  useHud(() => {
    const s = impl?.stats
    if (!s?.ready || !sceneryReady) return 'generating…'
    const farm = impl!.plan?.farm
    const crops = farm
      ? `\n${farm.fields.length} fields (${[...new Set(farm.fields.map((f) => f.crop))].join(', ')}) · tractor ${farm.vehicleSpots[0]?.working ? 'working' : 'parked'}`
      : ''
    return `threejs-city · <City> (${impl!.plan?.architecture}, ${impl!.plan?.style})\n${s.buildings} buildings (${s.wfcBuildings} WFC${s.blenderBuildings ? `, ${s.blenderBuildings} Blender` : ''}${s.blenderProps ? ` · ${s.blenderProps} Blender props` : ''}) · ${s.roadKm.toFixed(1)} km roads · ${s.bridges} bridges · pop ≈ ${s.population.toLocaleString()}${crops}\n${s.detailed} at full detail · generated in ${s.generationMs.toFixed(0)} ms`
  })

  if (!site) return null

  const r = site.radius
  const y = world.height(site.x, site.z)
  const night = options.facade?.night ?? 0
  const sunAngles = cityGlobeSunAngles(THREE.MathUtils.lerp(15.5, 22.0, night), night)

  return (
    <>
      <DemoWorld
        omit={['trees', 'scatter', 'props', 'vehicles', 'city']}
        world={world}
        night={night}
        sunElevation={sunAngles.elevation}
        sunAzimuth={sunAngles.azimuth}
        exposure={0.85}
        weather={options.weather?.roads}
        terrainWarmupMs={250}
        exclude={(x, z) => isExcludedByCity(implRef.current, world, x, z, false)}
        grass={{
          detail: 'ambient',
          minAltitude: -10_000,
          maxAltitude: 10_000,
          maxDistance: 140,
          tileSize: 25,
          maxBladeHeight: 0.24
        }}
        water={{ prepass: false, riverMaxDistance: Math.min(1800, Math.max(1000, r * 1.8)) }}
        sky={{
          clock: { date: '2026-06-21T15:30:00Z', paused: true },
          shadowDistance: 1200,
          lighting: {
            fog: true,
            fogDensity: 0.00018,
            environment: true,
            environmentIntensity: 0.55,
            environmentThreshold: 2,
            lightDistance: 1200,
            autoExposure: false,
            nightAmbient: 0.18
          },
          skyFog: false
        }}
        target={[site.x, y, site.z]}
        extent={Math.max(180, r * 0.65)}
        onReady={(dw) => setEnvReady(Boolean(dw))}
      >
        {envReady && <CityScenery city={impl} target={[site.x, y, site.z]} onReady={() => setSceneryReady(true)} />}
      </DemoWorld>
      <View position={[site.x + r * 0.9, y + r * 0.7, site.z + r * 1.1]} target={[site.x, y, site.z]} />
      {envReady && (
        <City
          ref={setImpl}
          world={world}
          origin={world.frame.origin}
          progressive
          buildBudget={14}
          {...mergeOptions(siteInput(site), { lod: { simple: 240 }, wfc: { maxBuildings: 14 } }, options)}
          radius={options.radius || r}
        />
      )}
      {envReady && impl && <FarmProps city={impl} />}
    </>
  )
}

const startupLoader = getDemoLoader()
startupLoader.task('planner', 20, 'Sampling regional population…')
startupLoader.task('world', 40, 'Waiting for settlement planner…')
startupLoader.task('trees', 15, 'Preparing urban trees…')
startupLoader.task('city-build', 15, 'Waiting for settlement planner…')
startupLoader.task('city-scenery', 10, 'Preparing rivers & terrain…')

mount(<Scene />, { fov: 50, near: 0.5, far: 350_000 }, { toneMappingExposure: 0.85 })
