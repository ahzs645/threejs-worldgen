import * as THREE from 'three/webgpu'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { button, useControls } from 'leva'
import { Character, DEFAULT_CHARACTER, type CharacterImpl } from 'threejs-character/react'
import { createGlobeWorld } from '../../shared/globe'
import { DemoWorld, View, mount, useHud, useSpec } from '../../shared/r3f-shared'
import { findSpot, follow } from '../../ragdoll/shared/ragdoll-scene'
import { panels } from '../shared/character.panel'
import {
  Balls,
  DEFAULT_BALLS,
  START,
  Thrower,
  describe,
  throwOrigin,
  type BallSettings
} from '../shared/character-scene'

// threejs-character in React Three Fiber: the sandbox of character.ts with the <Character> component. A character runs
// a circle on the streamed terrain; balls fly at it and its triggers decide: a fast one knocks it into a powered
// ragdoll that keeps the momentum of its run, a slow one makes it flinch, and a settled ragdoll gets up and runs on.
// Every option of the package and of its ragdoll is a control, from the same panel manifest (character.panel.ts).
const spec = panels['threejs-character']
const world = createGlobeWorld({ seed: 11 })
const [X, Z] = findSpot((x, z) => world.height(x, z), world.options.seaLevel)
const GROUND = world.height(X, Z)
const height = (x: number, z: number) => world.height(x, z)

function Sandbox() {
  const options = useSpec('Character', { ...spec.Character, target: { ...DEFAULT_CHARACTER, ...START } })
  const ragdollOptions = useSpec('Ragdoll', panels['threejs-ragdoll'].Ragdoll, { collapsed: true })
  const [character, setCharacter] = useState<CharacterImpl | null>(null)
  const camera = useThree((s) => s.camera)
  const controls = useThree((s) => s.controls) as unknown as { target: THREE.Vector3 } | null
  const balls = useMemo(() => new Balls(), [])
  const thrower = useMemo(() => new Thrower(), [])
  useEffect(() => () => balls.dispose(), [balls])
  const latest = useRef<BallSettings>(DEFAULT_BALLS)
  const shoot = (speed: number) => character && balls.throwAt(character, throwOrigin(camera), speed)
  const settings = useControls('balls', {
    hard: { value: DEFAULT_BALLS.hard, min: 1, max: 40, step: 0.1 },
    soft: { value: DEFAULT_BALLS.soft, min: 1, max: 40, step: 0.1 },
    every: { value: DEFAULT_BALLS.every, min: 0, max: 10, step: 0.1 },
    mass: { value: DEFAULT_BALLS.mass, min: 0.1, max: 10, step: 0.1 },
    'fast ball (B)': button(() => shoot(latest.current.hard)),
    'slow ball (V)': button(() => shoot(latest.current.soft))
  }) as unknown as BallSettings
  latest.current = settings

  // Placed once, at the start of the circle.
  useEffect(() => void character?.place(new THREE.Vector3(X - 3.3, 0, Z), 0), [character])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return
      if (e.code === 'KeyB') shoot(settings.hard)
      else if (e.code === 'KeyV') shoot(settings.soft)
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  })

  // Before <Character>'s own useFrame: the balls report this frame's hits before it steps.
  useFrame((_, delta) => {
    if (!character) return
    const dt = Math.min(delta, 0.1)
    const speed = thrower.tick(dt, settings)
    if (speed) shoot(speed)
    balls.update(dt, character, height, settings.mass)
  }, -1)
  useFrame((_, dt) => {
    if (character && controls) follow(character.ragdoll, camera, controls.target, Math.min(dt, 0.1))
  })
  useHud(() => (character ? `threejs-character — ${describe(character, balls)}\nthrows ${thrower.count}` : ''))

  return (
    <>
      <Character ref={setCharacter} terrain={height} ragdoll={ragdollOptions} {...options} />
      <primitive object={balls.object} />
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
        clearRadius={16}
        terrain={{ minChunkSize: 8 }}
        target={[X, GROUND + 0.8, Z]}
        extent={10}
        sunElevation={32}
        sunAzimuth={225}
      >
        <Sandbox />
      </DemoWorld>
      <View position={[X + 6, GROUND + 3.2, Z + 8]} target={[X, GROUND + 0.8, Z]} />
    </>
  )
}

mount(
  <Scene />,
  { fov: 50, near: 0.05, far: 350_000 },
  { toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 0.86 }
)
