import type * as THREE from 'three/webgpu'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { OrbitControls } from '@react-three/drei'
import { button, folder, useControls } from 'leva'
import { Grass, GrassMap, presets, type GrassImpl, type GrassLOD, type PresetName } from 'threejs-grass/react'
import { createGlobePatchGeometry, createGlobeWorld } from '../../shared/globe'
import { DemoWorld, mount } from '../../shared/r3f-shared'
import { getDemoLoader } from '../../shared/loading'
import { createGroundMaterial, createMinimap, keepAboveGround, paintPath } from '../../shared/shared'

const globeWorld = createGlobeWorld()
const globeHeight = globeWorld.height
const grassMap = new GrassMap({ size: 300, resolution: 1024 })
paintPath(grassMap)

function Balls({ refs }: { refs: React.RefObject<THREE.Mesh | null>[] }) {
  useFrame(({ clock }) => {
    refs.forEach((ref, i) => {
      const a = clock.elapsedTime * 0.35 * (i ? -1 : 1) + i * 2
      const r = 4 + i * 2.5
      const x = 2 + Math.cos(a) * r
      const z = -6 + Math.sin(a) * r
      ref.current?.position.set(x, globeHeight(x, z) + 0.45, z)
    })
  })
  return refs.map((ref, i) => (
    <mesh key={i} ref={ref} castShadow>
      <sphereGeometry args={[0.45, 48, 24]} />
      <meshStandardNodeMaterial color="#f4f4f0" roughness={0.35} />
    </mesh>
  ))
}

function Scene() {
  const camera = useThree((s) => s.camera)
  const terrain = useRef<THREE.Mesh>(null)
  const balls = [useRef<THREE.Mesh>(null), useRef<THREE.Mesh>(null)]
  const geometry = useMemo(
    () => createGlobePatchGeometry(1200, 220, globeHeight, { lift: 0, edgeDrop: 0.4, taperStart: 0.47 }),
    []
  )
  const [grass, setGrass] = useState<GrassImpl | null>(null)
  const [envReady, setEnvReady] = useState(false)
  const light = useControls('Lighting', {
    elevation: { value: 28, min: 2, max: 89 },
    azimuth: { value: 50, min: 0, max: 360 },
    exposure: { value: 0.6, min: 0.2, max: 1.5 },
    bloom: { value: 0.1, min: 0, max: 1 }
  })
  useEffect(() => void Object.assign(window, { __camera: camera }), [camera])
  useFrame(() => keepAboveGround(camera, globeHeight))

  const look = useControls('Grass', {
    preset: { value: 'kentuckyBluegrass' as string, options: Object.keys(presets) },
    type: { value: 'blades', options: ['blades', 'billboards'] },
    maxDistance: { value: 200, min: 50, max: 400, step: 10 },
    interaction: { value: 1, min: 0, max: 3 }
  })
  // The Style panel overrides the preset, so load the preset's values into it whenever it changes.
  const [style, setStyle] = useControls('Style', () => styleSchema('kentuckyBluegrass'))
  useEffect(() => {
    const p = presets[look.preset as PresetName]
    setStyle(Object.fromEntries(Object.keys(style).map((k) => [k, p[k as keyof typeof p]])))
  }, [look.preset])
  const wind = useControls('Wind', {
    strength: { value: 0.45, min: 0, max: 1.5 },
    speed: { value: 0.8, min: 0, max: 3 },
    scale: { value: 0.045, min: 0.005, max: 0.3 },
    angle: { value: 20, min: 0, max: 360 }
  })
  const lod = useControls('Levels of detail', {
    debugLods: { value: false, label: 'show LODs' },
    'LOD 0': folder({
      d0: { value: 8, min: 0, max: 50, label: 'distance' },
      n0: { value: 1, min: 0, max: 1, label: 'density' },
      s0: { value: 5, min: 1, max: 8, step: 1, label: 'segments' }
    }),
    'LOD 1': folder({
      d1: { value: 25, min: 1, max: 100, label: 'distance' },
      n1: { value: 0.25, min: 0, max: 1, label: 'density' },
      s1: { value: 3, min: 1, max: 8, step: 1, label: 'segments' }
    }),
    'LOD 2': folder({
      d2: { value: 60, min: 1, max: 200, label: 'distance' },
      n2: { value: 0.06, min: 0, max: 1, label: 'density' },
      s2: { value: 2, min: 1, max: 8, step: 1, label: 'segments' }
    }),
    'LOD 3': folder({
      d3: { value: 120, min: 1, max: 400, label: 'distance' },
      n3: { value: 0.03, min: 0, max: 1, label: 'density' },
      s3: { value: 1, min: 1, max: 8, step: 1, label: 'segments' }
    })
  })
  const brush = useControls('Terrain Painter', {
    paint: { value: false, label: 'paint (orbit off)' },
    mode: { value: 'add', options: ['add', 'erase', 'raise', 'lower'] },
    radius: { value: 3, min: 0.5, max: 15 },
    strength: { value: 0.3, min: 0.02, max: 1 },
    'clear all': button(() => grassMap.fill(0)),
    'fill all': button(() => grassMap.fill(1)),
    'reset path': button(() => (grassMap.fill(1), paintPath(grassMap))),
    'save map': button(() =>
      Object.assign(document.createElement('a'), { href: grassMap.toDataURL(), download: 'grass-map.png' }).click()
    ),
    'load map': button(() => loadMap(grassMap))
  })

  const lods: GrassLOD[] = [
    { distance: lod.d0, density: lod.n0, segments: lod.s0 },
    { distance: lod.d1, density: lod.n1, segments: lod.s1 },
    { distance: lod.d2, density: lod.n2, segments: lod.s2 },
    { distance: lod.d3, density: lod.n3, segments: lod.s3 }
  ]

  // Terrain shading reads the grass map (dirt where grass is erased), so it needs the Grass instance.
  useEffect(() => {
    if (grass && terrain.current) terrain.current.material = createGroundMaterial(grass)
    if (grass) getDemoLoader().task('grass', 15).done('Grass ready')
    Object.assign(window, { grass }) // handy in the console
  }, [grass])

  useEffect(() => {
    const minimap = createMinimap(grassMap)
    const hud = Object.assign(document.createElement('div'), { id: 'hud', textContent: 'loading grass…' })
    document.body.append(minimap.canvas, hud)
    let raf = 0
    const tick = () => {
      minimap.update((window as any).__camera?.position)
      if (grass)
        hud.innerHTML = `${grass.stats.tiles} tiles · ${grass.stats.instances.toLocaleString()} blades · <a href="../vanilla/index.html">three.js demo →</a>`
      raf = requestAnimationFrame(tick)
    }
    tick()
    return () => {
      cancelAnimationFrame(raf)
      minimap.canvas.remove()
      hud.remove()
    }
  }, [grass])

  const rad = (wind.angle * Math.PI) / 180
  return (
    <>
      <DemoWorld
        omit={['grass', 'terrain']}
        world={globeWorld}
        clearRadius={42}
        sunElevation={light.elevation}
        sunAzimuth={light.azimuth}
        exposure={light.exposure}
        bloom={{ strength: light.bloom, radius: 0.25, threshold: 3.2 }}
        onReady={(dw) => setEnvReady(Boolean(dw))}
      />
      <mesh ref={terrain} geometry={geometry} receiveShadow>
        <meshStandardNodeMaterial color="#1c2a10" />
      </mesh>
      <Balls refs={balls} />
      {envReady && (
        <Grass
          ref={setGrass}
          terrain={globeHeight}
          preset={look.preset as PresetName}
          {...style}
          type={look.type as 'blades' | 'billboards'}
          tileSize={25}
          maxDistance={look.maxDistance}
          castShadow={false}
          lods={lods}
          debugLods={lod.debugLods}
          wind={{
            direction: [Math.cos(rad), Math.sin(rad)],
            strength: wind.strength,
            speed: wind.speed,
            scale: wind.scale
          }}
          grassMap={grassMap}
          paint={brush.paint && { mode: brush.mode as any, radius: brush.radius, strength: brush.strength }}
          interactors={balls.map((object) => ({ object, radius: 1.1 }))}
          interactionStrength={look.interaction}
        />
      )}
      <OrbitControls
        makeDefault
        enabled={!brush.paint}
        maxDistance={350_000}
        target={[2, globeHeight(2, -6) + 0.6, -6]}
        enableDamping
      />
    </>
  )
}

function styleSchema(name: PresetName) {
  const p = presets[name]
  return {
    bladeHeight: { value: p.bladeHeight, min: 0.05, max: 3, step: 0.01, label: 'height' },
    heightVariation: { value: p.heightVariation, min: 0, max: 1, label: 'height var.' },
    bladeWidth: { value: p.bladeWidth, min: 0.005, max: 0.2, step: 0.001, label: 'width' },
    density: { value: p.density, min: 5, max: 150, step: 1 },
    curvature: { value: p.curvature, min: 0, max: 1, label: 'droop' },
    stiffness: { value: p.stiffness, min: 0.2, max: 3 },
    clumping: { value: p.clumping, min: 0, max: 1 },
    baseColor: { value: p.baseColor, label: 'base' },
    tipColor: { value: p.tipColor, label: 'tip' },
    patchiness: { value: p.patchiness, min: 0, max: 1 },
    translucency: { value: p.translucency, min: 0, max: 1.5 }
  }
}

function loadMap(map: GrassMap) {
  const input = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/*' })
  input.onchange = async () => {
    const file = input.files?.[0]
    if (!file) return
    map.load(await createImageBitmap(file))
  }
  input.click()
}

getDemoLoader().task('grass', 15, 'Waiting for world setup…')

mount(
  <Scene />,
  { position: [-4, globeHeight(-4, 10) + 1.7, 10], fov: 50, near: 0.2, far: 350_000 },
  { toneMappingExposure: 0.6 }
)
