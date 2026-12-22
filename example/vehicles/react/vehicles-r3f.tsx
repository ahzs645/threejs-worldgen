import * as THREE from 'three/webgpu'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { useControls } from 'leva'
import { RoadGraph, cloneBlenderTemplate, loadBlenderAssets } from 'threejs-city'
import { createContactShadowDecal } from 'threejs-sky'
import {
  DEFAULT_EXHAUST,
  DEFAULT_FLEET,
  DEFAULT_VEHICLE,
  Exhaust,
  Fleet,
  VEHICLE_KINDS,
  VEHICLE_TYPES,
  Vehicle,
  defaultParams,
  fieldRoute,
  type FleetGroup,
  type FleetImpl,
  type VehicleImpl,
  type VehicleType
} from 'threejs-vehicles/react'
import { StateLook, createMaterialStateUniforms } from 'threejs-weathering'
import type { Choices, Ranges } from '../../shared/leva-options'
import { DemoWorld, View, mount, useDemoWorld, useHud, useOptions, type V3 } from '../../shared/r3f-shared'
import {
  FIELD,
  GALLERY_BAYS,
  GALLERY_ROWS,
  JUNCTION,
  SMOKE,
  createPlinthMaterials,
  createStudioTarmac,
  fieldMesh,
  isGallerySurfaceExcluded,
  junctionLoop,
  junctionMesh,
  pullAway,
  rowPosition,
  skyEnvironment,
  smokeGroups,
  smokeMesh
} from '../shared/vehicles-rows'

// threejs-vehicles in React Three Fiber. Gallery: a <Vehicle> per type on real-scale bays & scale-model
// plinths, plus the real-scale rows (cars, pickups, trucks, tractors) and Blender RVs on a studio tarmac
// apron surrounded by Plains/Utah outskirts scrub & ambient grass. Traffic: one <Fleet> on a threejs-city
// RoadGraph street grid, with planes overhead and a rocket launch.
const { type: _t, params: _p, tint: _c, heading: _h, ...SHARED } = { ...DEFAULT_VEHICLE, speed: 6 }

const defs = VEHICLE_TYPES.flatMap((type) =>
  Object.entries(VEHICLE_KINDS[type].params).map(([k, d]) => [`${type}/${k}`, d] as const)
)
const PARAM_CONTROLS = {
  ranges: Object.fromEntries(
    defs.flatMap(([k, d]) => (d.type === 'number' ? [[k, [d.min, d.max, d.step ?? 0.01]]] : []))
  ) as Ranges,
  choices: Object.fromEntries(defs.flatMap(([k, d]) => (d.type === 'choice' ? [[k, d.options]] : []))) as Choices
}

/** One vehicle on its real-scale bay or scale-model plinth matching `vehicles.ts`. */
function Exhibit({
  type,
  index,
  turntable,
  settings,
  plinthMat,
  plinthTrimMat
}: {
  type: VehicleType
  index: number
  turntable: boolean
  settings: Record<string, any>
  plinthMat: THREE.MeshStandardNodeMaterial
  plinthTrimMat: THREE.MeshStandardNodeMaterial
}) {
  const pivot = useRef<THREE.Group>(null)
  const holder = useRef<THREE.Group>(null)
  const [vehicle, setVehicle] = useState<VehicleImpl | null>(null)
  const bay = GALLERY_BAYS[type]
  const plinthH = bay.plinthRadius ? 0.22 : 0

  useEffect(() => {
    if (!vehicle) return
    vehicle.fleet.set({ wakes: false })
    vehicle.object.scale.setScalar(bay.scale)
    vehicle.update(0)
    const box = new THREE.Box3().setFromObject(vehicle.object)
    const center = box.getCenter(new THREE.Vector3())
    vehicle.object.position.set(-center.x, plinthH - box.min.y, -center.z)
  })

  const shadowDecal = useMemo(() => {
    if (bay.plinthRadius) {
      const span = (bay.plinthRadius - 0.18) * 1.9
      return createContactShadowDecal({
        width: Math.min(span, 5.2),
        depth: Math.min(span, 7.6),
        opacity: 0.46,
        softness: 0.56,
        yOffset: plinthH + 0.009
      })
    }
    return createContactShadowDecal({ width: 3.4, depth: 5.8, opacity: 0.52, softness: 0.58, yOffset: 0.012 })
  }, [bay.plinthRadius, plinthH])

  const plinthShadow = useMemo(
    () =>
      bay.plinthRadius
        ? createContactShadowDecal({
            width: (bay.plinthRadius + 0.35) * 2.15,
            depth: (bay.plinthRadius + 0.35) * 2.15,
            opacity: 0.44,
            softness: 0.48,
            yOffset: 0.012
          })
        : null,
    [bay.plinthRadius]
  )

  useFrame((_, dt) => void (turntable && pivot.current && (pivot.current.rotation.y += dt * 0.3)))

  return (
    <group ref={pivot} position={[bay.x, 0, bay.z]}>
      {bay.plinthRadius && (
        <>
          <mesh position={[0, plinthH / 2, 0]} castShadow receiveShadow material={plinthMat}>
            <cylinderGeometry args={[bay.plinthRadius, bay.plinthRadius + 0.25, plinthH, 32]} />
          </mesh>
          <mesh position={[0, plinthH + 0.004, 0]} rotation-x={-Math.PI / 2} material={plinthTrimMat}>
            <ringGeometry args={[bay.plinthRadius - 0.14, bay.plinthRadius - 0.02, 48]} />
          </mesh>
          {plinthShadow && <primitive object={plinthShadow} />}
        </>
      )}
      <group ref={holder} rotation-y={bay.yaw ?? 0}>
        <primitive object={shadowDecal} />
        <Vehicle ref={setVehicle} type={type} seed={index + 1} {...settings} />
      </group>
    </group>
  )
}

/** Real-scale gallery row item with water wakes suppressed on the concrete apron. */
function RowExhibit({
  position,
  type,
  seed,
  params,
  settings
}: {
  position: [number, number, number]
  type: VehicleType
  seed: number
  params: Record<string, any>
  settings: Record<string, any>
}) {
  const [vehicle, setVehicle] = useState<VehicleImpl | null>(null)
  useEffect(() => {
    if (!vehicle) return
    vehicle.fleet.set({ wakes: false })
    vehicle.fleet.object.traverse((o) => {
      if (o instanceof THREE.InstancedMesh) o.castShadow = o.receiveShadow = true
    })
  })
  return (
    <group position={position}>
      <Vehicle ref={setVehicle} type={type} seed={seed} {...settings} params={params} />
    </group>
  )
}

/** Reflections for paint, glass and metal: the sky gradient as the scene environment. */
function SkyEnvironment() {
  const { gl, scene } = useThree()
  useEffect(() => skyEnvironment(gl as unknown as THREE.WebGPURenderer, scene), [gl, scene])
  return null
}

/** Keeps DemoWorld outskirts scatter & ambient grass updated immediately after camera/frame updates. */
function OutskirtsSync() {
  const demoWorld = useDemoWorld()
  useEffect(() => {
    if (!demoWorld) return
    demoWorld.scatter?.update(14)
    demoWorld.grass?.update(14)
  }, [demoWorld])
  return null
}

const BLENDER_RV_IDS = ['rv-motorhome-sand', 'rv-motorhome-white', 'rv-travel-trailer', 'rv-aluminium-caravan'] as const

/** Back-row showcase of the 4 Blender RV/camper GLBs on the studio apron with grounded contact shadows. */
function BlenderRvRow() {
  const ref = useRef<THREE.Group>(null)
  useEffect(() => {
    let cancelled = false
    void loadBlenderAssets(BLENDER_RV_IDS, { fallback: false }).then((templates) => {
      const group = ref.current
      if (cancelled || !group) return
      group.clear()
      BLENDER_RV_IDS.forEach((id, i) => {
        const tpl = templates.get(id)
        if (!tpl) return
        const inst = cloneBlenderTemplate(tpl)
        inst.position.set(-24 + i * 16, 0, -46)
        group.add(inst)
        const rvBox = new THREE.Box3().setFromObject(inst)
        const rvSize = rvBox.getSize(new THREE.Vector3())
        const rvCenter = rvBox.getCenter(new THREE.Vector3())
        const rvShadow = createContactShadowDecal({
          width: Math.max(1.2, rvSize.x * 1.14),
          depth: Math.max(2.0, rvSize.z * 1.1),
          opacity: 0.5,
          softness: 0.56,
          yOffset: 0.012
        })
        rvShadow.position.set(rvCenter.x, 0.012, rvCenter.z)
        group.add(rvShadow)
      })
    })
    return () => {
      cancelled = true
      ref.current?.clear()
    }
  }, [])
  return <group ref={ref} name="BlenderRVs" />
}

function Gallery({ night }: { night: number }) {
  const { turntable, frame } = useControls('Gallery', {
    turntable: true,
    frame: {
      value: 'all types',
      options: ['all types', ...GALLERY_ROWS.map((r) => r.name), 'junction', 'field', 'smoke']
    }
  })
  const [smokeFleet, setSmokeFleet] = useState<FleetImpl | null>(null)
  const smoke = useMemo(() => ({ mesh: smokeMesh(), groups: smokeGroups() }), [])
  const air = useOptions(
    'Exhaust (smoke scene)',
    { ...DEFAULT_EXHAUST, temperature: -4, humidity: 0.85 },
    {
      ranges: {
        capacity: [1000, 50000, 100],
        maxDistance: [50, 2000, 10],
        maxVents: [8, 1024, 1],
        temperature: [-30, 40, 0.5],
        humidity: [0, 1],
        intensity: [0, 4],
        wind: [-10, 10, 0.1],
        life: [0.5, 15, 0.1],
        rate: [0, 200, 1],
        size: [0.05, 4],
        opacity: [0, 1],
        tint: [0, 1],
        heat: [0, 3],
        speed: [0, 20, 0.1]
      },
      arrays: true
    },
    true
  )
  useFrame(() => void (smokeFleet && pullAway(smokeFleet)))
  const field = useMemo(
    () => ({
      mesh: fieldMesh(),
      groups: [
        {
          type: 'tractor',
          count: 1,
          params: { family: 'green', implement: 'seeder' },
          speed: [3.5, 3.5],
          route: fieldRoute(FIELD.center, FIELD.rows, FIELD.spacing, FIELD.length)
        }
      ] as FleetGroup[]
    }),
    []
  )
  const junction = useMemo(
    () => ({
      mesh: junctionMesh(),
      groups: [
        {
          type: 'truck',
          count: 1,
          params: { trailers: 3, trailer: 'mixed', cab: 'conventional', sleeper: true },
          speed: [9, 9],
          route: { kind: 'path', points: junctionLoop().points, closed: true, smooth: 1 }
        }
      ] as FleetGroup[]
    }),
    []
  )
  const view = useMemo(() => {
    if (frame === 'smoke')
      return {
        position: [SMOKE.center[0] + 70, 32, SMOKE.center[2] - 95] as V3,
        target: [SMOKE.center[0], 4, SMOKE.center[2] - 20] as V3
      }
    if (frame === 'field')
      return {
        position: [FIELD.center[0] + 40, 30, FIELD.center[2] - 55] as V3,
        target: [FIELD.center[0], 0, FIELD.center[2] - 10] as V3
      }
    if (frame === 'junction')
      return {
        position: [JUNCTION.min[0] - 45, 38, JUNCTION.min[1] - 40] as V3,
        target: [JUNCTION.min[0] + 25, 0, JUNCTION.min[1] + 25] as V3
      }
    const r = GALLERY_ROWS.findIndex((row) => row.name === frame)
    if (r < 0) return { position: [8, 26, 36] as V3, target: [8, 2, -15] as V3 }
    const [x0, z] = rowPosition(r, 0),
      [x1] = rowPosition(r, GALLERY_ROWS[r].items.length - 1)
    return {
      position: [(x0 + x1) / 2 + 4, 6, z + Math.abs(x1 - x0) * 0.9 + 6] as V3,
      target: [(x0 + x1) / 2, 0.8, z] as V3
    }
  }, [frame])
  const shared = useOptions('All vehicles', SHARED, {
    ranges: {
      speed: [0, 30],
      lights: [0, 1],
      crumple: [0, 0.5],
      period: [20, 300, 1],
      seed: [1, 100, 1],
      wetness: [0, 1],
      snow: [0, 1],
      burn: [0, 1],
      damage: [0, 1],
      heat: [0, 1]
    }
  })
  const perType = useOptions(
    'Per type',
    Object.fromEntries(
      VEHICLE_TYPES.map((type) => [
        type,
        { ...defaultParams(type), ...(type === 'train' ? { wagons: 2 } : {}), tint: '' }
      ])
    ),
    PARAM_CONTROLS,
    true
  )

  const galleryLook = useMemo(() => new StateLook(), [])
  const galleryWeather = useMemo(() => createMaterialStateUniforms(), [])
  const tarmac = useMemo(() => createStudioTarmac(galleryWeather, galleryLook), [galleryWeather, galleryLook])
  const { plinthMat, plinthTrimMat } = useMemo(() => createPlinthMaterials(), [])

  useEffect(() => {
    galleryWeather.wetness.value = shared.wetness ?? 0
    galleryWeather.snow.value = shared.snow ?? 0
    galleryWeather.burn.value = shared.burn ?? 0
    galleryWeather.damage.value = shared.damage ?? 0
  }, [galleryWeather, shared.wetness, shared.snow, shared.burn, shared.damage])

  useEffect(() => {
    return () => {
      tarmac.geometry.dispose()
      ;(tarmac.material as THREE.Material).dispose()
      plinthMat.dispose()
      plinthTrimMat.dispose()
    }
  }, [tarmac, plinthMat, plinthTrimMat])

  useHud(
    () =>
      `threejs-vehicles · <Vehicle> × ${VEHICLE_TYPES.length}, each at ~9 m for comparison\none InstancedMesh per part (body, wheels, fans, stages), one material`
  )
  return (
    <>
      <DemoWorld
        omit={['vehicles', 'props', 'water']}
        flatPad={{ radius: 580, falloff: 260, elevation: -0.65 }}
        clearRadius={0}
        exclude={(x, z) => isGallerySurfaceExcluded(x, z, false)}
        grass={{
          detail: 'ambient',
          minAltitude: -10_000,
          maxAltitude: 10_000,
          maxDistance: 240,
          tileSize: 25,
          maxBladeHeight: 0.26
        }}
        night={night}
        sunElevation={32}
        sunAzimuth={52}
        target={[8, 2, -15]}
        extent={190}
        sky={{
          shadowDistance: 350,
          clock: { date: '2026-06-21T14:30:00Z', paused: true },
          lighting: {
            shadows: true,
            lightDistance: 350,
            environmentIntensity: 0.65,
            environmentFacesPerFrame: 6,
            fogDensity: 0.00018,
            autoExposure: false
          },
          skyFog: true
        }}
      >
        <OutskirtsSync />
      </DemoWorld>
      <SkyEnvironment />
      <primitive object={junction.mesh} />
      <Fleet seed={4} groups={junction.groups} lights={night} />
      <primitive object={field.mesh} />
      <Fleet seed={2} groups={field.groups} lights={night} />
      <primitive object={smoke.mesh} />
      <Fleet ref={setSmokeFleet} seed={3} groups={smoke.groups} lights={night} />
      {smokeFleet && <Exhaust fleet={smokeFleet} {...air} />}
      <primitive object={tarmac} />
      {GALLERY_ROWS.flatMap((row, r) =>
        row.items.map((item, i) => {
          const [x, z] = rowPosition(r, i)
          return (
            <RowExhibit
              key={`${row.name}-${i}`}
              position={[x, 0, z]}
              type={item.type}
              seed={11 + r * 17 + i}
              params={item.params}
              settings={{ ...shared, lights: Math.max(shared.lights, night) }}
            />
          )
        })
      )}
      {VEHICLE_TYPES.map((type, i) => {
        const { tint, ...params } = perType[type] ?? {}
        return (
          <Exhibit
            key={type}
            type={type}
            index={i}
            turntable={turntable}
            settings={{ ...shared, params, tint, lights: Math.max(shared.lights, night) }}
            plinthMat={plinthMat}
            plinthTrimMat={plinthTrimMat}
          />
        )
      })}
      <BlenderRvRow />
      <View position={view.position} target={view.target} />
    </>
  )
}

// Traffic: a 7 × 7 street grid as a threejs-city RoadGraph (what `city.graph` gives you on a generated city).
const N = 7,
  S = 75,
  X0 = -820,
  Z0 = -260
const graph = new RoadGraph(70)
{
  const ids: number[] = []
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) ids.push(graph.addNode(X0 + i * S + (j % 2) * 6, Z0 + j * S + (i % 3) * 4))
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      const main = i === 3 || j === 3
      if (i < N - 1) graph.addEdge(ids[j * N + i], ids[j * N + i + 1], main ? 'primary' : 'minor', main ? 12 : 8, 2)
      if (j < N - 1) graph.addEdge(ids[j * N + i], ids[(j + 1) * N + i], main ? 'primary' : 'minor', main ? 12 : 8, 2)
    }
}
const center: [number, number, number] = [X0 + S * 3, 0, Z0 + S * 3]
const trafficRoadSegs = graph.edges.map((e) => {
  const a = graph.nodes[e.a],
    b = graph.nodes[e.b]
  const dx = b.x - a.x,
    dz = b.z - a.z
  return { ax: a.x, az: a.z, dx, dz, invL2: 1 / (dx * dx + dz * dz || 1), hw: e.width / 2 + 2.0 }
})
const isTrafficExcluded = (x: number, z: number) => {
  if (Math.hypot(x - (X0 - 250), z - (Z0 + S * 3)) < 35) return true
  for (const s of trafficRoadSegs) {
    const t = Math.max(0, Math.min(1, ((x - s.ax) * s.dx + (z - s.az) * s.dz) * s.invL2))
    if (Math.hypot(x - (s.ax + s.dx * t), z - (s.az + s.dz * t)) < s.hw + 1.4) return true
  }
  return false
}

function Traffic({ night }: { night: number }) {
  const [fleet, setFleet] = useState<FleetImpl | null>(null)
  const counts = useControls('Traffic', {
    cars: { value: 140, min: 0, max: 600, step: 1 },
    buses: { value: 6, min: 0, max: 40, step: 1 },
    bicycles: { value: 30, min: 0, max: 200, step: 1 },
    airplanes: { value: 3, min: 0, max: 12, step: 1 }
  })
  const settings = useOptions('Fleet', DEFAULT_FLEET, {
    skip: ['groups', 'waves', 'rocket', 'lights'],
    ranges: {
      seed: [1, 100, 1],
      timeScale: [0, 5],
      crumple: [0, 0.5],
      tilt: [0, 1],
      wetness: [0, 1],
      snow: [0, 1],
      burn: [0, 1],
      damage: [0, 1],
      heat: [0, 1],
      rain: [0, 1],
      snowfall: [0, 1],
      budget: [10, 2000, 1]
    }
  })
  const groups = useMemo<FleetGroup[]>(
    () => [
      { type: 'car', count: counts.cars, variants: 8, route: { kind: 'roads' } },
      { type: 'car', count: counts.buses, params: { style: 'bus' }, route: { kind: 'roads' } },
      { type: 'bicycle', count: counts.bicycles, route: { kind: 'roads' } },
      {
        type: 'airplane',
        count: counts.airplanes,
        route: { kind: 'circle', center: [center[0], 450, center[2]], radius: 1600 }
      },
      {
        type: 'rocket',
        count: 1,
        route: {
          kind: 'pad',
          position: [X0 - 250, 0, Z0 + S * 3],
          heading: Math.PI / 2,
          period: 90,
          delay: 4,
          countdown: 8
        }
      }
    ],
    [counts.cars, counts.buses, counts.bicycles, counts.airplanes]
  )
  const ground = useMemo(() => streets(graph), [])
  useEffect(() => void Object.assign(window, { fleet }), [fleet])
  useHud(() =>
    fleet ? `threejs-vehicles · <Fleet> on a RoadGraph\n${fleet.count} vehicles · ${fleet.drawCalls} draw calls` : ''
  )
  return (
    <>
      <DemoWorld
        omit={['vehicles', 'props']}
        flatPad={{ radius: 850, falloff: 350, elevation: -0.18 }}
        clearRadius={0}
        exclude={isTrafficExcluded}
        grass={{
          detail: 'ambient',
          minAltitude: -10_000,
          maxAltitude: 10_000,
          maxDistance: 160,
          tileSize: 25,
          maxBladeHeight: 0.24
        }}
        night={night}
        target={center}
        extent={600}
      >
        <OutskirtsSync />
      </DemoWorld>
      <mesh geometry={ground} receiveShadow>
        <meshStandardNodeMaterial color="#3a3b3e" roughness={0.9} />
      </mesh>
      <Fleet ref={setFleet} roads={graph} height={() => 0.05} {...settings} groups={groups} lights={night} />
      <View position={[center[0] + 90, 90, center[2] + 235]} target={[center[0], 0, center[2] + 75]} />
    </>
  )
}

/** Road surfaces of a RoadGraph as one geometry. */
function streets(g: RoadGraph): THREE.BufferGeometry {
  const pos: number[] = []
  for (const e of g.edges) {
    const a = g.nodes[e.a],
      b = g.nodes[e.b]
    const l = Math.hypot(b.x - a.x, b.z - a.z),
      w = e.width / 2
    const nx = (-(b.z - a.z) / l) * w,
      nz = ((b.x - a.x) / l) * w,
      ex = ((b.x - a.x) / l) * w,
      ez = ((b.z - a.z) / l) * w
    const q = [
      [a.x - nx - ex, a.z - nz - ez],
      [b.x - nx + ex, b.z - nz + ez],
      [b.x + nx + ex, b.z + nz + ez],
      [a.x + nx - ex, a.z + nz - ez]
    ]
    for (const k of [0, 2, 1, 0, 3, 2]) pos.push(q[k][0], 0.03, q[k][1])
  }
  const geo = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geo.computeVertexNormals()
  return geo
}

function Scene() {
  const { view, night } = useControls('Scene', {
    view: { value: 'gallery', options: ['gallery', 'traffic'] },
    night: { value: 0, min: 0, max: 1, step: 0.01 }
  })
  return view === 'gallery' ? <Gallery night={night} /> : <Traffic night={night} />
}

mount(<Scene />, { fov: 50, near: 0.2, far: 350_000 })
