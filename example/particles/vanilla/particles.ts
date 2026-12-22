import * as THREE from 'three/webgpu'
import { ParticleGrid, ParticleLighting, ParticleSystem } from 'threejs-particles'
import { classOf, createPanel, specOptions } from '../../shared/panel'
import { createDemoWorld, createGroundMaterial } from '../../shared/shared'
import {
  PARTICLES_AMBIENT_GRASS,
  PARTICLES_STEPPE_SPECIES,
  PARTICLES_TERRAIN_SYNC,
  createParticlesRenderer,
  pointToSegmentDistXZ
} from '../shared/webgpu-ready'
import {
  BONFIRE_FLAT_PAD,
  BONFIRE_SKY,
  BONFIRE_VIEW,
  FLAMES,
  GRID,
  HAZE,
  SMOKE,
  SPARKS,
  configureBonfireSky,
  createBonfireScene,
  createFireLight,
  panels,
  updateFireLight
} from '../shared/particles.panel'

// threejs-particles sandbox: a grounded bonfire (charred logs, blackbody ember bed, stone ring, scorched PBR earth,
// dusk threejs-sky with PMREM IBL, shadowed noise-flickering firelight) and four GPU particle systems (premultiplied
// blackbody flames, lit volumetric smoke with a plume grid, spark streaks, rising heat haze). Every option of every
// system is in the panel (particles.panel.ts lists the few left out, and why), with share-by-URL.
const hud = document.getElementById('hud')
const params = new URLSearchParams(location.search)
const { renderer: initRenderer } = await createParticlesRenderer(params, { toneMapping: THREE.AgXToneMapping })
const env = await createDemoWorld({
  omit: ['water', 'props', 'vehicles'],
  renderer: initRenderer,
  toneMapping: THREE.AgXToneMapping,
  near: 0.1,
  cameraPosition: BONFIRE_VIEW.position,
  target: BONFIRE_VIEW.target,
  flatPad: BONFIRE_FLAT_PAD,
  clearRadius: 21,
  exclude: (x, z) =>
    Math.hypot(x, z) < 20 || pointToSegmentDistXZ(x, z, 0, 0, BONFIRE_VIEW.position[0], BONFIRE_VIEW.position[2]) < 4.5,
  trees: { species: PARTICLES_STEPPE_SPECIES, variants: 1, impostors: false, maxDistance: 90, buildBudget: 4 },
  grass: { ...PARTICLES_AMBIENT_GRASS, maxDistance: 36 },
  terrainWarmupMs: 250,
  terrain: PARTICLES_TERRAIN_SYNC,
  bloom: { strength: 0.22, radius: 0.35, threshold: 1.35 },
  sky: {
    ...BONFIRE_SKY,
    elevation: 3.8,
    azimuth: 255,
    clock: { date: '2026-06-21T12:00:00Z', paused: true },
    clouds: { coverage: 0.38 },
    skyFog: true
  }
})
const { renderer, scene, camera, isWebGPU } = env
const controls = env.controls!
const sky = env.sky!
configureBonfireSky(sky, controls.target)
addEventListener('resize', () => {
  if (camera instanceof THREE.PerspectiveCamera) {
    camera.aspect = innerWidth / innerHeight
    camera.updateProjectionMatrix()
  }
  renderer.setSize(innerWidth, innerHeight)
})

const bonfire = createBonfireScene(createGroundMaterial)
scene.add(bonfire.object)
const fireLight = createFireLight()
scene.add(fireLight)

const lighting = new ParticleLighting()
const grid = new ParticleGrid(GRID)
const haze = new ParticleSystem({ ...HAZE, lighting })
const flames = new ParticleSystem({ ...FLAMES, lighting })
const smoke = new ParticleSystem({ ...SMOKE, lighting, grid })
const sparks = new ParticleSystem({ ...SPARKS, lighting, grid })
haze.object.renderOrder = 1
smoke.object.renderOrder = 2
flames.object.renderOrder = 3
sparks.object.renderOrder = 4
scene.add(haze.object, smoke.object, flames.object, sparks.object)

const heat = grid.splat(flames, 0, (p) => p.temperature.sub(400).max(0).div(1200).mul(0.02)) // heat per second
const cell = grid.cellSize()
const density = grid.splat(smoke, 1, (p) =>
  p.size
    .mul(p.size)
    .mul(p.size)
    .mul(0.2 / (cell.x * cell.y * cell.z))
    .mul(p.t.oneMinus())
)

const spec = panels['threejs-particles']
createPanel(
  [
    {
      name: 'threejs-particles',
      classes: [
        classOf('flames', flames, flames.options, specOptions(spec.flames)),
        classOf('smoke', smoke, smoke.options, specOptions(spec.smoke)),
        classOf('sparks', sparks, sparks.options, specOptions(spec.sparks)),
        classOf('haze', haze, haze.options, specOptions(spec.haze)),
        classOf('grid', grid, grid.options, specOptions(spec.grid))
      ]
    }
  ],
  { title: 'threejs-particles' }
)

Object.assign(window, { flames, smoke, sparks, haze, grid, sky, fireLight, bonfire, camera, controls, renderer, scene })

let last = performance.now(),
  fps = 60,
  t = 0
renderer.setAnimationLoop(() => {
  const now = performance.now()
  const dt = Math.min(0.1, (now - last) / 1000)
  last = now
  t += dt
  fps = fps * 0.95 + (1 / Math.max(1e-3, dt)) * 0.05
  bonfire.time.value = t % 1000
  updateFireLight(fireLight, t)
  env.update(dt)
  lighting.fromScene(scene)
  // One batched submission: emit + update for each system, the splats (P2G), then the grid resolve.
  const nodes = [
    ...haze.prepare(renderer, dt, camera),
    ...flames.prepare(renderer, dt, camera),
    ...smoke.prepare(renderer, dt, camera),
    ...sparks.prepare(renderer, dt, camera)
  ]
  if (isWebGPU) {
    renderer.compute([...nodes, heat, density, ...grid.resolvePasses(dt)])
    smoke.sort(renderer)
  }
  env.render()
  if (hud) {
    const slots = flames.capacity + smoke.capacity + sparks.capacity + haze.capacity
    hud.textContent = `${fps.toFixed(0)} fps · ${slots} particle slots`
  }
})
