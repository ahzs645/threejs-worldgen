import * as THREE from 'three/webgpu'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { button, useControls } from 'leva'
import { DEFAULT_CHARACTER } from 'threejs-character'
import { Crowd, DEFAULT_CROWD, type CrowdImpl } from 'threejs-crowd/react'
import { createGlobeWorld } from '../../shared/globe'
import { DemoWorld, View, mount, useHud, useSpec } from '../../shared/r3f-shared'
import { findSpot } from '../../ragdoll/shared/ragdoll-scene'
import { panels } from '../shared/crowd.panel'
import {
  Boulders,
  DEFAULT_BOULDERS,
  START,
  Thrower,
  createProps,
  describe,
  throwOrigin,
  walkableOn,
  type BoulderSettings
} from '../shared/crowd-scene'

// threejs-crowd in React Three Fiber: the sandbox of crowd.ts with the <Crowd> component. 120 agents run about a
// clearing among crates, posts and boulders, steering around each other and the props; heavy balls bowled into them
// knock the agents they touch into writhing ragdolls (at most `maxRagdolls` at once, the rest stagger) that get up
// again. Every option of the crowd, and of the character and ragdoll its agents share, is a control, from the same
// panel manifest (crowd.panel.ts).
const world = createGlobeWorld({ seed: 11 })
const height = (x: number, z: number) => world.height(x, z)
const [X, Z] = findSpot(height, world.options.seaLevel)
const GROUND = height(X, Z)
const walkable = walkableOn(height, world.options.seaLevel)
const CHARACTER = { ...panels['threejs-character'].Character, target: DEFAULT_CHARACTER }

function Sandbox() {
  const options = useSpec('Crowd', {
    ...panels['threejs-crowd'].Crowd,
    target: { ...DEFAULT_CROWD, ...START, center: [X, Z] }
  })
  const character = useSpec('Character', CHARACTER, { collapsed: true })
  const ragdoll = useSpec('Ragdoll', panels['threejs-ragdoll'].Ragdoll, { collapsed: true })
  const [crowd, setCrowd] = useState<CrowdImpl | null>(null)
  const camera = useThree((s) => s.camera)
  const props = useMemo(() => createProps(X, Z, 24, height), [])
  const boulders = useMemo(() => new Boulders(), [])
  const thrower = useMemo(() => new Thrower(), [])
  useEffect(
    () => () => {
      props.dispose()
      boulders.dispose()
    },
    [props, boulders]
  )
  const latest = useRef<BoulderSettings>(DEFAULT_BOULDERS)
  const bowl = () => crowd && boulders.throwAtCrowd(crowd, throwOrigin(camera), latest.current.speed)
  const settings = useControls('boulders', {
    speed: { value: DEFAULT_BOULDERS.speed, min: 1, max: 40, step: 0.1 },
    every: { value: DEFAULT_BOULDERS.every, min: 0, max: 10, step: 0.1 },
    mass: { value: DEFAULT_BOULDERS.mass, min: 1, max: 60, step: 0.5 },
    radius: { value: DEFAULT_BOULDERS.radius, min: 0.1, max: 1.5, step: 0.01 },
    'bowl a ball (B)': button(() => bowl())
  }) as unknown as BoulderSettings
  latest.current = settings

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return
      if (e.code === 'KeyB') bowl()
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  })

  // Before <Crowd>'s own useFrame: the balls report this frame's hits before it steps.
  useFrame((_, delta) => {
    if (!crowd) return
    const dt = Math.min(delta, 0.1)
    if (thrower.tick(dt, settings)) bowl()
    boulders.update(dt, crowd, height, settings)
  }, -1)
  useHud(() => (crowd ? `threejs-crowd — ${describe(crowd, boulders)}\nthrows ${thrower.count}` : ''))

  return (
    <>
      <primitive object={props.object} />
      <Crowd
        ref={setCrowd}
        terrain={height}
        colliders={props.colliders}
        walkable={walkable}
        character={character}
        ragdoll={ragdoll}
        {...options}
      />
      <primitive object={boulders.object} />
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
        clearRadius={34}
        terrain={{ minChunkSize: 8 }}
        target={[X, GROUND + 1, Z]}
        extent={32}
        sunElevation={34}
        sunAzimuth={225}
      >
        <Sandbox />
      </DemoWorld>
      <View position={[X + 24, GROUND + 14, Z + 24]} target={[X, GROUND + 1, Z]} />
    </>
  )
}

mount(
  <Scene />,
  { fov: 50, near: 0.1, far: 350_000 },
  { toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 0.86 }
)
