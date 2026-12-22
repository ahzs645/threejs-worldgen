import * as THREE from 'three/webgpu'
import { float } from 'three/tsl'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { button, useControls } from 'leva'
import { cloneBlenderTemplate, loadBlenderAssets } from 'threejs-city'
import { applyDamage } from 'threejs-weathering'
import { createGlobeWorld } from '../../shared/globe'
import {
  PROP_KIND_IDS,
  Props,
  ROAD_PART,
  RoadPath,
  type DecorateOptions,
  type PropPlacement,
  type PropsImpl,
  type RoadPathImpl,
  type RoadPathProps
} from 'threejs-props/react'
import { panels } from '../shared/props.panel'
import { getDemoLoader } from '../../shared/loading'
import { DemoWorld, View, mount, useDemoWorld, useHud, useSpec, type V3 } from '../../shared/r3f-shared'
import {
  BLENDER_PROP_IDS,
  C,
  G,
  avenue,
  buildPropsScenePlan,
  createDirtJunctionApron,
  createJunctionCornerSidewalks,
  createMaterialStateUniforms,
  createPropsFoliage,
  createPropsLandscape,
  createPropsTerrainMesh,
  createStreetLampPool,
  dirtPts,
  eastCtrl,
  jx,
  jz,
  northPts,
  rural,
  setMaterialStateUniforms,
  setTreeEnvironment,
  southPts,
  street,
  westPts,
  type PropsFoliageHandle
} from '../shared/props-scene'

// threejs-props in React Three Fiber: one <Props> (every prop, instanced) and a <RoadPath> per road on a
// threejs-biomes world: a gallery of every kind and variant, a decorated town junction, a rural gravel
// road with mailboxes and a power line, and a pylon line. Every control is a component prop, from the same
// panel manifest as props.ts (props.panel.ts lists the few options left out, and why).
const spec = panels['threejs-props']
const world = createGlobeWorld({ seed: 7 })
const landscape = createPropsLandscape(world)
const { H, urbanH, juncGround } = landscape
const plan = buildPropsScenePlan(world, landscape)
const { ruralWell, placementsFor } = plan

const town: RoadPathProps[] = [
  {
    offset: 0.059,
    part: float(ROAD_PART.junction),
    points: [
      [C[0] - (jx + 0.08), C[1]],
      [C[0] + (jx + 0.08), C[1]]
    ],
    width: (jz + 0.08) * 2,
    verge: 0,
    surface: { centreLine: 'none', edgeLines: false, laneLines: false }
  },
  {
    points: westPts,
    ...avenue,
    surface: { lanes: 2, centreLine: 'double', crosswalk: true, stopBar: true }
  },
  {
    points: eastCtrl,
    ...avenue,
    surface: { lanes: 2, centreLine: 'double', crosswalk: true, stopBar: true }
  },
  {
    points: northPts,
    ...street,
    surface: { centreLine: 'dashed', crosswalk: true, stopBar: true }
  },
  {
    points: southPts,
    ...street,
    surface: { centreLine: 'dashed', wear: 0.8, cracks: 0.7, crosswalk: true, stopBar: true }
  }
]
const country: RoadPathProps[] = [
  {
    offset: 0.09,
    verge: 1.5,
    points: rural,
    width: 5,
    surface: { surface: 'gravel', centreLine: 'none', edgeLines: false }
  },
  {
    offset: 0.09,
    verge: 1.4,
    points: dirtPts,
    width: 3.2,
    surface: { surface: 'dirt', width: 3.2, centreLine: 'none', edgeLines: false }
  }
]

/** The leaves of `values` that differ from `base`, nested: what the panel changed (props.ts sends only those, too). */
function changed(values: Record<string, any>, base: Record<string, any> = {}): Record<string, any> {
  const out: Record<string, any> = {}
  for (const [k, v] of Object.entries(values)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const inner = changed(v, base[k])
      if (Object.keys(inner).length) out[k] = inner
    } else if (v !== base[k]) out[k] = v
  }
  return out
}

const spots: Record<string, [V3, V3]> = {
  street: [
    [C[0] + 18, H(C[0], C[1]) + 9.5, C[1] + 22],
    [C[0] + 2, H(C[0], C[1]) + 2.2, C[1] - 2]
  ],
  gallery: [
    [G[0] + 13, H(G[0] + 13, G[1] + 101) + 4.2, G[1] + 101],
    [G[0] + 8, H(G[0] + 8, G[1] + 85) + 1.4, G[1] + 85]
  ],
  rural: [
    [C[0] + 300, H(C[0] + 300, C[1] + 34) + 8.5, C[1] + 34],
    [C[0] + 328, H(C[0] + 328, C[1] + 9) + 1.8, C[1] + 9]
  ],
  pylons: [
    [C[0] - 10, H(C[0] - 10, C[1] + 320) + 22, C[1] + 320],
    [C[0] + 25, H(C[0] + 25, C[1] + 375) + 15, C[1] + 375]
  ]
}

/** Front gallery showcase row of the 12 Blender props, clutter, farm structures, and crops. */
function BlenderPropsRow() {
  const ref = useRef<THREE.Group>(null)
  useEffect(() => {
    let cancelled = false
    void loadBlenderAssets(BLENDER_PROP_IDS, { fallback: false }).then((templates) => {
      const group = ref.current
      if (cancelled || !group) return
      group.clear()
      BLENDER_PROP_IDS.forEach((id, i) => {
        const tpl = templates.get(id)
        if (!tpl) return
        const x = G[0] + i * 7.5
        const z = G[1] - 12
        const inst = cloneBlenderTemplate(tpl)
        inst.position.set(x, H(x, z), z)
        group.add(inst)
      })
    })
    return () => {
      cancelled = true
      ref.current?.clear()
    }
  }, [])
  return <group ref={ref} name="BlenderPropsShowcase" />
}

/** Weathered terrain mesh, ambient grass, Plains/Utah verge scatter, junction corners, dirt apron, and night lamp pools. */
function PropsBackdrop({
  propsImpl,
  initialPlacements,
  westRoad,
  gravelRoad,
  dirtRoad,
  states,
  night,
  target,
  onFoliageReady
}: {
  propsImpl: PropsImpl | null
  initialPlacements: PropPlacement[]
  westRoad: RoadPathImpl | null
  gravelRoad: RoadPathImpl | null
  dirtRoad: RoadPathImpl | null
  states: { wetness: number; snow: number; burn: number; damage: number }
  night: number
  target: V3
  onFoliageReady: () => void
}) {
  const { gl, scene, camera } = useThree()
  const demoWorld = useDemoWorld()
  const terrainStates = useMemo(() => createMaterialStateUniforms(), [])
  const terrainMesh = useMemo(() => createPropsTerrainMesh(landscape, terrainStates), [terrainStates])
  const foliageRef = useRef<PropsFoliageHandle | null>(null)
  const targetVec = useMemo(() => new THREE.Vector3(), [])

  useEffect(() => {
    return () => {
      terrainMesh.geometry.dispose()
      ;(terrainMesh.material as THREE.Material).dispose()
    }
  }, [terrainMesh])

  const cornerMesh = useMemo(
    () => (westRoad ? createJunctionCornerSidewalks(juncGround, westRoad.surface.material) : null),
    [westRoad]
  )
  useEffect(() => {
    return () => cornerMesh?.geometry.dispose()
  }, [cornerMesh])

  const [apronMesh, setApronMesh] = useState<THREE.Mesh | null>(null)
  const apronReadyRef = useRef(false)
  useEffect(() => {
    apronReadyRef.current = false
    setApronMesh((prev) => {
      prev?.geometry.dispose()
      return null
    })
  }, [gravelRoad, dirtRoad])
  useEffect(() => () => apronMesh?.geometry.dispose(), [apronMesh])

  useEffect(() => {
    const sky = demoWorld?.sky
    if (!sky) return
    sky.set({ lighting: { environmentIntensity: 0.06 + 0.34 * (1 - night) } })
    sky.update(0)
  }, [demoWorld, night])

  useEffect(() => {
    setMaterialStateUniforms(terrainStates, states)
    foliageRef.current?.syncWeather(states, demoWorld?.sky?.sun ?? null)
  }, [terrainStates, demoWorld, states.wetness, states.snow, states.burn, states.damage])

  useEffect(() => {
    if (!demoWorld) return
    let cancelled = false
    let handle: PropsFoliageHandle | null = null
    const loader = getDemoLoader()
    const foliageTask = loader.task('foliage', 40, 'Building roadside grass & trees…')
    void createPropsFoliage({
      world,
      landscape,
      ruralWell,
      renderer: gl as unknown as THREE.WebGPURenderer,
      scene,
      camera,
      sun: demoWorld.sky?.sun ?? null,
      initialPlacements,
      impostors: false,
      onProgress: (f, d) => {
        if (!cancelled) foliageTask.update(f, d)
      }
    })
      .then((h) => {
        if (cancelled) {
          h.dispose()
          return
        }
        handle = h
        foliageRef.current = h
        h.syncWeather(states, demoWorld.sky?.sun ?? null)
        h.update(true)
        foliageTask.done('Foliage ready')
        onFoliageReady()
      })
      .catch((err) => {
        if (!cancelled) loader.fail(err)
      })
    return () => {
      cancelled = true
      foliageRef.current = null
      handle?.dispose()
    }
  }, [demoWorld, gl, scene, camera])

  const lampPool = useMemo(() => createStreetLampPool(scene, []), [scene])
  useEffect(() => () => lampPool.dispose(), [lampPool])
  useEffect(() => {
    if (!propsImpl) return
    foliageRef.current?.rebuildPropCells(propsImpl.options.placements)
    lampPool.rebuild(propsImpl.options.placements)
  }, [lampPool, propsImpl, propsImpl?.options.placements])

  useFrame(() => {
    if (!apronReadyRef.current && gravelRoad && dirtRoad) {
      const gCount = gravelRoad.object.geometry.attributes.position?.count ?? 0
      const dCount = dirtRoad.object.geometry.attributes.position?.count ?? 0
      if (gCount > 0 && dCount > 0) {
        apronReadyRef.current = true
        setApronMesh(createDirtJunctionApron(H, gravelRoad.object, dirtRoad.object, dirtRoad.surface.material))
      }
    }
    const sun = demoWorld?.sky?.sun ?? null
    setTreeEnvironment({ sun, ...states })
    foliageRef.current?.update()
    if (propsImpl) {
      targetVec.set(target[0], target[1], target[2])
      const activeNight = Math.max(night, demoWorld?.sky?.night ?? 0)
      lampPool.update(activeNight, propsImpl.states.attribute, states, camera, targetVec)
    }
  })

  return (
    <>
      <primitive object={terrainMesh} />
      {cornerMesh && <primitive object={cornerMesh} />}
      {apronMesh && <primitive object={apronMesh} />}
    </>
  )
}

function Scene() {
  const [props, setProps] = useState<PropsImpl | null>(null)
  const [foliageReady, setFoliageReady] = useState(false)
  const [westRoad, setWestRoad] = useState<RoadPathImpl | null>(null)
  const [gravelRoad, setGravelRoad] = useState<RoadPathImpl | null>(null)
  const [dirtRoad, setDirtRoad] = useState<RoadPathImpl | null>(null)
  const { view, night, ...states } = useControls('Weather & view', {
    view: { value: 'street', options: Object.keys(spots) },
    wetness: { value: 0, min: 0, max: 1, step: 0.01 },
    snow: { value: 0, min: 0, max: 1, step: 0.01 },
    burn: { value: 0, min: 0, max: 1, step: 0.01 },
    damage: { value: 0, min: 0, max: 1, step: 0.01 },
    night: { value: 0, min: 0, max: 1, step: 0.01 }
  })
  const hit = (x: number, z: number, r: number, amount: number, channel?: 'burn' | 'wetness') =>
    props && applyDamage({ instances: props.states, positions: props.positions }, x, z, r, amount, channel)
  useControls(
    'Events',
    {
      'storm hits the rural road': button(() => hit(C[0] + 330, C[1] + 10, 90, 0.9)),
      'fire at the junction': button(() => hit(C[0] + 20, C[1] - 20, 35, 1, 'burn')),
      'flood the gallery': button(() => hit(G[0] + 30, G[1] + 40, 60, 1, 'wetness')),
      'clear per-prop states': button(() => props?.states.setAll({ wetness: 0, snow: 0, burn: 0, damage: 0 }))
    },
    [props]
  )
  const settings = useSpec('Props', spec.Props)
  const avenueLook = changed(
    useSpec('RoadSurface (avenue)', spec['RoadSurface (avenue)']),
    spec['RoadSurface (avenue)'].target
  )
  const dirt = useSpec('RoadSurface (dirt lane)', spec['RoadSurface (dirt lane)'])
  const decorate = useSpec('decorateRoads', spec.decorateRoads) as DecorateOptions
  const decorateKey = JSON.stringify(decorate)
  const placements = useMemo(() => placementsFor(decorate), [decorateKey])

  useEffect(() => void Object.assign(window, { props, world }), [props])
  useHud(() => {
    if (!props || !foliageReady) return 'loading…'
    const counts = new Map<string, number>()
    for (const p of props.options.placements) counts.set(p.kind, (counts.get(p.kind) ?? 0) + 1)
    let instances = 0
    for (const m of props.meshes.values()) instances += m.count
    return `threejs-props · <Props> + <RoadPath>\n${props.count} props · ${props.meshes.size} instanced meshes · ${instances} instances\n${[...counts].map(([k, n]) => `${k} ${n}`).join(' · ')}`
  })

  const [position, target] = spots[view]
  return (
    <>
      <DemoWorld
        omit={['terrain', 'props', 'water', 'grass', 'trees', 'scatter', 'vehicles']}
        world={world}
        night={night}
        sunElevation={34}
        sunAzimuth={140}
        weather={states}
        target={target}
        extent={90}
        exposure={1}
        sky={{
          shadowDistance: 220,
          clock: { date: '2026-06-21T15:30:00Z', paused: true },
          lighting: {
            shadows: true,
            lightDistance: 220,
            environmentIntensity: 0.4,
            environmentFacesPerFrame: 6,
            fogDensity: 0.00045,
            autoExposure: false
          },
          skyFog: true
        }}
      >
        <PropsBackdrop
          propsImpl={props}
          initialPlacements={placements}
          westRoad={westRoad}
          gravelRoad={gravelRoad}
          dirtRoad={dirtRoad}
          states={states}
          night={night}
          target={target}
          onFoliageReady={() => setFoliageReady(true)}
        />
      </DemoWorld>
      <Props ref={setProps} placements={placements} {...settings} states={states} night={night} />
      <BlenderPropsRow />
      {town.map((road, i) => (
        <RoadPath
          key={i}
          ref={i === 1 ? setWestRoad : undefined}
          height={urbanH}
          {...road}
          surface={{ ...road.surface, ...avenueLook, states }}
        />
      ))}
      {country.map((road, i) => (
        <RoadPath
          key={i}
          ref={i === 0 ? setGravelRoad : setDirtRoad}
          height={H}
          {...road}
          surface={{ ...road.surface, ...(i === 1 ? dirt : {}), states }}
        />
      ))}
      <View position={position} target={target} />
    </>
  )
}

const startupLoader = getDemoLoader()
startupLoader.task('world', 60, 'Initializing terrain, sky & roads…')
startupLoader.task('foliage', 40, 'Waiting to build roadside grass & trees…')

mount(<Scene />, { fov: 50, near: 0.3, far: 6000 }, { toneMapping: THREE.AgXToneMapping, toneMappingExposure: 1 })
