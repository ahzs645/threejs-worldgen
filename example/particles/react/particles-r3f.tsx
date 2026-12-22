import * as THREE from 'three/webgpu'
import { bloom } from 'three/addons/tsl/display/BloomNode.js'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import type { Sky as SkyImpl } from 'threejs-sky'
import {
  ParticleGrid,
  ParticleLighting,
  Particles,
  merge,
  type ParticleGridImpl,
  type ParticleInput,
  type ParticleSystemImpl
} from 'threejs-particles/react'
import {
  BONFIRE_FLAT_PAD,
  BONFIRE_SKY,
  BONFIRE_VIEW,
  configureBonfireSky,
  createBonfireScene,
  createFireLight,
  panels,
  updateFireLight,
  type BonfireScene
} from '../shared/particles.panel'
import {
  PARTICLES_AMBIENT_GRASS,
  PARTICLES_STEPPE_SPECIES,
  PARTICLES_TERRAIN_SYNC,
  pointToSegmentDistXZ
} from '../shared/webgpu-ready'
import { DemoWorld, Post, View, mount, useHud, useSpec } from '../../shared/r3f-shared'
import { createGroundMaterial } from '../../shared/shared'

// threejs-particles in React Three Fiber: the grounded bonfire of particles.ts with <Particles> × 4 (premultiplied
// blackbody flames, lit volumetric smoke, spark streaks, rising heat haze) in a <ParticleGrid> plume, under a dusk
// <Sky> with PMREM IBL, charred logs, blackbody ember bed, stone ring, scorched earth, and shadowed firelight.
const spec = panels['threejs-particles']
const lighting = new ParticleLighting()

type Ref<T> = { current: T | null }

/**
 * The fire's splats into the grid (P2G): heat from the flames, density from the smoke. Inside `<ParticleGrid>` after
 * the systems, so it runs after they update and before the grid resolves (`splat` builds each pass once).
 */
function Splats({
  flames,
  smoke,
  grid
}: {
  flames: Ref<ParticleSystemImpl>
  smoke: Ref<ParticleSystemImpl>
  grid: Ref<ParticleGridImpl>
}) {
  const gl = useThree((s) => s.gl) as unknown as THREE.WebGPURenderer
  const cache = useRef<{
    f: ParticleSystemImpl
    s: ParticleSystemImpl
    g: ParticleGridImpl
    passes: THREE.ComputeNode[]
  } | null>(null)
  useFrame(() => {
    const isWebGPU = (gl.backend as { isWebGPUBackend?: boolean } | undefined)?.isWebGPUBackend === true
    const f = flames.current,
      s = smoke.current,
      g = grid.current
    if (!isWebGPU || !f || !s || !g) return
    if (!cache.current || cache.current.f !== f || cache.current.s !== s || cache.current.g !== g) {
      const cell = g.cellSize()
      cache.current = {
        f,
        s,
        g,
        passes: [
          g.splat(f, 0, (p) => p.temperature.sub(400).max(0).div(1200).mul(0.02)), // heat per second
          g.splat(s, 1, (p) =>
            p.size
              .mul(p.size)
              .mul(p.size)
              .mul(0.2 / (cell.x * cell.y * cell.z))
              .mul(p.t.oneMinus())
          )
        ]
      }
    }
    gl.compute(cache.current.passes)
  })
  return null
}

/** Updates the ember shader clock, noise-driven firelight shadows and particle sun/sky uniforms before particles step. */
function StageSync({ sky, bonfire, fireLight }: { sky: SkyImpl; bonfire: BonfireScene; fireLight: THREE.PointLight }) {
  const scene = useThree((s) => s.scene)
  const controls = useThree((s) => s.controls) as unknown as { target: THREE.Vector3 } | null
  const elapsed = useRef(0)
  useEffect(() => {
    configureBonfireSky(sky, controls?.target)
  }, [sky, controls])
  useFrame((_, dt) => {
    elapsed.current += Math.min(0.1, dt)
    bonfire.time.value = elapsed.current % 1000
    updateFireLight(fireLight, elapsed.current)
    lighting.fromScene(scene)
  })
  return null
}

function Fire({ sky }: { sky: SkyImpl }) {
  const gl = useThree((s) => s.gl as unknown as { backend?: { isWebGPUBackend?: boolean } })
  const isWebGPU = gl.backend?.isWebGPUBackend === true
  const options = {
    flames: useSpec('flames', spec.flames),
    smoke: useSpec('smoke', spec.smoke),
    sparks: useSpec('sparks', spec.sparks),
    haze: useSpec('haze', spec.haze)
  }
  const grid = useSpec('grid', spec.grid)
  // The panel leaves the structural settings out: they come from the manifest's starting values.
  const props = (name: keyof typeof options): ParticleInput =>
    merge(structuredClone(spec[name].target ?? {}) as ParticleInput, options[name] as ParticleInput)
  const refs = {
    haze: useRef<ParticleSystemImpl>(null),
    smoke: useRef<ParticleSystemImpl>(null),
    flames: useRef<ParticleSystemImpl>(null),
    sparks: useRef<ParticleSystemImpl>(null),
    grid: useRef<ParticleGridImpl>(null)
  }
  const ref = (name: keyof typeof refs, renderOrder: number) => (impl: ParticleSystemImpl | null) => {
    if (impl) impl.object.renderOrder = renderOrder
    refs[name].current = impl
  }
  const bonfire = useMemo(() => createBonfireScene(createGroundMaterial), [])
  useEffect(() => () => bonfire.dispose(), [bonfire])
  const fireLight = useMemo(() => createFireLight(), [])
  useEffect(() => () => fireLight.dispose(), [fireLight])

  const fps = useRef(60)
  useFrame((_, dt) => {
    fps.current = fps.current * 0.95 + (1 / Math.max(1e-3, dt)) * 0.05
  })
  useEffect(() => void Object.assign(window, { ...refs, sky, fireLight, bonfire }), [sky, fireLight, bonfire])
  useHud(
    () =>
      `threejs-particles · <Particles> × 4 + <ParticleGrid>\n${fps.current.toFixed(0)} fps · ${[refs.haze, refs.flames, refs.smoke, refs.sparks].reduce((n, r) => n + (r.current?.capacity ?? 0), 0)} particle slots`
  )
  return (
    <>
      <StageSync sky={sky} bonfire={bonfire} fireLight={fireLight} />
      <primitive object={bonfire.object} />
      <primitive object={fireLight} />
      {isWebGPU && (
        <>
          <Particles ref={ref('haze', 1)} {...props('haze')} lighting={lighting} />
          <Particles ref={ref('flames', 3)} {...props('flames')} lighting={lighting} />
          {/* The smoke and sparks read the plume grid (heat lifts them, smoke density shadows the smoke); flames and haze don't. */}
          <ParticleGrid ref={refs.grid} {...grid} resolution={spec.grid.target?.resolution}>
            <Particles ref={ref('smoke', 2)} {...props('smoke')} lighting={lighting} />
            <Particles ref={ref('sparks', 4)} {...props('sparks')} lighting={lighting} />
            <Splats flames={refs.flames} smoke={refs.smoke} grid={refs.grid} />
          </ParticleGrid>
        </>
      )}
    </>
  )
}

function Scene() {
  const [sky, setSky] = useState<SkyImpl | null>(null)
  return (
    <>
      <DemoWorld
        omit={['water', 'props', 'vehicles']}
        flatPad={BONFIRE_FLAT_PAD}
        clearRadius={21}
        exclude={(x, z) =>
          Math.hypot(x, z) < 20 ||
          pointToSegmentDistXZ(x, z, 0, 0, BONFIRE_VIEW.position[0], BONFIRE_VIEW.position[2]) < 4.5
        }
        trees={{ species: PARTICLES_STEPPE_SPECIES, variants: 2, impostors: false, maxDistance: 120, buildBudget: 4 }}
        grass={{ ...PARTICLES_AMBIENT_GRASS, maxDistance: 48 }}
        terrainWarmupMs={250}
        terrain={PARTICLES_TERRAIN_SYNC}
        sunElevation={3.8}
        sunAzimuth={255}
        clouds={{ coverage: 0.38 }}
        sky={{ ...BONFIRE_SKY, skyFog: true }}
        onReady={(d) => {
          if (d?.sky) configureBonfireSky(d.sky)
          setSky(d?.sky ?? null)
        }}
      />
      {sky && <Fire sky={sky} />}
      <Post output={(color) => color.add(bloom(color, 0.22, 0.35, 1.35))} />
      <View position={BONFIRE_VIEW.position} target={BONFIRE_VIEW.target} />
    </>
  )
}

mount(<Scene />, { fov: 50, near: 0.1, far: 350_000 }, { toneMapping: THREE.AgXToneMapping })
