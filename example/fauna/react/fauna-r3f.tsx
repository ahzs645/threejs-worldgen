import * as THREE from 'three/webgpu'
import { uniform } from 'three/tsl'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { OrbitControls } from '@react-three/drei'
import { useControls } from 'leva'
import { createSample, type LocalFrame } from 'threejs-biomes'
import { loadBlenderAssets } from 'threejs-city'
import { FISH_SPECIES, Fauna, Fish, FishImpl, type FaunaImpl, type FishImpl as FishInstance } from 'threejs-fauna/react'
import { panels } from '../shared/fauna.panel'
import {
  BLENDER_LIVESTOCK_IDS,
  createCoastalFlora,
  createGallerySeabed,
  createGalleryWaterSurface,
  createMarineSnow,
  createUnderwaterDome,
  createUnderwaterEnvironment,
  findDryLivestockSite,
  mountLivestockHerd,
  type CoastalFloraHandle
} from '../shared/fauna-scene'
import { createGlobeWorld } from '../../shared/globe'
import { getDemoLoader, warmGrassAsync, warmRiversAsync } from '../../shared/loading'
import { DemoWorld, View, mount, useDemoWorld, useHud, useSpec } from '../../shared/r3f-shared'

// threejs-fauna in React Three Fiber. Gallery: a <Fish> per species swimming in place, each species
// editable. River mouth: one <Fauna> (fish schools and bird flocks) streaming around the camera on a
// threejs-biomes world. Every control is a component prop, from the same panel manifest as fauna.ts
// (fauna.panel.ts lists the few options left out, and why); nothing is remounted when it changes.
const spec = panels['threejs-fauna']
const IDS = Object.keys(FISH_SPECIES)
// Each gallery fish's folder starts at its preset's settings (seeds 1, 2, …), as in fauna.ts.
const START = IDS.map((preset, i) => {
  const fish = new FishImpl({ preset, seed: i + 1 })
  const settings = structuredClone(fish.settings)
  fish.dispose()
  return settings
})

/** One gallery fish and its folder. `all` scales its speed and adds to its turn (fauna.ts's "all fish" folder). */
function GalleryFish({
  id,
  i,
  all,
  fishesRef
}: {
  id: string
  i: number
  all: { speed: number; turn: number }
  fishesRef: React.RefObject<(FishInstance | null)[]>
}) {
  const settings = useSpec('Fish', { ...spec.Fish, target: START[i] }, { collapsed: true, folder: `Fish: ${id}` })
  return (
    // Each fish shown about 0.6 m long so small and large species compare by shape.
    <group
      position={[(i % 4) * 0.9 - 1.35, 1.4 - Math.floor(i / 4) * 0.7, 0]}
      rotation-y={Math.PI / 2}
      scale={0.6 / FISH_SPECIES[id].length}
    >
      <Fish
        ref={(inst) => {
          fishesRef.current[i] = inst
        }}
        {...settings}
        preset={id}
        speed={settings.speed * all.speed}
        turn={Math.max(-1, Math.min(1, settings.turn + all.turn))}
      />
    </group>
  )
}

function UnderwaterGalleryEnv({ fishesRef }: { fishesRef: React.RefObject<(FishInstance | null)[]> }) {
  const { gl, scene, camera } = useThree()
  const uTime = useMemo(() => uniform(0), [])
  const dome = useMemo(() => createUnderwaterDome(48, uTime, uniform(1)), [uTime])
  const seabed = useMemo(() => createGallerySeabed(uTime), [uTime])
  const waterSurface = useMemo(() => createGalleryWaterSurface(1.98, uTime), [uTime])
  const snow = useMemo(() => createMarineSnow(320, [7.5, 4.5, 6.5], uTime, uniform(2.55)), [uTime])

  useEffect(() => {
    const renderer = gl as unknown as THREE.WebGPURenderer
    const underwaterEnv = createUnderwaterEnvironment(renderer)
    scene.environment = underwaterEnv.texture
    scene.environmentIntensity = 1.15
    scene.background = new THREE.Color('#093c52')
    scene.fog = new THREE.FogExp2('#0b4861', 0.088)
    return () => {
      scene.environment = null
      scene.background = null
      scene.fog = null
      underwaterEnv.dispose()
    }
  }, [gl, scene])

  useFrame(({ clock, controls }) => {
    const t = clock.elapsedTime
    uTime.value = t
    for (const f of fishesRef.current) f?.uniforms.caustics.value.set(0.32, t)
    const tgt = (controls as { target?: THREE.Vector3 } | null)?.target
    if (camera.position.y < -0.35) {
      camera.position.y = -0.35
      if (tgt) camera.lookAt(tgt)
    } else if (camera.position.y > 1.78) {
      camera.position.y = 1.78
      if (tgt) camera.lookAt(tgt)
    }
    dome.position.copy(camera.position)
  })

  return (
    <>
      <directionalLight
        color="#d8f8ff"
        intensity={3.4}
        position={[2.4, 7.5, 3.6]}
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-bias={-0.0005}
        shadow-normalBias={0.02}
        shadow-camera-left={-3.5}
        shadow-camera-right={3.5}
        shadow-camera-top={3.5}
        shadow-camera-bottom={-3.5}
        shadow-camera-near={1}
        shadow-camera-far={20}
      />
      <hemisphereLight args={['#7ce6f6', '#163a47', 1.15]} />
      <primitive object={dome} />
      <primitive object={seabed} />
      <primitive object={waterSurface} />
      <primitive object={snow} />
      <OrbitControls makeDefault enableDamping target={[0, 0.7, 0]} />
    </>
  )
}

function Gallery() {
  const all = useControls('All fish', { speed: { value: 1, min: 0, max: 4 }, turn: { value: 0, min: -1, max: 1 } })
  const fishesRef = useRef<(FishInstance | null)[]>([])
  useHud(() => `threejs-fauna · <Fish> × ${IDS.length} species, each shown ~0.6 m long\none InstancedMesh each`)
  return (
    <>
      <UnderwaterGalleryEnv fishesRef={fishesRef} />
      {IDS.map((id, i) => (
        <GalleryFish key={id} id={id} i={i} all={all} fishesRef={fishesRef} />
      ))}
      <View position={[0, 0.7, 3.4]} target={[0, 0.7, 0]} />
    </>
  )
}

// A river mouth in seed 26 on the north-pole globe; render space is centred on the local tangent origin.
const world = createGlobeWorld({ seed: 26 })
const CENTER: [number, number] = [0, 0]
const ORIGIN = world.frame.origin
const s = createSample(8)

/** Dry-bank pasture herd featuring all 6 Blender livestock GLBs. */
function BlenderLivestock({ frame, seaLevel }: { frame: LocalFrame; seaLevel: number }) {
  const ref = useRef<THREE.Group>(null)
  useEffect(() => {
    let cancelled = false
    void loadBlenderAssets(BLENDER_LIVESTOCK_IDS, { fallback: false })
      .catch(() => new Map())
      .then((templates) => {
        const group = ref.current
        if (cancelled || !group) return
        mountLivestockHerd(group, templates, frame, seaLevel)
        Object.assign(window, { livestockGroup: group })
      })
    return () => {
      cancelled = true
      ref.current?.clear()
    }
  }, [frame, seaLevel])
  return <group ref={ref} name="BlenderLivestock" />
}

function CoastalFlora({
  livestockCenter,
  onReady
}: {
  livestockCenter: [number, number] | null
  onReady: (ready: boolean) => void
}) {
  const demoWorld = useDemoWorld()
  const { gl, scene, camera } = useThree()
  useEffect(() => {
    if (!demoWorld) return
    onReady(false)
    let cancelled = false
    let raf = 0
    let handle: CoastalFloraHandle | null = null
    const floraTask = getDemoLoader().task('coastal-flora', 20, 'Growing coastal vegetation…')
    void createCoastalFlora({
      world,
      frame: world.frame,
      origin: ORIGIN,
      camera,
      scene: scene as unknown as THREE.Scene,
      renderer: gl as unknown as THREE.WebGPURenderer,
      sun: demoWorld.sun,
      livestockCenter,
      cameraPoints: [[-28, 48]],
      onProgress: (f, d) => {
        if (!cancelled) floraTask.update(f * 0.7, d)
      }
    }).then(async (flora) => {
      if (cancelled) {
        flora.dispose()
        return
      }
      handle = flora
      flora.setOrigin(ORIGIN)
      await warmGrassAsync(flora.grass, 180, (f, d) => {
        if (!cancelled) floraTask.update(0.7 + f * 0.15, d)
      })
      if (cancelled) return
      flora.scatter.update(14)
      demoWorld.rivers?.set({ absorption: [0.58, 0.24, 0.15], scatterColor: '#134248' })
      await warmRiversAsync(demoWorld.rivers, 220, (f, d) => {
        if (!cancelled) floraTask.update(0.85 + f * 0.15, d)
      })
      if (cancelled) return
      floraTask.done('Coastal habitat ready')
      let settle = 0
      const finish = () => {
        if (cancelled) return
        if (++settle >= 30) onReady(true)
        else raf = requestAnimationFrame(finish)
      }
      raf = requestAnimationFrame(finish)
    })
    return () => {
      cancelled = true
      cancelAnimationFrame(raf)
      handle?.dispose()
    }
  }, [demoWorld, gl, scene, camera, livestockCenter?.[0], livestockCenter?.[1], onReady])
  return null
}

function RiverMouth() {
  const { camera, controls } = useThree() as unknown as {
    camera: import('three/webgpu').Camera
    controls: { target: { x: number; z: number } } | null
  }
  const [fauna, setFauna] = useState<FaunaImpl | null>(null)
  const [floraReady, setFloraReady] = useState(false)
  const livestockCenter = useMemo(() => findDryLivestockSite(world.frame, world.options.seaLevel), [])
  const { fishOn, birdsOn } = useControls('Fauna', {
    fishOn: { value: true, label: 'fish' },
    birdsOn: { value: true, label: 'birds' }
  })
  // Each layer's seed and states are in its own folder (Fauna's shared ones are just those).
  const fish = useSpec('FishSchools', spec.FishSchools, { collapsed: true })
  const birds = useSpec('BirdFlocks', spec.BirdFlocks, { collapsed: true })
  useEffect(() => void Object.assign(window, { fauna }), [fauna]) // for the console
  useHud(() => {
    const t = controls?.target ?? { x: 0, z: 0 }
    world.frame.sample(CENTER[0] + t.x, CENTER[1] + t.z, s, 1)
    const f = fauna?.layers.fish?.stats,
      b = fauna?.layers.birds?.stats
    if (!floraReady) return 'loading coastal flora…'
    return [
      'threejs-fauna · <Fauna> (fish schools + bird flocks)',
      `fish: ${f?.animals ?? 0} in ${f?.groups ?? 0} schools · ${f?.pending ?? 0} tiles pending`,
      `birds: ${b?.animals ?? 0} in ${b?.groups ?? 0} flocks`,
      `target: ${s.waterLevel === s.waterLevel ? `${(s.waterLevel - s.elevation).toFixed(1)} m of ${s.river > 0.25 ? 'river' : 'sea'} water` : 'dry'} · ${s.temperature.toFixed(1)} °C`
    ].join('\n')
  })
  return (
    <>
      <DemoWorld
        omit={['trees', 'scatter', 'grass', 'props', 'vehicles']}
        world={world}
        extent={2000}
        water={{ prepass: true, riverMaxDistance: 2000 }}
        terrain={{
          buildBudget: 12,
          jobsPerWorker: 4,
          castShadow: false,
          receiveShadow: true,
          material: { detail: 1.2, detailScale: 1.5, bump: 1.4, detailDistance: 260 }
        }}
        sunElevation={36}
        sunAzimuth={145}
        exposure={1.05}
        sky={{ fogDensity: 0.00045 }}
      >
        <CoastalFlora livestockCenter={livestockCenter} onReady={setFloraReady} />
      </DemoWorld>
      <Fauna
        ref={setFauna}
        world={world}
        origin={ORIGIN}
        predators={[{ object: camera, radius: 3 }]}
        fish={fishOn && fish}
        birds={birdsOn && birds}
      />
      <BlenderLivestock frame={world.frame} seaLevel={world.options.seaLevel} />
      <View position={[-28, 20, 48]} target={[25, 0.4, 0]} />
    </>
  )
}

const defaultView = new URLSearchParams(location.search).has('world') ? 'river mouth' : 'gallery'
function Scene() {
  const { view } = useControls('Scene', { view: { value: defaultView, options: ['gallery', 'river mouth'] } })
  return view === 'gallery' ? <Gallery /> : <RiverMouth />
}

mount(<Scene />, { fov: 50, near: 0.1, far: 350_000 })
