import * as THREE from 'three/webgpu'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal, useFrame, useThree } from '@react-three/fiber'
import { OrbitControls } from '@react-three/drei'
import { OrbitControls as OrbitControlsImpl } from 'three/addons/controls/OrbitControls.js'
import { useControls } from 'leva'
import { DEFAULT_SKY, DEFAULT_SOLAR_SYSTEM, Sky, SolarSystem, Stars, type SkyImpl } from 'threejs-sky/react'
import { DemoWorld, mount, useDemoWorld, useHud, useSpec } from '../../shared/r3f-shared'
import { getDemoLoader } from '../../shared/loading'
import { panels } from '../shared/sky.panel'
import {
  GROUND_CAMERA,
  GROUND_TARGET,
  SKY_DEMO_WORLD,
  SKY_INPUT,
  SOLAR_INPUT,
  SYSTEM_CAMERA,
  VIEWS,
  afterSkyUpdate,
  applyView,
  autoExposureIn,
  beforeSkyUpdate,
  bloomPipeline,
  describe,
  prepareSky,
  skyWorld,
  withValues,
  type SkyView
} from '../shared/sky-scene'

// threejs-sky in React Three Fiber: the sandbox of sky.ts with the <Sky>, <SolarSystem> and <Stars> components.
// Day/night, moon phases, stars, meteors, clouds and labelled altitude shells over hills, zoomable from ant scale out
// past the moon's apogee; plus the same star system from afar (a second scene, through a portal). Every Sky and
// SolarSystem option is a control, from the same panel manifest (sky.panel.ts).
const skyTask = getDemoLoader().task('sky', 35, 'Waiting to build atmosphere & clouds…')
const spec = panels['threejs-sky']
const SKY_TARGET = withValues(DEFAULT_SKY, SKY_INPUT)
const SOLAR_TARGET = withValues(DEFAULT_SOLAR_SYSTEM, SOLAR_INPUT)

function Sandbox() {
  const demo = useDemoWorld()
  const { gl, scene, camera, size } = useThree()
  const controls = useThree((s) => s.controls) as unknown as OrbitControlsImpl | null
  const skyValues = useSpec('Sky', { ...spec.Sky, target: SKY_TARGET })
  const solarValues = useSpec('SolarSystem', { ...spec.SolarSystem, target: SOLAR_TARGET }, { collapsed: true })
  const [sky, setSky] = useState<SkyImpl | null>(null)
  const skyRef = useRef(sky)
  skyRef.current = sky
  const { view } = useControls('sandbox', {
    view: { value: 'ground', options: [...VIEWS] },
    timeOfDay: {
      value: 9,
      min: 0,
      max: 24,
      step: 0.05,
      label: 'time of day',
      transient: false,
      onChange: (h: number, _path: string, ctx: { initial: boolean }) => {
        if (!ctx.initial) skyRef.current?.setTimeOfDay(h)
      }
    }
  }) as { view: SkyView }

  // The panel edits the scalars; the rest (vectors, the demo's atmosphere arrays) stays at the demo's settings.
  const skyProps = withValues(SKY_TARGET, skyValues)
  // From orbit the sky's average is mostly black space: a fixed exposure there.
  skyProps.lighting.autoExposure &&= autoExposureIn(view)
  const solarProps = withValues(SOLAR_TARGET, solarValues)

  // The system view: its own scene, camera, controls and bloom pipeline.
  const systemScene = useMemo(() => new THREE.Scene(), [])
  const systemCamera = useMemo(() => {
    const c = new THREE.PerspectiveCamera(50, 1, 1, 1e8)
    c.position.set(...SYSTEM_CAMERA)
    return c
  }, [])
  useEffect(() => {
    systemCamera.aspect = size.width / size.height
    systemCamera.updateProjectionMatrix()
  }, [systemCamera, size.width, size.height])
  const systemControls = useMemo(() => {
    const c = new OrbitControlsImpl(systemCamera, gl.domElement)
    c.enableDamping = true
    c.enabled = false
    return c
  }, [systemCamera, gl])
  useEffect(() => () => systemControls.dispose(), [systemControls])
  const pipelines = useMemo(() => {
    const renderer = gl as unknown as THREE.WebGPURenderer
    return {
      ground: bloomPipeline(renderer, scene as unknown as THREE.Scene, camera),
      system: bloomPipeline(renderer, systemScene, systemCamera)
    }
  }, [gl, scene, camera, systemScene, systemCamera])
  useEffect(
    () => () => {
      pipelines.ground.dispose()
      pipelines.system.dispose()
    },
    [pipelines]
  )
  const skyFill = useMemo(() => new THREE.HemisphereLight('#c4dcff', '#584e3e', 0.28), [])

  // Once the sky is up: light the world with it, stream the terrain and bake the planet maps.
  useEffect(() => {
    if (!sky || !demo || !controls) return
    sky.follow(controls.target)
    sky.update(0)
    demo.syncLighting(sky.sun, sky.state.sunDirection)
    let cancelled = false
    void prepareSky(sky, demo, skyTask, () => cancelled)
    return () => void (cancelled = true)
  }, [sky, demo, controls])

  useEffect(() => {
    if (!sky || !demo || !controls) return
    systemControls.enabled = view === 'system'
    applyView(view, sky, demo, camera, controls.target)
  }, [view, sky, demo, controls, systemControls, camera])

  useEffect(() => {
    Object.assign(window, { demo: { env: demo, sky, scene, camera, world: skyWorld } })
  }, [demo, sky, scene, camera])

  // After <Sky>'s own update: clip planes, the world synced to the sky, then the bloom pass of the active view.
  useFrame(() => {
    if (!sky || !demo) return
    if (view === 'system') {
      systemControls.update()
      pipelines.system.render()
      return
    }
    beforeSkyUpdate(view, sky, camera as THREE.PerspectiveCamera)
    afterSkyUpdate(view, sky, demo, skyFill)
    pipelines.ground.render()
  }, 1)
  useHud(() => (sky ? describe(sky, camera as THREE.PerspectiveCamera) : 'loading…'))

  return (
    <>
      <OrbitControls
        makeDefault
        enableDamping
        enabled={view !== 'system'}
        minDistance={0.02} // ant scale
        maxDistance={2e9} // past the moon's apogee
        target={GROUND_TARGET}
      />
      <primitive object={skyFill} />
      {demo && (
        <Sky ref={setSky} world={skyWorld} {...skyProps}>
          {createPortal(<SolarSystem camera={systemCamera} {...solarProps} />, systemScene)}
        </Sky>
      )}
      {createPortal(
        <>
          <ambientLight intensity={0.04} />
          <Stars seed={1} magnitudeLimit={7.5} />
        </>,
        systemScene
      )}
    </>
  )
}

function Scene() {
  return (
    <DemoWorld {...SKY_DEMO_WORLD}>
      <Sandbox />
    </DemoWorld>
  )
}

// Logarithmic depth preserves ant-to-apogee precision while keeping PassNode's depth24plus buffer aligned with Ocean's
// viewportDepthTexture on WebGPU.
mount(<Scene />, { fov: 55, near: 0.5, far: 20000, position: GROUND_CAMERA }, { depthBuffer: 'logarithmic' })
