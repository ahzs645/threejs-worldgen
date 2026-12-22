import * as THREE from 'three/webgpu'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { button, useControls } from 'leva'
import { FluidSurface, MPM, resolveMPMOptions, type MPMSolverImpl } from 'threejs-particles/react'
import { panels } from '../shared/mpm.panel'
import {
  JELLY_SURFACE,
  buildTerrain,
  check,
  jellyContactShadow,
  jellyScene,
  jellyShadowCaster,
  jellyStats
} from '../shared/mpm-scene'
import {
  PARTICLES_AMBIENT_GRASS,
  PARTICLES_STEPPE_SPECIES,
  PARTICLES_TERRAIN_SYNC,
  pointToSegmentDistXZ
} from '../shared/webgpu-ready'
import { DemoWorld, View, mount, useHud, useSpec } from '../../shared/r3f-shared'
import type { DemoWorld as DemoWorldHandle } from '../../shared/shared'

// threejs-particles MPM in React Three Fiber: the jelly sandbox of mpm.ts with <MPM> and <FluidSurface>.
// Drawn by default as a glossy refractive crimson gelatin surface with threejs-sky IBL, PCF shadows, soft contact
// shadow and procedural PBR terrain (`showParticles` toggles raw lit sphere impostors). Every solver option is a
// control from the same panel manifest (mpm.panel.ts); the demo folder re-drops the block. `?block=46` drops 97k
// particles, `?drop=` sets the drop height, `?particles` starts in debug sphere view, `?check` runs GPU vs CPU.
const hud = document.getElementById('hud')!
const params = new URLSearchParams(location.search)
const { world, DX, RES, span, origin, config, dropAt } = jellyScene()
// The panel starts at the sandbox's solver settings (its origin is the site jellyScene found), as mpm.ts's does.
const spec = { ...panels['threejs-particles'].MPMSolver, target: resolveMPMOptions(config) }
const terrain = buildTerrain(world, origin, DX, RES[0], 24)
const domainCenter: [number, number, number] = [
  origin[0] + span / 2,
  world.height(origin[0] + span / 2, origin[2] + span / 2),
  origin[2] + span / 2
]
const start = {
  block: Number(params.get('block') ?? 24),
  dropHeight: Number(params.get('drop') ?? 1),
  showParticles: params.has('particles')
}
const c0 = dropAt(start.block, start.dropHeight),
  edge = (start.block * DX) / 2

function Jelly({ stageRef }: { stageRef: { current: DemoWorldHandle | null } }) {
  const options = useSpec('MPMSolver', spec)
  const [mpm, setMpm] = useState<MPMSolverImpl | null>(null)
  const latest = useRef({ mpm, view: { ...start, follow: false } })
  const drop = () => {
    const { mpm, view } = latest.current
    if (!mpm) return
    mpm.clear()
    const half = (view.block * DX) / 4 // `block` particles per edge at Δx/2 spacing
    mpm.emit({ center: dropAt(view.block, view.dropHeight), size: [half, half, half] })
  }
  const view = useControls('demo', {
    block: {
      value: start.block,
      min: 8,
      max: Math.round(Math.cbrt(config.capacity!)),
      step: 1,
      label: 'block (particles per edge)'
    },
    dropHeight: { value: start.dropHeight, min: 0, max: 8, step: 0.1, label: 'drop height (m)' },
    follow: { value: false, label: 'domain follows camera target' },
    showParticles: { value: start.showParticles, label: 'show particles' },
    'drop the block': button(drop)
  })
  latest.current = { mpm, view }
  useEffect(drop, [mpm])

  const shadowCaster = useMemo(() => mpm && jellyShadowCaster(mpm), [mpm])
  const contactShadow = useMemo(() => mpm && jellyContactShadow(mpm, world), [mpm])
  useEffect(
    () => () => {
      shadowCaster?.dispose()
      contactShadow?.dispose()
    },
    [shadowCaster, contactShadow]
  )
  useEffect(() => {
    if (!mpm) return
    mpm.object.visible = view.showParticles && mpm.supported
    if (shadowCaster) shadowCaster.object.visible = !view.showParticles && mpm.supported
    if (contactShadow) contactShadow.object.visible = mpm.supported
  }, [mpm, shadowCaster, contactShadow, view.showParticles])

  const gl = useThree((s) => s.gl)
  const stats = useMemo(() => mpm && jellyStats(mpm, world, gl as unknown as THREE.WebGPURenderer), [mpm, gl])
  const read = useRef({ busy: false, last: 0 })
  const fps = useRef(60)
  const controls = useThree((s) => s.controls) as unknown as { target: THREE.Vector3 } | null
  useFrame((_, dt) => {
    fps.current = fps.current * 0.95 + (1 / Math.max(1e-3, dt)) * 0.05
    if (view.follow && mpm && controls) mpm.center(controls.target.x, controls.target.y, controls.target.z)
    if (mpm) {
      mpm.object.visible = view.showParticles && mpm.supported
      if (shadowCaster) {
        shadowCaster.object.visible = !view.showParticles && mpm.supported
        shadowCaster.sync()
      }
      if (contactShadow) {
        contactShadow.object.visible = mpm.supported
        contactShadow.sync()
      }
      const o = mpm.options.origin
      const cx = o[0] + span / 2
      const cz = o[2] + span / 2
      stageRef.current?.follow(new THREE.Vector3(cx, world.height(cx, cz), cz))
    }
    const now = performance.now(),
      r = read.current
    if (mpm?.supported && stats && !r.busy && now - r.last > 3500) {
      r.last = now
      r.busy = true
      void stats.measure().finally(() => (r.busy = false))
    }
  })
  useHud(
    () =>
      `threejs-particles · ${view.showParticles ? '<MPM>' : '<MPM> + <FluidSurface>'}\n${stats?.hud(fps.current) ?? 'starting…'}`
  )
  useEffect(
    () => void Object.assign(window, { mpm, world, shadowCaster, contactShadow, mpmStats: stats?.stats }),
    [mpm, stats, shadowCaster, contactShadow]
  ) // for the console

  // A fixed step: deterministic, and slow motion rather than instability when frames drop.
  return (
    <>
      <MPM
        ref={setMpm}
        {...options}
        capacity={config.capacity}
        resolution={RES}
        cellSize={DX}
        height={world.height}
        timeStep={1 / 60}
      />
      {mpm && !view.showParticles && <FluidSurface source={mpm} {...JELLY_SURFACE} />}
      {shadowCaster && <primitive object={shadowCaster.object} />}
      {contactShadow && <primitive object={contactShadow.object} />}
    </>
  )
}

function Scene() {
  const stageRef = useRef<DemoWorldHandle | null>(null)
  return (
    <>
      <DemoWorld
        omit={['props', 'vehicles']}
        world={world}
        clearCenter={[domainCenter[0], domainCenter[2]]}
        clearRadius={Math.max(21, span * 0.72)}
        exclude={(x, z) =>
          Math.max(Math.abs(x - domainCenter[0]), Math.abs(z - domainCenter[2])) < span * 0.5 + 3.5 ||
          pointToSegmentDistXZ(x, z, c0[0], c0[2], c0[0] + 2.1 * edge, c0[2] + 2.4 * edge) < 4.5
        }
        trees={{ species: PARTICLES_STEPPE_SPECIES, variants: 2, impostors: false, maxDistance: 120, buildBudget: 4 }}
        grass={PARTICLES_AMBIENT_GRASS}
        target={domainCenter}
        extent={20}
        sunElevation={40}
        sunAzimuth={235}
        clouds={{ coverage: 0.32 }}
        terrainWarmupMs={250}
        terrain={PARTICLES_TERRAIN_SYNC}
        sky={{
          shadowDistance: 60,
          shadowMapSize: 2048,
          lighting: { sunIntensity: 3.4, environmentIntensity: 0.45, lightDistance: 60 },
          fogDensity: 0.00055
        }}
        onReady={(d) => {
          if (d?.sun) {
            d.sun.shadow.radius = 4.5
            d.sun.shadow.bias = -0.0008
            d.sun.shadow.normalBias = 0.04
            d.sun.shadow.intensity = 0.78
            d.sun.shadow.camera.layers.enable(1)
          }
          if (d?.terrain) d.terrain.object.position.y = -0.04
          stageRef.current = d
        }}
      />
      <primitive object={terrain} />
      <Jelly stageRef={stageRef} />
      <View
        position={[c0[0] + 2.1 * edge, c0[1] + 0.4 * edge, c0[2] + 2.4 * edge]}
        target={[c0[0], c0[1] - start.dropHeight - edge * 0.25, c0[2]]}
      />
    </>
  )
}

/** `?check`: the GPU vs CPU reference check instead of the sandbox. */
function Check() {
  const gl = useThree((s) => s.gl) as unknown as THREE.WebGPURenderer
  useEffect(() => void check(gl).then((text) => (hud.textContent = text)), [gl])
  return null
}

mount(
  params.has('check') ? <Check /> : <Scene />,
  { fov: 50, near: 0.1, far: 350_000 },
  // Reversed float depth: logarithmic writes frag_depth everywhere and loses early-Z (particles #51, common 83).
  { toneMapping: THREE.AgXToneMapping, toneMappingExposure: 0.95, depthBuffer: 'reversed' }
)
