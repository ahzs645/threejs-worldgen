import * as THREE from 'three/webgpu'
import { FluidSurface, MPMSolver } from 'threejs-particles'
import { createDemoWorld } from '../../shared/shared'
import { createPanel, classOf, specOptions } from '../../shared/panel'
import { panels } from '../shared/mpm.panel'
import {
  PARTICLES_AMBIENT_GRASS,
  PARTICLES_STEPPE_SPECIES,
  PARTICLES_TERRAIN_SYNC,
  createParticlesRenderer,
  pointToSegmentDistXZ
} from '../shared/webgpu-ready'
import {
  JELLY_SURFACE,
  buildTerrain,
  check,
  jellyContactShadow,
  jellyScene,
  jellyShadowCaster,
  jellyStats
} from '../shared/mpm-scene'

// threejs-particles MPM sandbox: an MLS-MPM jelly block dropped onto biomes terrain, bouncing and settling.
// Drawn by default as a glossy, refractive crimson gelatin FluidSurface with threejs-sky IBL, PCF shadows, soft contact
// shadow and procedural PBR terrain (`showParticles` switches to raw lit sphere impostors). Every solver option is in
// the shared panel (mpm.panel.ts); the demo folder re-drops the block. `?block=46` drops 97k particles, `?drop=` sets
// the drop height, `?particles` starts in debug sphere view, `?check` runs the GPU vs CPU reference check.
const hud = document.getElementById('hud')!
const params = new URLSearchParams(location.search)
const { renderer } = await createParticlesRenderer(params, {
  // Reversed float depth: logarithmic writes frag_depth everywhere and loses early-Z (particles #51, common 83).
  depthBuffer: 'reversed',
  toneMapping: THREE.AgXToneMapping,
  exposure: 0.95
})

if (params.has('check')) hud.textContent = await check(renderer)
else await sandbox()

async function sandbox() {
  const { world, DX, RES, span, origin, config, dropAt } = jellyScene()
  const cx0 = origin[0] + span / 2
  const cz0 = origin[2] + span / 2
  const cy0 = world.height(cx0, cz0)
  const domainTarget = new THREE.Vector3(cx0, cy0, cz0)
  const view = {
    block: Number(params.get('block') ?? 24),
    dropHeight: Number(params.get('drop') ?? 1),
    follow: false,
    showParticles: params.has('particles')
  }
  const center = () => dropAt(view.block, view.dropHeight)
  const c0 = center(),
    edge = (view.block * DX) / 2

  const stage = await createDemoWorld({
    omit: ['props', 'vehicles'],
    renderer,
    world,
    near: 0.1,
    cameraPosition: [c0[0] + 2.1 * edge, c0[1] + 0.4 * edge, c0[2] + 2.4 * edge],
    target: [c0[0], c0[1] - view.dropHeight - edge * 0.25, c0[2]],
    clearCenter: [cx0, cz0],
    clearRadius: Math.max(21, span * 0.72),
    exclude: (x, z) =>
      Math.max(Math.abs(x - cx0), Math.abs(z - cz0)) < span * 0.5 + 3.5 ||
      pointToSegmentDistXZ(x, z, c0[0], c0[2], c0[0] + 2.1 * edge, c0[2] + 2.4 * edge) < 4.5,
    trees: { species: PARTICLES_STEPPE_SPECIES, variants: 2, impostors: false, maxDistance: 120, buildBudget: 4 },
    grass: PARTICLES_AMBIENT_GRASS,
    terrainWarmupMs: 250,
    terrain: PARTICLES_TERRAIN_SYNC,
    sky: {
      elevation: 40,
      azimuth: 235,
      shadowRange: 20,
      shadowDistance: 60,
      shadowMapSize: 2048,
      clouds: { coverage: 0.32 },
      lighting: { sunIntensity: 3.4, environmentIntensity: 0.45, lightDistance: 60 },
      fogDensity: 0.00055
    }
  })
  const { scene } = stage
  const camera = stage.camera as THREE.PerspectiveCamera
  const controls = stage.controls!
  if (stage.sun) {
    stage.sun.shadow.radius = 4.5
    stage.sun.shadow.bias = -0.0008
    stage.sun.shadow.normalBias = 0.04
    stage.sun.shadow.intensity = 0.78
    stage.sun.shadow.camera.layers.enable(1)
  }
  if (stage.terrain) stage.terrain.object.position.y = -0.04
  stage.follow(domainTarget)
  scene.add(buildTerrain(world, origin, DX, RES[0], 24))

  const mpm = new MPMSolver(renderer, { ...config, height: world.height })
  mpm.object.visible = view.showParticles && mpm.supported
  scene.add(mpm.object)

  const fluid = new FluidSurface(mpm, { ...JELLY_SURFACE, envMap: scene.environment })
  fluid.object.visible = !view.showParticles && mpm.supported
  scene.add(fluid.object)

  const shadowCaster = jellyShadowCaster(mpm)
  shadowCaster.object.visible = !view.showParticles && mpm.supported
  scene.add(shadowCaster.object)

  const contactShadow = jellyContactShadow(mpm, world)
  contactShadow.object.visible = mpm.supported
  scene.add(contactShadow.object)

  const drop = () => {
    mpm.clear()
    const half = (view.block * DX) / 4 // `block` particles per edge at Δx/2 spacing
    mpm.emit({ center: center(), size: [half, half, half] })
  }
  drop()

  const gui = createPanel(
    [
      {
        name: 'threejs-particles',
        classes: [classOf('MPMSolver', mpm, mpm.options, specOptions(panels['threejs-particles'].MPMSolver))]
      }
    ],
    { title: 'threejs-particles · MPM' }
  )
  const demo = gui.addFolder('demo')
  demo.add(view, 'block', 8, Math.round(Math.cbrt(mpm.capacity)), 1).name('block (particles per edge)')
  demo.add(view, 'dropHeight', 0, 8, 0.1).name('drop height (m)')
  demo.add(view, 'follow').name('domain follows camera target')
  demo.add(view, 'showParticles').name('show particles')
  demo.add({ drop }, 'drop').name('drop the block')

  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight
    camera.updateProjectionMatrix()
    renderer.setSize(innerWidth, innerHeight)
  })
  Object.assign(window, {
    mpm,
    fluid,
    stage,
    shadowCaster,
    contactShadow,
    world,
    camera,
    controls,
    renderer,
    scene,
    view
  })

  const { stats, measure, hud: status } = jellyStats(mpm, world, renderer)
  let reading = false,
    lastRead = 0
  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight
    camera.updateProjectionMatrix()
    renderer.setSize(innerWidth, innerHeight)
  })
  Object.assign(window, { mpmStats: stats })

  let last = performance.now(),
    fps = 60
  renderer.setAnimationLoop(() => {
    const now = performance.now()
    const dt = Math.min(0.1, (now - last) / 1000)
    last = now
    fps = fps * 0.95 + (1 / Math.max(1e-3, dt)) * 0.05
    controls.update()
    if (view.follow) mpm.center(controls.target.x, controls.target.y, controls.target.z)
    mpm.step(1 / 60) // fixed step: deterministic, and slow motion rather than instability when frames drop

    const showRaw = view.showParticles && mpm.supported
    mpm.object.visible = showRaw
    fluid.object.visible = !view.showParticles && mpm.supported
    shadowCaster.object.visible = !view.showParticles && mpm.supported
    contactShadow.object.visible = mpm.supported
    shadowCaster.sync()
    contactShadow.sync()
    const o = mpm.options.origin
    const cx = o[0] + span / 2
    const cz = o[2] + span / 2
    domainTarget.set(cx, world.height(cx, cz), cz)
    stage.update(dt, domainTarget)

    if (fluid.object.visible) {
      fluid.lighting.fromScene(scene)
      fluid.setEnvironment(scene.environment)
      fluid.render(renderer, camera)
    }
    stage.render()
    if (mpm.supported && !reading && now - lastRead > 3500) {
      lastRead = now
      reading = true
      void measure().finally(() => (reading = false))
    }
    hud.textContent = status(fps)
  })
}
