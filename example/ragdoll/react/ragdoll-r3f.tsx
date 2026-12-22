import * as THREE from 'three/webgpu'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { button, useControls } from 'leva'
import { Ragdoll, RagdollCloth, type RagdollImpl } from 'threejs-ragdoll/react'
import { createGlobeWorld } from '../../shared/globe'
import { DemoWorld, View, mount, useHud, useSpec } from '../../shared/r3f-shared'
import { SandboxWalk } from '../shared/locomotion'
import { panels, coatDefaults } from '../shared/ragdoll.panel'
import {
  CURVES,
  DEFAULT_DROP,
  GARMENTS,
  POSES,
  describe,
  drop,
  findSpot,
  follow,
  poseOf,
  type DropSettings
} from '../shared/ragdoll-scene'

// threejs-ragdoll in React Three Fiber: the sandbox of ragdoll.ts with the <Ragdoll> component. A powered humanoid
// dropped onto the streamed terrain; the motors chase the `pose` choice as hard as `strength` and the strength curve
// allow. Every option of the package is a control, from the same panel manifest (ragdoll.panel.ts).
const spec = panels['threejs-ragdoll']
const world = createGlobeWorld({ seed: 11 })
const [X, Z] = findSpot((x, z) => world.height(x, z), world.options.seaLevel)
const GROUND = world.height(X, Z)
const height = (x: number, z: number) => world.height(x, z)

function Sandbox() {
  const options = useSpec('Ragdoll', spec.Ragdoll)
  const clothOptions = useSpec('RagdollCloth', spec.RagdollCloth)
  const [ragdoll, setRagdoll] = useState<RagdollImpl | null>(null)
  const walk = useMemo(() => new SandboxWalk(), [])
  const drops = useRef(0)
  const rest = useRef(0)
  const latest = useRef<DropSettings>(DEFAULT_DROP)
  const again = () => {
    if (!ragdoll) return
    drop(ragdoll, drops.current++, latest.current, height, X, Z)
    rest.current = 0
  }
  const shove = () => {
    if (!ragdoll) return
    ragdoll.sim.kinematic = false
    const forward = camera.getWorldDirection(new THREE.Vector3()).setY(0).normalize()
    ragdoll.applyImpulse(
      'chest',
      new THREE.Vector3(0, 60, 0).addScaledVector(forward, 160),
      ragdoll.sim.bodies[2].position
    )
  }
  const settings = useControls('drop', {
    pose: { value: DEFAULT_DROP.pose, options: Object.keys(POSES) },
    garment: { value: DEFAULT_DROP.garment, options: [...GARMENTS] },
    curve: { value: DEFAULT_DROP.curve, options: [...CURVES] },
    walkBlend: { value: DEFAULT_DROP.walkBlend, min: 0, max: 1, step: 0.01 },
    'walk (W)': button(() => {
      if (ragdoll) walk.start(ragdoll)
    }),
    dropHeight: { value: DEFAULT_DROP.dropHeight, min: 0.2, max: 12, step: 0.1 },
    redrop: { value: DEFAULT_DROP.redrop, min: 0, max: 10, step: 0.1 },
    'drop again (space)': button(() => again()),
    'shove (H)': button(() => shove())
  }) as unknown as DropSettings
  latest.current = settings
  const camera = useThree((s) => s.camera)
  // NeDO cloth runs in WebGPU compute: none on the WebGL fallback.
  const webgpu = useThree((s) => (s.gl as any).backend?.isWebGPUBackend === true)
  const controls = useThree((s) => s.controls) as unknown as { target: THREE.Vector3 } | null
  const target = useMemo(() => poseOf(settings.pose), [settings.pose])

  // The first drop once the ragdoll exists; later ones from the button, the keys or `redrop`.
  useEffect(() => void (ragdoll && drops.current === 0 && again()), [ragdoll])
  useEffect(
    () => void ragdoll?.setStrength(settings.curve === 'constant' ? 1 : settings.curve),
    [ragdoll, settings.curve]
  )
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return
      if (e.code === 'Space') again()
      else if (e.code === 'KeyW' && ragdoll) walk.start(ragdoll)
      else if (e.code === 'KeyH') shove()
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  })

  useFrame((_, dt) => {
    if (ragdoll) walk.update(ragdoll, dt, X, Z, height, settings.walkBlend)
  }, -1)
  useFrame((_, dt) => {
    if (!ragdoll) return
    rest.current = ragdoll.sim.settled ? rest.current + dt : 0
    if (settings.redrop > 0 && rest.current > settings.redrop) again()
    if (controls) follow(ragdoll, camera, controls.target, Math.min(dt, 0.1))
  })
  useHud(() =>
    ragdoll
      ? `threejs-ragdoll — drop ${drops.current} · pose ${settings.pose} · curve ${settings.curve} · cloth ${webgpu ? settings.garment : 'needs WebGPU'} (NeDO)\n${describe(ragdoll)}`
      : ''
  )

  return (
    <>
      <Ragdoll ref={setRagdoll} terrain={height} target={target} {...options} />
      {webgpu && settings.garment !== 'none' && (
        <RagdollCloth ragdoll={ragdoll} {...clothOptions} color={coatDefaults.color} garment={settings.garment} />
      )}
    </>
  )
}

function Scene() {
  return (
    <>
      <DemoWorld
        world={world}
        omit={['trees', 'scatter', 'grass', 'props', 'vehicles', 'water']}
        clearCenter={[X, Z]}
        clearRadius={14}
        terrain={{ minChunkSize: 8 }}
        target={[X, GROUND + 0.8, Z]}
        extent={8}
        sunElevation={32}
        sunAzimuth={225}
      >
        <Sandbox />
      </DemoWorld>
      <View position={[X + 3.5, GROUND + 2.4, Z + 5]} target={[X, GROUND + 0.8, Z]} />
    </>
  )
}

mount(
  <Scene />,
  { fov: 50, near: 0.05, far: 350_000 },
  { toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 0.86 }
)
