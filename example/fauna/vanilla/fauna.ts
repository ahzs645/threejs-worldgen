import * as THREE from 'three/webgpu'
import {
  attribute,
  cameraPosition,
  distance,
  exp,
  float,
  max,
  mix,
  mx_noise_float,
  normalWorld,
  positionWorld,
  smoothstep,
  uniform,
  vec3
} from 'three/tsl'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { createSample } from 'threejs-biomes'
import { loadBlenderAssets } from 'threejs-city'
import { FISH_SPECIES, Fauna, Fish } from 'threejs-fauna'
import { classOf, createPanel, specOptions } from '../../shared/panel'
import { panels } from '../shared/fauna.panel'
import {
  BLENDER_LIVESTOCK_IDS,
  causticPattern,
  createCoastalFlora,
  createGallerySeabed,
  createGalleryWaterSurface,
  createMarineSnow,
  createUnderwaterDome,
  createUnderwaterEnvironment,
  mountLivestockHerd,
  type CoastalFloraHandle
} from '../shared/fauna-scene'
import { createDemoWorld, detectWebGPU, getDemoLoader, warmGrassAsync, yieldToMain } from '../../shared/shared'
import { applyCleanChromeFromSearch, installDemoShot } from '../../shared/demo-shot'

// Sandbox for threejs-fauna. Default: every fish species swimming in place underwater with PMREM IBL,
// vertical Beer-Lambert depth fog, animated caustics and marine snow. `?world`: coastal river-mouth
// ecosystem with threejs-sky, WorldTerrain PBR riverbed/banks, refractive threejs-water, fish shadows,
// underwater caustics and terrain-clamped underwater camera bounds.
const params = new URLSearchParams(location.search)
applyCleanChromeFromSearch()
const isWorld = params.has('world')
const hud = document.getElementById('hud')
const demoLoader = getDemoLoader()
const rendererTask = isWorld ? null : demoLoader.task('renderer', 20, 'Initializing WebGPU renderer…')

// detectWebGPU retries a cold-start null adapter; three gives up after one and silently runs WebGL2 (fauna #03).
const renderer = new THREE.WebGPURenderer({ antialias: true, alpha: false, forceWebGL: !(await detectWebGPU(params)) })
renderer.toneMapping = THREE.AgXToneMapping
renderer.toneMappingExposure = 1.05
renderer.shadowMap.enabled = true
renderer.shadowMap.type = THREE.PCFShadowMap
document.body.appendChild(renderer.domElement)
await renderer.init().catch((err) => {
  demoLoader.fail(err)
  throw err
})
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5))
renderer.setSize(innerWidth, innerHeight)
rendererTask?.done('WebGPU renderer ready')
await yieldToMain()

const scene = new THREE.Scene()
const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, isWorld ? 0.2 : 0.03, isWorld ? 350_000 : 80)
const controls = new OrbitControls(camera, renderer.domElement)
controls.enableDamping = true
if (isWorld) controls.maxDistance = 350_000
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight
  camera.updateProjectionMatrix()
  renderer.setSize(innerWidth, innerHeight)
})
const spec = panels['threejs-fauna']

if (isWorld) await worldMode()
else await gallery()

async function gallery() {
  const underwaterEnv = createUnderwaterEnvironment(renderer)
  scene.environment = underwaterEnv.texture
  scene.environmentIntensity = 1.15
  scene.background = new THREE.Color('#093c52')
  scene.fog = new THREE.FogExp2('#0b4861', 0.088)

  const sun = new THREE.DirectionalLight('#d8f8ff', 3.4)
  sun.position.set(2.4, 7.5, 3.6)
  sun.castShadow = true
  sun.shadow.mapSize.set(2048, 2048)
  sun.shadow.bias = -0.0005
  sun.shadow.normalBias = 0.02
  Object.assign(sun.shadow.camera, { left: -3.5, right: 3.5, top: 3.5, bottom: -3.5, near: 1, far: 20 })
  scene.add(sun, new THREE.HemisphereLight('#7ce6f6', '#163a47', 1.15))

  const uTime = uniform(0)
  const dome = createUnderwaterDome(48, uTime, uniform(1))
  scene.add(dome)

  const seabed = createGallerySeabed(uTime)
  scene.add(seabed)

  const waterSurface = createGalleryWaterSurface(1.98, uTime)
  scene.add(waterSurface)

  const snow = createMarineSnow(320, [7.5, 4.5, 6.5], uTime, uniform(2.55))
  scene.add(snow)

  const ids = Object.keys(FISH_SPECIES)
  const fishTask = demoLoader.task('fish', 80, 'Generating fish species gallery…')
  const fishes: Fish[] = []
  let sliceStart = performance.now()
  for (let i = 0; i < ids.length; i++) {
    const preset = ids[i]
    fishTask.update(i / Math.max(1, ids.length), `Generating ${preset} (${i + 1}/${ids.length})…`)
    fishes.push(await Fish.create({ renderer, scene, preset, seed: i + 1 }))
    if (performance.now() - sliceStart >= 12) {
      await yieldToMain()
      sliceStart = performance.now()
    }
  }
  fishTask.done('Fish gallery ready')
  fishes.forEach((f, i) => {
    // Gallery: each fish shown about 0.6 m long so small and large species compare by shape.
    const k = 0.6 / FISH_SPECIES[ids[i]].length
    f.object.scale.setScalar(k)
    f.object.position.set((i % 4) * 0.9 - 1.35, 1.4 - Math.floor(i / 4) * 0.7, 0)
    f.object.rotation.y = Math.PI / 2
  })
  camera.position.set(0, 0.7, 3.4)
  controls.target.set(0, 0.7, 0)
  installDemoShot({ camera, controls, scene, renderer, extras: { fishes, ids } })
  const all = {
    set: (input: object) => {
      for (const f of fishes) f.set(input)
    }
  }
  createPanel(
    [
      {
        name: 'threejs-fauna',
        classes: [
          classOf('all fish', all, { speed: 1, turn: 0 }, { ranges: { speed: [0, 4], turn: [-1, 1] } }),
          ...fishes.map((f, i) => classOf(`Fish: ${ids[i]}`, f, f.settings, specOptions(spec.Fish)))
        ]
      }
    ],
    { title: 'threejs-fauna' }
  )

  const start = performance.now()
  let dismissFrame = 0
  renderer.setAnimationLoop(() => {
    const t = (performance.now() - start) / 1000
    uTime.value = t
    for (const f of fishes) f.uniforms.caustics.value.set(0.32, t)
    controls.update()
    // Keep camera underwater between the seabed and the rippled surface above.
    if (camera.position.y < -0.35) {
      camera.position.y = -0.35
      camera.lookAt(controls.target)
    } else if (camera.position.y > 1.78) {
      camera.position.y = 1.78
      camera.lookAt(controls.target)
    }
    dome.position.copy(camera.position)
    if (demoLoader.visible && !demoLoader.failed) {
      if (dismissFrame === 0) demoLoader.set(0.98, 'Compiling WebGPU shaders…')
      dismissFrame++
    }
    renderer.render(scene, camera)
    if (demoLoader.visible && !demoLoader.failed && dismissFrame >= 2 && !demoLoader.hasPendingTasks()) {
      demoLoader.done()
    }
    if (hud) hud.textContent = `${ids.length} species · one InstancedMesh each`
  })
  addEventListener('beforeunload', () => underwaterEnv.dispose())
}

async function worldMode() {
  const center: [number, number] = [0, 0]
  const underwaterEnv = createUnderwaterEnvironment(renderer)
  camera.position.set(-28, 20, 48)
  controls.target.set(25, 0.4, 0)
  controls.maxDistance = 350_000
  controls.update()

  const faunaTask = demoLoader.task('fauna', 15, 'Waiting to populate fish & birds…')
  const livestockTask = demoLoader.task('livestock', 15, 'Waiting for livestock herd…')
  const floraTask = demoLoader.task('flora', 15, 'Preparing coastal vegetation…')

  const env = await createDemoWorld({
    omit: ['trees', 'scatter', 'grass', 'props', 'vehicles'],
    renderer,
    scene,
    camera,
    controls,
    seed: 26,
    near: 0.1,
    exposure: 1.05,
    loading: { taskId: 'world', weight: 55, autoDone: false },
    terrainWarmupMs: 250,
    water: { prepass: true, riverMaxDistance: 2000 },
    terrain: {
      buildBudget: 12,
      jobsPerWorker: 4,
      castShadow: false,
      receiveShadow: true,
      material: { detail: 1.2, detailScale: 1.5, bump: 1.4, detailDistance: 260 }
    },
    sky: {
      elevation: 36,
      azimuth: 145,
      shadowRange: 65,
      shadowDistance: 120,
      shadowMapSize: 2048,
      clock: { date: '2026-08-12T15:30:00Z', paused: true },
      lighting: {
        shadows: true,
        lightDistance: 120,
        fog: true,
        fogDensity: 0.00045,
        environment: true,
        environmentIntensity: 0.72,
        autoExposure: false
      },
      skyFog: true
    }
  })
  const world = env.world!
  const frame = world.frame
  const origin = world.frame.origin
  const sky = env.sky!
  const terrain = env.terrain!
  const prepass = env.waterPrepass
  const ocean = env.ocean!
  const rivers = env.rivers!
  rivers.set({ absorption: [0.58, 0.24, 0.15], scatterColor: '#134248' })
  let skyEnvTex = scene.environment

  const uTime = uniform(0)
  const uSubmersion = uniform(0)
  const uWaterLevel = uniform(world.options.seaLevel)
  const underwaterDome = createUnderwaterDome(9000, uTime, uSubmersion)
  underwaterDome.visible = false
  scene.add(underwaterDome)

  // Enrich submerged riverbeds & shallow shelves with procedural gravel variation + animated sunlight caustics.
  // Evaluated unconditionally outside any `If` so WGSL derivative control flow stays uniform.
  const baseTerrainColor = terrain.material.colorNode
  if (baseTerrainColor) {
    const climate = attribute<'vec4'>('climate', 'vec4')
    const aboveSea = climate.x
    const river = climate.z
    const submerged = max(float(1).sub(smoothstep(-0.35, 0.12, aboveSea)), smoothstep(0.18, 0.36, river))
    const distFade = float(1).sub(smoothstep(18, 90, distance(positionWorld, cameraPosition)))
    const gravelFine = mx_noise_float(vec3(positionWorld.x.mul(14), 0, positionWorld.z.mul(14)))
    const gravelCoarse = mx_noise_float(vec3(positionWorld.x.mul(3.8), 1.7, positionWorld.z.mul(3.8)))
    const gravel = gravelCoarse.mul(0.14).add(gravelFine.mul(0.09)).mul(distFade)
    const gravelZone = max(smoothstep(0.12, 0.45, river), float(1).sub(smoothstep(-0.2, 0.9, aboveSea)))

    const depthBelow = max(float(0), aboveSea.negate()).add(river.mul(0.75))
    const depthAtten = exp(depthBelow.mul(-0.55))
    const caustWeight = mix(float(0.12), float(0.45), uSubmersion)
    const caust = causticPattern(positionWorld.xz.mul(0.9), uTime)
      .mul(submerged)
      .mul(depthAtten)
      .mul(smoothstep(0.1, 0.65, normalWorld.y))
      .mul(distFade)
      .mul(caustWeight)

    const enriched = baseTerrainColor
      .mul(float(1).add(gravel.mul(gravelZone)))
      .mul(float(1).add(caust.mul(0.55)))
      .add(vec3(0.05, 0.14, 0.16).mul(caust.mul(0.16)))
    terrain.material.colorNode = enriched
    terrain.material.needsUpdate = true
  }

  const snow = createMarineSnow(300, [14, 7, 14], uTime, uWaterLevel)
  snow.visible = false
  scene.add(snow)

  faunaTask.update(0.3, 'Populating fish schools & bird flocks…')
  const fauna = await Fauna.create({
    camera,
    scene,
    renderer,
    world,
    origin,
    predators: [{ object: camera, radius: 3 }],
    fish: { castShadow: true, receiveShadow: true },
    birds: { castShadow: true, receiveShadow: true }
  })
  faunaTask.done('Wildlife ready')
  const livestockGroup = new THREE.Group()
  livestockGroup.name = 'BlenderLivestock'
  scene.add(livestockGroup)
  livestockTask.update(0.3, 'Loading livestock GLBs…')
  const templates = await loadBlenderAssets(BLENDER_LIVESTOCK_IDS, { fallback: false }).catch(() => new Map())
  const livestockCenter = mountLivestockHerd(livestockGroup, templates, frame, world.options.seaLevel)
  livestockTask.done('Livestock ready')
  const flora: CoastalFloraHandle = await createCoastalFlora({
    world,
    frame,
    origin,
    camera,
    scene,
    renderer,
    sun: env.sun,
    livestockCenter,
    cameraPoints: [[-28, 48]],
    onProgress: (f, d) => floraTask.update(f * 0.8, d)
  })
  flora.setOrigin(origin)
  await warmGrassAsync(flora.grass, 200, (f, d) => floraTask.update(0.8 + f * 0.2, d))
  flora.scatter.update(14)
  floraTask.done('Coastal habitat ready')
  Object.assign(globalThis, {
    fauna,
    THREE,
    renderer,
    world,
    terrain,
    sky,
    ocean,
    rivers,
    camera,
    controls,
    livestockGroup,
    flora
  })
  installDemoShot({
    camera,
    controls,
    scene,
    renderer,
    follow: env.follow,
    setSun: env.setSun,
    setNight: env.setNight,
    setWeather: env.setWeather,
    extras: { fauna, livestockGroup, flora }
  })

  // A layer per kind; its settings minus the predators (the camera: not JSON, and skipped in the panel).
  const kind = (name: 'fish' | 'birds') => ({ set: (input: object) => fauna.set({ [name]: input }) })
  createPanel(
    [
      {
        name: 'threejs-fauna',
        classes: [
          classOf(
            'FishSchools',
            kind('fish'),
            { ...fauna.layers.fish?.settings, predators: [] },
            specOptions(spec.FishSchools)
          ),
          classOf(
            'BirdFlocks',
            kind('birds'),
            { ...fauna.layers.birds?.settings, predators: [] },
            specOptions(spec.BirdFlocks)
          )
        ]
      }
    ],
    { title: 'threejs-fauna' }
  )

  const sample = createSample(8)
  const camSample = createSample(8)
  const underwaterShallow = new THREE.Color('#0c4c63')
  const underwaterDeep = new THREE.Color('#06283a')
  const underwaterFog = new THREE.Color()
  const skyFog = new THREE.Color()

  const safeGroundY = (x: number, z: number) => {
    let maxH = frame.height(center[0] + x, center[1] + z)
    for (const [ox, oz] of [
      [0.4, 0],
      [-0.4, 0],
      [0, 0.4],
      [0, -0.4]
    ]) {
      const h = frame.height(center[0] + x + ox, center[1] + z + oz)
      if (h > maxH) maxH = h
    }
    return maxH
  }

  const start = performance.now()
  let last = start
  let dismissFrame = 0
  renderer.setAnimationLoop(() => {
    const now = performance.now()
    const dt = Math.min(0.1, Math.max(0, (now - last) / 1000))
    last = now
    uTime.value = (now - start) / 1000

    controls.update()
    // Clamp camera & target cleanly above the riverbed/terrain skirts so close-ups never clip ground.
    const minTargetY = frame.height(center[0] + controls.target.x, center[1] + controls.target.z) + 0.12
    if (controls.target.y < minTargetY) controls.target.y = minTargetY
    const minCamY = safeGroundY(camera.position.x, camera.position.z) + 0.35
    if (camera.position.y < minCamY) {
      camera.position.y = minCamY
      camera.lookAt(controls.target)
    }

    frame.sample(center[0] + camera.position.x, center[1] + camera.position.z, camSample, 1)
    const waterLevelAtCam = Number.isNaN(camSample.waterLevel) ? world.options.seaLevel : camSample.waterLevel
    const depthBelow = Math.max(0, waterLevelAtCam - camera.position.y)
    const submersion = THREE.MathUtils.smoothstep(waterLevelAtCam - camera.position.y, -0.05, 0.18)

    env.update(dt)
    if (scene.environment && scene.environment !== underwaterEnv.texture) {
      skyEnvTex = scene.environment
      ocean.set({ environment: skyEnvTex })
      rivers.set({ environment: skyEnvTex })
    }

    scene.environment = submersion > 0.5 ? underwaterEnv.texture : skyEnvTex
    scene.environmentIntensity = THREE.MathUtils.lerp(0.72, 1.15, submersion)
    uSubmersion.value = submersion
    uWaterLevel.value = waterLevelAtCam

    const showSky = submersion < 0.96
    sky.dome.visible = showSky
    sky.clouds.object.visible = showSky
    sky.stars.object.visible = showSky
    underwaterDome.visible = submersion > 0.01
    underwaterDome.position.copy(camera.position)
    snow.visible = submersion > 0.01

    if (scene.fog instanceof THREE.FogExp2) {
      skyFog.copy(scene.fog.color)
      underwaterFog.copy(underwaterShallow).lerp(underwaterDeep, THREE.MathUtils.clamp(depthBelow / 10, 0, 1))
      scene.fog.color.copy(skyFog).lerp(underwaterFog, submersion)
      scene.fog.density = THREE.MathUtils.lerp(0.00045, 0.048, submersion)
    }

    if (submersion < 0.98) prepass?.update(renderer, scene)
    if (demoLoader.visible && !demoLoader.failed) {
      if (dismissFrame === 0) demoLoader.set(0.98, 'Compiling WebGPU shaders…')
      dismissFrame++
    }
    renderer.render(scene, camera)
    if (demoLoader.visible && !demoLoader.failed && dismissFrame >= 2 && !demoLoader.hasPendingTasks()) {
      demoLoader.done()
    }

    const t = controls.target
    frame.sample(center[0] + t.x, center[1] + t.z, sample, 1)
    const f = fauna.layers.fish?.stats,
      b = fauna.layers.birds?.stats
    if (hud)
      hud.textContent = [
        `fish: ${f?.animals ?? 0} in ${f?.groups ?? 0} schools · ${f?.pending ?? 0} tiles pending`,
        `birds: ${b?.animals ?? 0} in ${b?.groups ?? 0} flocks`,
        `target: ${sample.waterLevel === sample.waterLevel ? `${(sample.waterLevel - sample.elevation).toFixed(1)} m of ${sample.river > 0.25 ? 'river' : 'sea'} water` : 'dry'} · ${sample.temperature.toFixed(1)} °C`
      ].join('\n')
  })

  addEventListener('beforeunload', () => {
    flora.dispose()
    underwaterEnv.dispose()
    env.dispose()
  })
}
