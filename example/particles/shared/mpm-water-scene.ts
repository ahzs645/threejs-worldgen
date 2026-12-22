import * as THREE from 'three/webgpu'
import {
  Fn,
  abs,
  clamp,
  cos,
  dFdx,
  dFdy,
  dot,
  exp,
  float,
  floor,
  fract,
  fwidth,
  length,
  max,
  mix,
  mx_fractal_noise_float,
  mx_noise_float,
  mx_worley_noise_vec2,
  normalGeometry,
  normalMap,
  normalView,
  normalWorld,
  normalize,
  positionLocal,
  positionView,
  positionWorld,
  pow,
  select,
  sin,
  smoothstep,
  texture,
  transformNormalToView,
  uniform,
  vec2,
  vec3
} from 'three/tsl'
import {
  MPMReference,
  MPMSolver,
  type PuddleField,
  type SplashEmitter,
  WATER_PRESETS,
  groundAt,
  type MPMEmit,
  type MPMInput,
  type ParticleInput,
  type ParticleSystem
} from 'threejs-particles'
import { Sky } from 'threejs-sky'
import {
  DEMO_GLOBE_ATMOSPHERE,
  DEMO_GLOBE_CLOUDS,
  DEMO_GLOBE_PLANET_CENTER,
  DEMO_GLOBE_RADIUS,
  createGlobeTerrain,
  createGlobeWorld,
  setGlobeSkySun,
  syncGlobeTerrain,
  updateGlobeClipPlanes
} from '../../shared/globe'

// The scene of the MPM water sandboxes (mpm-water.ts and mpm-water-r3f.tsx): the terrain (a ledge with a channel and a
// plunge pool, hollows that fill with puddles), the overcast sky, the ground shader, the dam break, the waterfall, the
// rain, one frame of the simulation, and the GPU vs CPU check behind `?check`.

// ---- terrain: rolling ground falling gently towards +z, a few hollows, and a 0.6 m ledge with a channel and plunge pool ----

/** z of the ledge face at x: an irregular earth bank, not a straight wall. */
const lip = (x: number) => -1.1 + 0.1 * Math.sin(1.3 * x + 0.4) + 0.04 * Math.sin(3.7 * x + 1.1)
const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t))
const dip = (x: number, z: number, cx: number, cz: number, r: number, d: number) =>
  -d * Math.exp(-((x - cx) ** 2 + (z - cz) ** 2) / (r * r))
export function height(x: number, z: number): number {
  // (the face is sharpest where the stream leaves it, so the jet springs clear rather than sliding down a slope)
  const L = lip(x),
    width = 0.16 + 0.06 * Math.sin(2.3 * x) - 0.09 * Math.exp(-((x - 0.6) ** 2) / 0.08)
  const ledge = (0.62 - 0.05 * Math.cos(1.7 * (x - 0.6))) * smooth((L - z) / width + 0.5) // lowest where the stream crosses
  const roll =
    0.04 * Math.sin(0.9 * x + 0.3) * Math.cos(0.7 * z) +
    0.015 * Math.sin(2.1 * x - 1.3 * z + 0.7) +
    0.008 * Math.sin(5.3 * x + 3.1 * z)
  const hollows =
    dip(x, z, -0.45, 1.05, 0.38, 0.07) +
    dip(x, z, 1.15, 1.35, 0.3, 0.06) +
    dip(x, z, 0.25, 1.85, 0.26, 0.045) +
    dip(x, z, -1.5, 1.7, 0.4, 0.05)
  const plunge = dip(x, z, 0.6, lip(0.6) + 0.28, 0.3, 0.16) - dip(x, z, 0.1, lip(0.6) + 0.42, 0.28, 0.07) // and a low berm on its far side
  // A groove on the plateau that notches the lip (ending at the top of the face, so the face below is no chute).
  const channel = -0.07 * Math.exp(-((x - 0.6) ** 2) / 0.012) * smooth((L + 0.02 - z) / 0.08 + 0.5)
  // The stream leaves the plunge pool in a shallow meandering bed running off the near edge.
  const bed =
    -0.13 * Math.exp(-((x - 0.6 - 0.22 * Math.sin(1.4 * z + 0.9)) ** 2) / 0.012) * smooth((z - lip(0.6) - 0.5) / 0.3)
  return roll - 0.05 * z + ledge + hollows + plunge + channel + bed
}

/** The solver domain: 4.8 × 2.4 × 4.8 m at Δx = 5 cm. */
export const DX = 0.05,
  RES: [number, number, number] = [96, 48, 96]
export const span = RES[0] * DX
export const origin: [number, number, number] = [-span / 2, -0.45, -span / 2]

/** The sandboxes' settings (the demo folder); `params` is the page's URL search. */
export function waterView(params: URLSearchParams) {
  return {
    rain: params.get('rain') !== '0',
    rainRate: 14,
    puddleSpeed: 20,
    waterfall: params.get('fall') !== '0',
    flow: 1.3,
    damBreak: params.get('dam') !== '0',
    streamWet: 1
  }
}
export type WaterView = ReturnType<typeof waterView>

/** The solver settings (open sides: water running off them is retired) for the clear or the muddy preset. */
export function waterConfig(muddy: boolean): MPMInput {
  const preset = muddy ? WATER_PRESETS.muddy : WATER_PRESETS.clear
  return {
    capacity: 65536,
    resolution: RES,
    cellSize: DX,
    origin,
    maxSpeed: 6,
    friction: 0.05,
    walls: false,
    substeps: 2,
    maxSubsteps: 10,
    materials: { water: preset.material }
  }
}

/** Puddles over the domain (same cells as the solver's node columns). */
export const puddleOptions = {
  resolution: [RES[0], RES[2]] as [number, number],
  cellSize: DX,
  origin: [origin[0], origin[2]] as [number, number],
  flowSpeed: 0.05,
  infiltration: 6,
  evaporation: 0.4,
  wetTime: 30,
  dryTime: 240
}

/** The splashes' starting settings (the area follows the camera target). */
export const splashOptions = (view: WaterView) => ({
  rain: view.rainRate,
  splashes: 6,
  radius: 1.6,
  center: [0.3, 1.1] as [number, number],
  particles: [4, 7] as [number, number],
  speed: 1.45
})

/**
 * Overcast rain-storm stage: `threejs-sky` physical atmosphere + low stratus/cumulus overcast cloud deck,
 * prefiltered PMREM environment IBL, fog, and a soft shadow-casting sun. Added to `scene`; `skyAvg` is
 * the sky's mean colour (the fluid surface's ambient light).
 */
export function waterStage(renderer: THREE.WebGPURenderer, scene: THREE.Scene, camera?: THREE.Camera) {
  const targetVec = new THREE.Vector3(0.15, 0.1, -0.25)
  const world = createGlobeWorld({ flatPad: { radius: 24, falloff: 65, elevation: -0.45 } })
  const activeCamera = camera ?? new THREE.PerspectiveCamera(50, 1, 0.03, 350_000)
  const terrain = createGlobeTerrain(world, activeCamera, scene, { castShadow: false })
  const sky = new Sky({
    renderer,
    scene,
    camera: activeCamera,
    world,
    clock: { date: '2026-06-21T12:00:00Z', paused: true },
    observer: {
      frame: 'planet',
      planetCenter: DEMO_GLOBE_PLANET_CENTER,
      latitude: 90,
      longitude: 0
    },
    atmosphere: DEMO_GLOBE_ATMOSPHERE,
    clouds: {
      ...DEMO_GLOBE_CLOUDS,
      coverage: 0.82,
      density: 1.1,
      stratus: { amount: 1.2, altitude: [950, 1650], size: [2500, 5000] },
      cumulus: { amount: 0.65, altitude: [1200, 2100], size: [700, 2200] },
      depth: 1800
    },
    lighting: {
      shadows: true,
      lightDistance: 12,
      sunIntensity: 1.6,
      environmentIntensity: 0.6,
      environmentFacesPerFrame: 6,
      fog: false,
      autoExposure: false
    }
  })
  setGlobeSkySun(sky, 58, 225)

  const sun = sky.sun
  sun.shadow.mapSize.set(2048, 2048)
  sun.shadow.radius = 3
  sun.shadow.bias = -0.0005
  sun.shadow.normalBias = 0.015
  Object.assign(sun.shadow.camera, { left: -4.2, right: 4.2, top: 4.2, bottom: -4.2, near: 1, far: 24 })
  sun.shadow.camera.updateProjectionMatrix()
  sky.follow(targetVec)
  sky.update(0)
  syncGlobeTerrain(terrain, world, sky.state.sunDirection)

  const localFog = new THREE.Fog('#c9cfd3', 18, 120)
  scene.fog = localFog

  const skyAvg = new THREE.Color('#aeb8c0').multiplyScalar(1.32)
  const update = (dt = 0) => {
    if (camera instanceof THREE.PerspectiveCamera) {
      updateGlobeClipPlanes(camera, DEMO_GLOBE_PLANET_CENTER, DEMO_GLOBE_RADIUS, 0.03)
    }
    const camAlt = Math.max(0, sky.state.altitude)
    scene.fog = camAlt > 400 ? null : localFog
    sky.update(dt)
    syncGlobeTerrain(terrain, world, sky.state.sunDirection)
    terrain.update()
  }
  const remove = () => {
    terrain.dispose()
    sky.dispose()
    scene.environment = scene.fog = null
  }
  return { sun, sky, terrain, skyAvg, update, remove }
}

/**
 * A distant forest horizon in the sky's environment map, so the water, puddles and IBL reflect a treeline rather than
 * bare sky: a hazy far ridge and a darker conifer treeline (seamless 360° noise silhouettes), multiplied over what the
 * sky capture drew behind them so they keep the sky's brightness and tint. Below the horizon the sky's own ground stays.
 */
export function addEnvironmentTreeline(sky: Sky | null): void {
  if (!sky || sky.dayNight.envScene.getObjectByName('treeline')) return
  const env = sky.dayNight.envScene
  const m = new THREE.MeshBasicNodeMaterial({
    side: THREE.BackSide,
    transparent: true,
    depthTest: false,
    depthWrite: false
  })
  m.blending = THREE.CustomBlending
  m.blendSrc = THREE.DstColorFactor // result = sky × colour
  m.blendDst = THREE.ZeroFactor
  m.fog = false
  const dir = normalize(positionLocal)
  const h = dir.xz.div(max(length(dir.xz), 1e-4)) // azimuth on the unit circle: seamless
  const spires = (scale: number, seed: number, p: number) =>
    pow(
      max(
        mx_noise_float(vec3(h.mul(scale), seed))
          .mul(0.5)
          .add(0.5),
        1e-4
      ),
      p
    )
  const farLine = float(0.075)
    .add(mx_fractal_noise_float(vec3(h.mul(2.8), 1.4), 3, 2, 0.5).mul(0.04))
    .add(pow(max(abs(mx_noise_float(vec3(h.mul(36), 5.2))), 1e-4), 0.7).mul(0.018))
  const nearLine = float(0.045)
    .add(mx_noise_float(vec3(h.mul(4.2), 7.8)).mul(0.025))
    .add(spires(38, 11.3, 1.5).mul(0.05))
    .add(spires(86, 19.1, 1.8).mul(0.03))
  const aa = max(fwidth(dir.y), 0.0025)
  const farCov = float(1)
    .sub(smoothstep(farLine.sub(aa), farLine.add(aa), dir.y))
    .mul(0.85)
  const nearCov = float(1).sub(smoothstep(nearLine.sub(aa), nearLine.add(aa), dir.y))
  const trees = mix(mix(vec3(1), vec3(0.55, 0.62, 0.64), farCov), vec3(0.13, 0.17, 0.13), nearCov)
  m.colorNode = mix(trees, vec3(1), smoothstep(-0.04, -0.15, dir.y))
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.5, 96, 32), m)
  mesh.name = 'treeline'
  mesh.frustumCulled = false
  mesh.renderOrder = -998 // after the sky (-1000) and cloud (-999) domes
  env.add(mesh)
  sky.dayNight.refreshEnvironment()
}

/**
 * The ground: puddles from `puddles` (a texture fed to the ground shader), bare soil in the hollows, always wet where
 * the stream runs, and rain ripples on standing water. `meshes` are the near and far terrain; call `update(dt, rate)`
 * every frame (rain in mm/h).
 */
export function waterGround(puddles: PuddleField, view: WaterView) {
  const N = RES[0] * RES[2]
  const soil = new Float32Array(N),
    stream = new Float32Array(N)
  for (let k = 0; k < RES[2]; k++)
    for (let i = 0; i < RES[0]; i++) {
      const x = origin[0] + (i + 0.5) * DX,
        z = origin[2] + (k + 0.5) * DX,
        s = 0.15
      // Hollows collect water and fine sediment, so they are bare soil (concave ground; the Laplacian of the terrain).
      const lap =
        (height(x + s, z) + height(x - s, z) + height(x, z + s) + height(x, z - s) - 4 * height(x, z)) / (s * s)
      soil[k * RES[0] + i] = smooth((lap - 0.4) / 1.8)
      // Where the stream runs, falls and splashes: always wet.
      const channel =
        Math.exp(-((x - 0.6) ** 2) / 0.008) * smooth((-0.3 - z) / 0.3) +
        Math.exp(-((x - 0.6 - 0.22 * Math.sin(1.4 * z + 0.9)) ** 2) / 0.015) * smooth((z + 0.4) / 0.3)
      const pool = Math.exp(-((x - 0.6) ** 2 + (z - lip(0.6) - 0.28) ** 2) / 0.25)
      stream[k * RES[0] + i] = Math.min(1, channel + pool)
    }
  const puddleData = new Uint16Array(N * 4)
  const puddleTex = new THREE.DataTexture(puddleData, RES[0], RES[2], THREE.RGBAFormat, THREE.HalfFloatType)
  puddleTex.magFilter = puddleTex.minFilter = THREE.LinearFilter
  const uploadPuddles = () => {
    const h = THREE.DataUtils.toHalfFloat
    // R: water level (world metres; the shore is where it meets the terrain, per pixel), carried four cells into dry
    // ground so the shoreline follows the terrain's own contour rather than the cell grid. G: wetness, B: bare soil,
    // A: depth (or, in those carried cells, the neighbouring depth, so the shader knows water is near).
    const { depth: dep, ground: gr } = puddles,
      nx = RES[0],
      nz = RES[2]
    for (let k = 0; k < nz; k++)
      for (let i = 0; i < nx; i++) {
        const c = k * nx + i
        let level = gr[c] + dep[c],
          near = dep[c]
        if (dep[c] < 0.0005) {
          // The level of the nearest wet cell (not the highest: a neighbouring puddle may stand higher).
          let best = Infinity
          for (let dk = -4; dk <= 4; dk++)
            for (let di = -4; di <= 4; di++) {
              const ii = i + di,
                kk = k + dk,
                d2 = di * di + dk * dk
              if (ii < 0 || kk < 0 || ii >= nx || kk >= nz || d2 >= best) continue
              const n = kk * nx + ii
              if (dep[n] >= 0.0005) {
                best = d2
                level = gr[n] + dep[n]
                near = dep[n]
              }
            }
        }
        puddleData[c * 4] = h(level)
        puddleData[c * 4 + 1] = h(Math.max(puddles.wetness[c], stream[c] * view.streamWet))
        puddleData[c * 4 + 2] = h(soil[c])
        puddleData[c * 4 + 3] = h(near)
      }
    puddleTex.needsUpdate = true
  }

  const time = uniform(0),
    rainAmount = uniform(1),
    outsideWet = uniform(0)
  const ground = groundMaterial(puddleTex, origin, span, time, rainAmount, outsideWet)
  const nearTerrain = terrainMesh(-6, 6, 0.05, ground, 0)
  nearTerrain.castShadow = true
  nearTerrain.receiveShadow = true
  // Outer apron shares exact grid lines at ±6 m (step 0.4 m) and skips interior quads strictly inside ±5.2 m so coarse
  // far triangles never bridge above nearTerrain's puddle hollows, tucking under the ±5.2..6.0 m skirt to meet seamlessly.
  const farTerrain = terrainMesh(-20, 20, 0.4, ground, 0, 9, -0.62, 5.2, 6.0)
  farTerrain.receiveShadow = true
  const props = bankProps(puddleTex, origin, span, rainAmount, outsideWet)
  const meshes: THREE.Object3D[] = [nearTerrain, farTerrain, ...props]
  let frames = 0
  const update = (dt: number, rate: number) => {
    time.value += dt
    rainAmount.value = Math.min(1, rate / 15)
    let w = 0
    for (let c = 0; c < N; c += 37) w += puddles.wetness[c]
    outsideWet.value = w / Math.ceil(N / 37)
    if (++frames % 2 === 0) uploadPuddles()
  }
  return { meshes, update }
}

// Rain in the air, around the camera: thin streaks motion-blurred over a 1/60 s shutter (streak = speed × shutter), a
// near layer and a far one; sizes and terminal speeds vary (bigger drops fall faster), and distant streaks thin out and
// dim to sub-pixel width instead of aliasing (spark shading).
export const streaks = (capacity: number, life: number, size: number, opacity: number): ParticleInput => ({
  capacity,
  rate: 0,
  life: [life * 0.85, life * 1.15],
  seed: capacity,
  emitter: { shape: 'box', position: [0, 5, 0], size: [3, 0.3, 3], velocity: [0.5, -7.5, 0.2], spread: 1.4 },
  forces: { gravity: 0, drag: 0, turbulence: 0 },
  curves: { size: [1], opacity: [0, 1, 1, 1, 0.5], color: ['#eae6de', '#f4efe6'] },
  render: {
    shading: 'spark',
    blending: 'alpha',
    size,
    sizeRandom: [0.5, 1.8],
    stretch: 1 / 60,
    intensity: 1.3,
    opacity,
    softness: 0.05,
    detail: 0
  }
})
/** The near and far rain: [capacity, life, size, opacity] of each. */
export const RAIN: Record<'near' | 'far', [number, number, number, number]> = {
  near: [6000, 0.9, 0.0022, 0.65],
  far: [16000, 1.7, 0.0016, 0.38]
}

// Dam break: a 0.5 × 0.6 × 0.5 m column of water released on the ground.
const damCentre = (): [number, number, number] => {
  const x = -1.3,
    z = 0.25
  let top = -Infinity
  for (const a of [-0.25, 0, 0.25]) for (const b of [-0.25, 0, 0.25]) top = Math.max(top, height(x + a, z + b))
  return [x, top + 0.3 + 0.01, z]
}
/** Clears the water and (with `view.damBreak`) releases the dam. */
export const releaseDam = (mpm: MPMSolver, view: WaterView) => {
  mpm.clear()
  if (view.damBreak && mpm.supported) mpm.emit({ center: damCentre(), size: [0.25, 0.3, 0.25] })
}

/** Waterfall: a sheet of water fed into the channel on the plateau, one particle layer at a time. Returns `feed(dt)`. */
export function waterfall(mpm: MPMSolver, view: WaterView) {
  let fallClock = 0
  return (dt: number) => {
    if (!view.waterfall || view.flow <= 0) return
    fallClock += dt
    const layer = DX / 2 / view.flow
    const z = -2.2
    while (fallClock >= layer) {
      fallClock -= layer
      const emit: MPMEmit = {
        center: [0.6, height(0.6, z) + 0.06, z],
        size: [0.11, 0.055, DX / 4],
        velocity: [0, 0, view.flow],
        jitter: 0.4
      }
      mpm.emit(emit)
    }
  }
}

/** Camera views: [position, target]. */
export const VIEWS: Record<string, [number[], number[]]> = {
  overview: [
    [2.9, 2.0, 3.6],
    [-0.2, 0.15, -0.1]
  ],
  dam: [
    [-0.15, 0.6, 1.55],
    [-1.25, 0.22, 0.2]
  ],
  fall: [
    [1.5, 0.95, 0.4],
    [0.6, 0.2, -0.85]
  ],
  rain: [
    [-0.05, 0.38, 1.85],
    [-0.47, -0.12, 1.03]
  ]
}

/**
 * One frame of the simulation, as the sandboxes run it: the splash area follows the camera target (the near field, kept
 * on the domain), the puddles fast-forward, the waterfall feeds, the solver and splashes step (a fixed 1/60 s:
 * deterministic, slow motion rather than instability when frames drop) unless paused at `pauseAt` s, the rain volumes
 * follow the camera (a near box around it, a far one ahead of it), and the ground updates. `hud(fps)` is the status text.
 */
export function waterLoop(
  renderer: THREE.WebGPURenderer,
  mpm: MPMSolver,
  splash: SplashEmitter,
  puddles: PuddleField,
  ground: ReturnType<typeof waterGround>,
  view: WaterView,
  pauseAt: number
) {
  const feed = waterfall(mpm, view)
  const fwd3 = new THREE.Vector3()
  let frames = 0,
    splashes = 0,
    splashRate = 0,
    rate = 0
  const frame = (
    dt: number,
    camera: THREE.Camera,
    target: THREE.Vector3,
    rain: { near: ParticleSystem | null; far: ParticleSystem | null }
  ) => {
    const step = 1 / 60
    rate = view.rain ? view.rainRate : 0
    const lim = span / 2 - splash.options.radius
    splash.set({
      rain: rate,
      center: [Math.max(-lim, Math.min(lim, target.x)), Math.max(-lim, Math.min(lim, target.z))]
    })
    if (mpm.supported && mpm.time < pauseAt) splashes += splash.update(step)
    else if (!mpm.supported) puddles.update(step, rate)
    if (view.puddleSpeed > 1) puddles.update(step * (view.puddleSpeed - 1), rate)
    if (mpm.supported && mpm.time < pauseAt) {
      feed(step)
      const passes = [...mpm.prepare(step), ...splash.prepare()]
      if (passes.length) renderer.compute(passes)
    } else if (!mpm.supported) {
      mpm.prepare(step)
    }
    camera.getWorldDirection(fwd3)
    rain.near?.set({
      rate: rate * 230,
      emitter: {
        position: [camera.position.x + fwd3.x * 1.5, camera.position.y + 3.5, camera.position.z + fwd3.z * 1.5],
        size: [2.5, 0.3, 2.5]
      }
    })
    rain.far?.set({
      rate: rate * 700,
      emitter: {
        position: [camera.position.x + fwd3.x * 10, camera.position.y + 7, camera.position.z + fwd3.z * 10],
        size: [11, 0.5, 11]
      }
    })
    ground.update(dt, rate)
    if (++frames % 60 === 0) {
      splashRate = splashes
      splashes = 0
    }
  }
  const hud = (fps: number) => {
    let deepest = 0
    for (let c = 0; c < puddles.depth.length; c++) deepest = Math.max(deepest, puddles.depth[c])
    return (
      `${fps.toFixed(0)} fps · ${mpm.count.toLocaleString()} particle slots · ${mpm.substeps} substeps · t ${mpm.time.toFixed(1)} s\n` +
      `rain ${rate} mm/h · ${splashRate} splashes/s · puddles ${(puddles.volume() * 1000).toFixed(1)} L, deepest ${(deepest * 1000).toFixed(1)} mm`
    )
  }
  return { frame, hud }
}

// Ground: CC0 forest-floor texture (two scales against tiling), bare soil in hollows, dark rock on the steep face,
// darkening and gloss with wetness, and standing water from the puddle field: dark, mirror-smooth, flat, rippled by rain.
function groundMaterial(
  puddleTex: THREE.Texture,
  origin: number[],
  span: number,
  time: any,
  rainAmount: any,
  outsideWet: any
) {
  const loader = new THREE.TextureLoader()
  const load = (file: string, srgb: boolean) => {
    // Public assets are served from the Vite root (example/), so this must climb out of the page's folder.
    const t = loader.load(`../../cc0/forrest_ground_01/${file}`)
    t.wrapS = t.wrapT = THREE.RepeatWrapping
    t.anisotropy = 16
    if (srgb) t.colorSpace = THREE.SRGBColorSpace
    return t
  }
  const diff = load('forrest_ground_01_diff_1k.jpg', true),
    nor = load('forrest_ground_01_nor_gl_1k.jpg', false),
    arm = load('forrest_ground_01_arm_1k.jpg', false)
  const m = new THREE.MeshStandardNodeMaterial()
  const P = positionWorld
  const uvA = P.xz.div(1.7)
  const uvB = vec2(P.x.mul(0.8).sub(P.z.mul(0.6)), P.x.mul(0.6).add(P.z.mul(0.8))).div(4.3)
  // Triplanar on the steep bank (top-down projection would smear it), two scales against tiling on the ground.
  const G = normalize(normalGeometry) // the terrain mesh is untransformed: world space
  const n4 = G.abs().pow(4)
  const nw = n4.div(n4.x.add(n4.y).add(n4.z))
  // (mip-biased: the litter of twigs on the floor texture would read as stripes on a vertical face)
  const side = texture(diff, P.zy.div(1.1))
    .bias(float(1))
    .rgb.mul(nw.x)
    .add(texture(diff, P.xy.div(1.1)).bias(float(1)).rgb.mul(nw.z))
  const base = mix(texture(diff, uvA).rgb, texture(diff, uvB).rgb, 0.3).mul(nw.y).add(side)
  const lum = dot(base, vec3(0.2126, 0.7152, 0.0722))
  const tuv = P.xz.sub(vec2(origin[0], origin[2])).div(span)
  const inside = smoothstep(0, 0.01, tuv.x)
    .mul(smoothstep(1, 0.99, tuv.x))
    .mul(smoothstep(0, 0.01, tuv.y))
    .mul(smoothstep(1, 0.99, tuv.y))
  const pd = texture(puddleTex, tuv)
  // Water over this pixel: the (flat) puddle level minus the terrain here, so the shoreline follows the ground at pixel
  // detail; only where the field has water nearby.
  const near = smoothstep(0.0002, 0.0008, pd.w).mul(inside)
  const depthPx = pd.x.sub(P.y)
  const depth = max(depthPx, 0).mul(near)
  const wet = mix(outsideWet, pd.y, inside)
  const soil = pd.z.mul(inside)
  const steep = smoothstep(0.3, 0.65, float(1).sub(G.y))
  // Standing water: a crisp shoreline (one pixel wide by fwidth), a soaked fringe of soil just above it, and the meniscus
  // where the water climbs the bank.
  const fwd = max(fwidth(depthPx), 1e-5)
  const water = smoothstep(fwd.negate(), fwd, depthPx.sub(0.0004)).mul(near)
  const fringe = smoothstep(-0.015, -0.001, depthPx).mul(near).mul(float(1).sub(water))
  const meniscus = smoothstep(fwd.negate(), fwd, depthPx.sub(0.0004))
    .mul(smoothstep(fwd.add(0.0009), fwd.negate().add(0.0009), depthPx))
    .mul(near)
  let albedo: any = mix(base, vec3(0.5, 0.39, 0.29).mul(lum.mul(2.4)), soil.mul(0.85))
  albedo = mix(albedo, vec3(0.42, 0.32, 0.24).mul(lum.mul(1.5)), steep) // exposed earth on the bank
  albedo = albedo.mul(mix(float(1), float(0.5), wet)).mul(mix(float(1), float(0.62), fringe)) // water in the pores: darker
  // Puddles on soil are turbid: the bottom fades out within a centimetre into muddy water.
  albedo = mix(albedo, mix(vec3(0.055, 0.045, 0.035), albedo.mul(0.45), exp(depth.div(-0.007))), water)
  m.colorNode = albedo
  // (the AO/roughness map is top-down too: faded out on the bank, where it would streak)
  m.roughnessNode = mix(
    mix(
      mix(mix(texture(arm, uvA).g, float(0.85), steep), mix(float(0.32), float(0.6), steep), wet),
      float(0.14),
      fringe
    ),
    float(0.03),
    water
  )
  m.metalnessNode = float(0)
  m.aoNode = mix(texture(arm, uvA).r, float(1), max(steep, water)) // (under water the litter's crevices are gone too)
  // Rain ripples on standing water: rings expanding from random points in 16 cm cells (two offset layers), fading out
  // with distance by fwidth before they could alias.
  const ripple = Fn(() => {
    const p = P.xz
    const g = vec2(0).toVar()
    const fade = smoothstep(0.006, 0.002, fwidth(p.x))
    for (const [cell, off, speed] of [
      [0.16, 0, 1],
      [0.21, 0.37, 1.31]
    ] as const) {
      const q = p.div(cell).add(off)
      const id = floor(q)
      for (let j = -1; j <= 1; j++)
        for (let i = -1; i <= 1; i++) {
          const c = id.add(vec2(i, j))
          const h1 = fract(sin(dot(c, vec2(127.1, 311.7))).mul(43758.5453))
          const h2 = fract(sin(dot(c, vec2(269.5, 183.3))).mul(43758.5453))
          const h3 = fract(sin(dot(c, vec2(419.2, 371.9))).mul(43758.5453))
          const age = fract(time.mul(speed * 1.4).add(h3))
          const d = q.sub(c.add(vec2(h1, h2).mul(0.7).add(0.15))).mul(cell)
          const r = length(d)
          const R = age.mul(0.11)
          const x = r.sub(R)
          const env = exp(x.mul(x).mul(-2500)).mul(float(1).sub(age).pow(2))
          const slope = cos(x.mul((Math.PI * 2) / 0.022))
            .mul(env)
            .mul(0.2)
          g.addAssign(d.div(max(r, 1e-4)).mul(slope))
        }
    }
    return g.mul(fade).mul(rainAmount)
  })()
  // The meniscus rises up the bank: its normal leans towards the water, more steeply than the ground's.
  const menNormal = normalize(vec3(G.x.mul(5), G.y, G.z.mul(5)))
  const flat = transformNormalToView(
    normalize(mix(vec3(ripple.x.negate(), 1, ripple.y.negate()), menNormal, meniscus.mul(0.5)))
  )
  const textured = normalMap(texture(nor, uvA), vec2(0.8))
  const geometric = transformNormalToView(G)
  m.normalNode = normalize((mix as any)((mix as any)(textured, geometric, steep), flat, water))
  return m
}

// A terrain grid from `lo` to `hi` (both axes, world metres) at `step`, from the height function, lowered by `drop`,
// with optional interior `holeBound` skip + `skirtJoin` overlap beneath `nearTerrain`, and outer apron tapering cleanly.
function terrainMesh(
  lo: number,
  hi: number,
  step: number,
  material: THREE.Material,
  drop: number,
  taperStart = Infinity,
  taperTargetY = -0.62,
  holeBound = 0,
  skirtJoin = 0
) {
  const n = Math.round((hi - lo) / step) + 1
  const spanLen = Math.max(1e-5, hi - lo)
  const pos = new Float32Array(n * n * 3),
    nrm = new Float32Array(n * n * 3),
    uvs = new Float32Array(n * n * 2)
  const visibleY = (x: number, z: number) => {
    const base = height(x, z) + drop
    const r = Math.max(Math.abs(x), Math.abs(z))
    if (!Number.isFinite(taperStart) || r <= taperStart) return base
    const t = smooth((r - taperStart) / (hi - taperStart))
    return base * (1 - t) + Math.min(base - 0.35, taperTargetY) * t
  }
  const sampleY = (x: number, z: number) => {
    const y = visibleY(x, z)
    if (skirtJoin <= holeBound) return y
    const r = Math.max(Math.abs(x), Math.abs(z))
    if (r >= skirtJoin) return y
    const t = smooth((skirtJoin - r) / (skirtJoin - holeBound))
    return y - 0.06 * t
  }
  for (let k = 0; k < n; k++)
    for (let i = 0; i < n; i++) {
      const x = lo + i * step,
        z = lo + k * step,
        e = Math.min(step, 0.05)
      const hx = (visibleY(x + e, z) - visibleY(x - e, z)) / (2 * e),
        hz = (visibleY(x, z + e) - visibleY(x, z - e)) / (2 * e)
      const l = Math.hypot(hx, 1, hz)
      const vIdx = k * n + i
      pos.set([x, sampleY(x, z), z], vIdx * 3)
      nrm.set([-hx / l, 1 / l, -hz / l], vIdx * 3)
      uvs.set([(x - lo) / spanLen, (z - lo) / spanLen], vIdx * 2)
    }
  const index: number[] = []
  const eps = 1e-5
  for (let k = 0; k < n - 1; k++)
    for (let i = 0; i < n - 1; i++) {
      const x0 = lo + i * step,
        z0 = lo + k * step
      if (
        holeBound > 0 &&
        x0 >= -holeBound - eps &&
        x0 + step <= holeBound + eps &&
        z0 >= -holeBound - eps &&
        z0 + step <= holeBound + eps
      )
        continue
      const a = k * n + i
      index.push(a, a + n, a + 1, a + 1, a + n, a + n + 1)
    }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3))
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  geo.setIndex(index)
  geo.computeBoundingSphere()
  return new THREE.Mesh(geo, material)
}

function mulberry32(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), s | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function groundNormal(x: number, z: number, out = new THREE.Vector3()): THREE.Vector3 {
  const e = 0.04
  const hx = (height(x + e, z) - height(x - e, z)) / (2 * e)
  const hz = (height(x, z + e) - height(x, z - e)) / (2 * e)
  return out.set(-hx, 1, -hz).normalize()
}

function bumpNormal(h: THREE.Node<'float'>, strength: number | THREE.Node<'float'>): THREE.Node<'vec3'> {
  const sx = dFdx(positionView)
  const sy = dFdy(positionView)
  const n = normalView
  const r1 = sy.cross(n)
  const r2 = n.cross(sx)
  const det = sx.dot(r1)
  const dh = vec2(dFdx(h), dFdy(h)).mul(strength)
  const grad = det.sign().mul(dh.x.mul(r1).add(dh.y.mul(r2)))
  const perturbed = det.abs().mul(n).sub(grad)
  return normalize(select(dot(perturbed, perturbed).greaterThan(1e-20), perturbed, n))
}

function smoothSharedNormals(geo: THREE.BufferGeometry) {
  geo.computeVertexNormals()
  const pos = geo.attributes.position
  const nrm = geo.attributes.normal
  const acc = new Map<string, [number, number, number]>()
  const keyAt = (i: number) =>
    `${Math.round(pos.getX(i) * 1e4)},${Math.round(pos.getY(i) * 1e4)},${Math.round(pos.getZ(i) * 1e4)}`
  for (let i = 0; i < pos.count; i++) {
    const k = keyAt(i)
    const entry = acc.get(k)
    if (entry) {
      entry[0] += nrm.getX(i)
      entry[1] += nrm.getY(i)
      entry[2] += nrm.getZ(i)
    } else {
      acc.set(k, [nrm.getX(i), nrm.getY(i), nrm.getZ(i)])
    }
  }
  for (let i = 0; i < pos.count; i++) {
    const s = acc.get(keyAt(i))!
    const len = Math.hypot(s[0], s[1], s[2]) || 1
    nrm.setXYZ(i, s[0] / len, s[1] / len, s[2] / len)
  }
  nrm.needsUpdate = true
}

function rockGeometry(seed: number, detail: number, flatBottom: boolean) {
  const geo = new THREE.IcosahedronGeometry(1, detail)
  const pos = geo.attributes.position
  const p = [seed * 1.13 + 0.7, seed * 2.41 + 1.9, seed * 3.17 + 0.4, seed * 0.79 + 4.3, seed * 1.93 + 2.7]
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i),
      vy = pos.getY(i),
      vz = pos.getZ(i)
    const len = Math.hypot(vx, vy, vz) || 1
    const nx = vx / len,
      ny = vy / len,
      nz = vz / len
    const n1 = Math.sin(nx * 2.7 + p[0]) * Math.cos(ny * 2.3 + p[1]) * Math.sin(nz * 2.9 + p[2])
    const n2 = Math.cos(nx * 5.4 - nz * 4.8 + p[3]) * Math.sin(ny * 5.1 + p[4])
    const disp = 1 + n1 * 0.24 + n2 * 0.09
    let y = ny * disp * (flatBottom ? 0.7 : 0.48)
    if (flatBottom && y < -0.22) y = -0.22 + (y + 0.22) * 0.35
    pos.setXYZ(i, nx * disp, y, nz * disp)
  }
  smoothSharedNormals(geo)
  geo.computeBoundingSphere()
  return geo
}

function twigGeometry() {
  const segs = 7,
    radSegs = 6
  const pos: number[] = [],
    uvs: number[] = [],
    idx: number[] = []
  for (let i = 0; i <= segs; i++) {
    const t = i / segs
    const x = t - 0.5
    const bendY = Math.sin(t * Math.PI) * 0.014 + (t - 0.5) * 0.008
    const bendZ = Math.sin(t * 4.2 + 0.5) * 0.045
    const r = 0.032 * (1 - t * 0.38)
    for (let j = 0; j <= radSegs; j++) {
      const a = (j / radSegs) * Math.PI * 2
      pos.push(x, bendY + Math.cos(a) * r, bendZ + Math.sin(a) * r)
      uvs.push(t, j / radSegs)
    }
  }
  const row = radSegs + 1
  for (let i = 0; i < segs; i++)
    for (let j = 0; j < radSegs; j++) {
      const a = i * row + j
      idx.push(a, a + row, a + 1, a + 1, a + row, a + row + 1)
    }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geo.setIndex(idx)
  geo.computeVertexNormals()
  geo.computeBoundingSphere()
  return geo
}

function bankProps(
  puddleTex: THREE.Texture,
  origin: number[],
  span: number,
  rainAmount: any,
  outsideWet: any
): THREE.InstancedMesh[] {
  const poolZ = lip(0.6) + 0.28
  const streamX = (z: number) => (z < lip(0.6) + 0.05 ? 0.6 : 0.6 + 0.22 * Math.sin(1.4 * z + 0.9))
  const inDamBox = (x: number, z: number) => Math.hypot(x + 1.3, z - 0.25) < 0.44
  const inPool = (x: number, z: number, margin: number) => Math.hypot(x - 0.6, z - poolZ) < margin
  const inStream = (x: number, z: number, margin: number) => z >= -2.3 && z <= 2.35 && Math.abs(x - streamX(z)) < margin

  const rand = mulberry32(4173)
  const rockMat = (mossScale: number) => {
    const m = new THREE.MeshStandardNodeMaterial({ metalness: 0 })
    const tuv = positionWorld.xz.sub(vec2(origin[0], origin[2])).div(span)
    const inside = smoothstep(0, 0.01, tuv.x)
      .mul(smoothstep(1, 0.99, tuv.x))
      .mul(smoothstep(0, 0.01, tuv.y))
      .mul(smoothstep(1, 0.99, tuv.y))
    const pd = texture(puddleTex, tuv)
    const wetField = mix(outsideWet, pd.y, inside)
    const waterline = smoothstep(0.055, -0.015, positionWorld.y.sub(pd.x))
      .mul(smoothstep(0.0002, 0.0008, pd.w))
      .mul(inside)
    const wet = clamp(max(wetField, max(waterline, rainAmount.mul(0.55))), 0, 1)

    const p = positionWorld
    const n1 = mx_noise_float(p.mul(6.5)).mul(0.5).add(0.5)
    const n2 = mx_noise_float(p.mul(10.0)).mul(0.5).add(0.5)
    const cell = mx_worley_noise_vec2(p.mul(9.5))
    const stone = mix(
      vec3(0.24, 0.23, 0.21),
      vec3(0.42, 0.4, 0.36),
      clamp(n1.mul(0.45).add(n2.mul(0.3)).add(cell.x.mul(0.35)), 0, 1)
    )
    const mossNoise = mx_fractal_noise_float(p.mul(5.2), 3, 2.0, 0.5)
    const moss = smoothstep(0.36, 0.74, normalWorld.y.add(mossNoise.mul(0.38)))
      .mul(float(1).sub(waterline.mul(0.85)))
      .mul(mossScale)
    const mossCol = mix(vec3(0.055, 0.095, 0.028), vec3(0.135, 0.195, 0.052), n2)
    const base = mix(stone, mossCol, moss)
    m.colorNode = base.mul(mix(float(1), float(0.46), wet))
    m.roughnessNode = mix(mix(float(0.86), float(0.95), moss), mix(float(0.48), float(0.74), moss), wet)
    m.normalNode = bumpNormal(n2.mul(0.5).add(cell.x.mul(0.5)), 0.036)
    return m
  }
  const twigMat = (() => {
    const m = new THREE.MeshStandardNodeMaterial({ metalness: 0 })
    const tuv = positionWorld.xz.sub(vec2(origin[0], origin[2])).div(span)
    const inside = smoothstep(0, 0.01, tuv.x)
      .mul(smoothstep(1, 0.99, tuv.x))
      .mul(smoothstep(0, 0.01, tuv.y))
      .mul(smoothstep(1, 0.99, tuv.y))
    const pd = texture(puddleTex, tuv)
    const wet = clamp(max(mix(outsideWet, pd.y, inside), rainAmount.mul(0.55)), 0, 1)
    const grain = mx_noise_float(vec3(positionLocal.x.mul(5), positionLocal.y.mul(30), positionLocal.z.mul(30)))
      .mul(0.5)
      .add(0.5)
    m.colorNode = mix(vec3(0.16, 0.11, 0.07), vec3(0.28, 0.2, 0.13), grain).mul(mix(float(1), float(0.52), wet))
    m.roughnessNode = mix(float(0.88), float(0.38), wet)
    return m
  })()

  type Placement = { x: number; z: number; sx: number; sy: number; sz: number; sink: number; color: THREE.Color }
  const bouldersA: Placement[] = [],
    bouldersB: Placement[] = [],
    pebbles: Placement[] = []
  const stonePalette = ['#8f8a82', '#7a7770', '#9b9183', '#6e736c', '#827768']
  const pickTint = () => new THREE.Color(stonePalette[Math.floor(rand() * stonePalette.length)])
  const pushRock = (x: number, z: number, r: number, flatRatio = 0.78) => {
    const target = rand() < 0.5 ? bouldersA : bouldersB
    target.push({
      x,
      z,
      sx: r * (0.85 + rand() * 0.4),
      sy: r * flatRatio * (0.8 + rand() * 0.35),
      sz: r * (0.85 + rand() * 0.4),
      sink: r * 0.36,
      color: pickTint()
    })
  }

  // Framing boulders seated firmly back on the plateau shoulder flanking the waterfall notch (never overhanging the drop).
  for (const [x, dz, r] of [
    [0.37, -0.18, 0.13],
    [0.83, -0.18, 0.14],
    [0.2, -0.22, 0.1],
    [1.01, -0.2, 0.11],
    [-0.18, -0.18, 0.13],
    [-0.55, -0.18, 0.15],
    [-0.95, -0.2, 0.12],
    [-1.42, -0.18, 0.14],
    [-1.82, -0.2, 0.11],
    [1.36, -0.18, 0.13],
    [1.76, -0.18, 0.12]
  ] as const) {
    pushRock(x, lip(x) + dz, r)
  }
  // Upper channel shoulder rocks.
  for (const [x, z, r] of [
    [0.39, -1.55, 0.09],
    [0.82, -1.78, 0.1],
    [0.36, -1.96, 0.085],
    [0.85, -1.32, 0.095]
  ] as const) {
    pushRock(x, z, r)
  }
  // Plunge pool perimeter & meandering outflow bank rocks.
  for (let k = 0; k < 14; k++) {
    const a = (k / 14) * Math.PI * 2 + (rand() - 0.5) * 0.22
    const rad = 0.38 + rand() * 0.24
    const x = 0.6 + Math.cos(a) * rad,
      z = poolZ + Math.sin(a) * rad
    if (z < lip(x) + 0.06 || inStream(x, z, 0.17)) continue
    pushRock(x, z, 0.06 + rand() * 0.075, 0.72)
  }
  for (let k = 0; k < 14; k++) {
    const z = -0.35 + (k / 13) * 2.4 + (rand() - 0.5) * 0.12
    const side = k % 2 === 0 ? 1 : -1
    const x = streamX(z) + side * (0.2 + rand() * 0.24)
    if (inPool(x, z, 0.34) || inDamBox(x, z)) continue
    pushRock(x, z, 0.055 + rand() * 0.075, 0.72)
  }
  // A few scattered hollow-rim rocks.
  for (const [hx, hz] of [
    [-0.45, 1.05],
    [1.15, 1.35],
    [-1.5, 1.7],
    [0.25, 1.85]
  ] as const) {
    for (let j = 0; j < 3; j++) {
      const a = rand() * Math.PI * 2,
        d = 0.28 + rand() * 0.24
      const x = hx + Math.cos(a) * d,
        z = hz + Math.sin(a) * d
      if (!inDamBox(x, z) && !inStream(x, z, 0.18)) pushRock(x, z, 0.05 + rand() * 0.06, 0.68)
    }
  }

  // Smooth wet river pebbles along banks, pool margin, and hollow rims.
  for (let k = 0; k < 170; k++) {
    let x: number, z: number
    if (k < 65) {
      const z0 = -2.1 + rand() * 4.3
      const side = rand() < 0.5 ? 1 : -1
      x = streamX(z0) + side * (0.14 + rand() * 0.34)
      z = z0
    } else if (k < 110) {
      const a = rand() * Math.PI * 2,
        d = 0.29 + rand() * 0.42
      x = 0.6 + Math.cos(a) * d
      z = poolZ + Math.sin(a) * d
    } else {
      x = -2.0 + rand() * 4.0
      z = -2.0 + rand() * 4.0
    }
    if (inDamBox(x, z) || inStream(x, z, 0.13) || inPool(x, z, 0.26)) continue
    const r = 0.018 + rand() * 0.032
    pebbles.push({
      x,
      z,
      sx: r * (0.9 + rand() * 0.5),
      sy: r * (0.45 + rand() * 0.25),
      sz: r * (0.85 + rand() * 0.4),
      sink: r * 0.18,
      color: pickTint()
    })
  }

  const up = new THREE.Vector3(0, 1, 0),
    nrm = new THREE.Vector3(),
    quat = new THREE.Quaternion(),
    yawQ = new THREE.Quaternion(),
    pos = new THREE.Vector3(),
    scl = new THREE.Vector3(),
    mat = new THREE.Matrix4()

  const groundMin = (x: number, z: number, r: number) =>
    Math.min(height(x, z), height(x + r, z), height(x - r, z), height(x, z + r), height(x, z - r))

  const buildMesh = (geo: THREE.BufferGeometry, material: THREE.Material, items: Placement[], tilt: number) => {
    const mesh = new THREE.InstancedMesh(geo, material, items.length)
    mesh.castShadow = true
    mesh.receiveShadow = true
    mesh.frustumCulled = false
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      groundNormal(it.x, it.z, nrm)
      nrm.lerp(up, 1 - tilt).normalize()
      quat.setFromUnitVectors(up, nrm)
      yawQ.setFromAxisAngle(up, rand() * Math.PI * 2)
      quat.multiply(yawQ)
      const anchorY = Math.min(height(it.x, it.z), groundMin(it.x, it.z, Math.max(it.sx, it.sz) * 0.55)) - it.sink
      pos.set(it.x, anchorY, it.z)
      scl.set(it.sx, it.sy, it.sz)
      mat.compose(pos, quat, scl)
      mesh.setMatrixAt(i, mat)
      mesh.setColorAt(i, it.color)
    }
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    mesh.computeBoundingSphere()
    return mesh
  }

  const twigs: Placement[] = []
  const twigPalette = ['#8f7b66', '#766350', '#9e8b74', '#695848']
  for (let k = 0; k < 56; k++) {
    const x = -2.0 + rand() * 4.0,
      z = -2.1 + rand() * 4.2
    if (inDamBox(x, z) || inStream(x, z, 0.24) || inPool(x, z, 0.4)) continue
    if (Math.abs(z - lip(x)) < 0.2) continue
    const len = 0.11 + rand() * 0.17,
      thick = 0.75 + rand() * 0.6
    twigs.push({
      x,
      z,
      sx: len,
      sy: thick * 0.12,
      sz: thick * 0.12,
      sink: 0.004,
      color: new THREE.Color(twigPalette[Math.floor(rand() * twigPalette.length)])
    })
  }

  const mRock = rockMat(1.0),
    mPebble = rockMat(0.25)
  return [
    buildMesh(rockGeometry(1, 2, true), mRock, bouldersA, 0.45),
    buildMesh(rockGeometry(7, 2, true), mRock, bouldersB, 0.45),
    buildMesh(rockGeometry(13, 1, false), mPebble, pebbles, 0.8),
    buildMesh(twigGeometry(), twigMat, twigs, 0.95)
  ]
}

// GPU vs CPU: a 0.75 m block of water thrown onto a slope with per-particle velocities, one substep and 24 substeps on
// both; the results go to `window.mpmWaterCheck` (recorded as packages/particles/test/fixtures/mpm-water-gpu-step.json).
export async function check(renderer: THREE.WebGPURenderer): Promise<string> {
  const slope: [number, number, number] = [0.6, 0.25, 0.1]
  const h = (x: number, z: number) => slope[0] + slope[1] * x + slope[2] * z
  const dt = 1 / 120
  const options: MPMInput = {
    capacity: 512,
    resolution: [16, 16, 16],
    cellSize: 0.25,
    origin: [0, 0, 0],
    friction: 0.3,
    substeps: 1,
    maxSubsteps: 1,
    materials: { water: {} }
  }
  const velocities = Array.from({ length: 216 * 3 }, (_, k) => {
    const i = Math.floor(k / 3)
    return [0.5 + 0.3 * Math.sin(i * 0.7), -2 + 0.5 * Math.cos(i * 1.3), 0.3 * Math.sin(i * 0.31)][k % 3]
  })
  const emit: MPMEmit = { center: [2, h(2.375, 2) + 0.425, 2], size: [0.375, 0.375, 0.375], velocities }
  const runs = []
  const report: string[] = []
  for (const substeps of [1, 24]) {
    const gpu = new MPMSolver(renderer, { ...options, height: h })
    gpu.emit(emit)
    for (let s = 0; s < substeps; s++) gpu.step(dt)
    const g = await gpu.read()
    gpu.dispose()
    const cpu = new MPMReference(options, h)
    cpu.emit(emit)
    for (let s = 0; s < substeps; s++) cpu.substep(dt)
    const err = (a: ArrayLike<number>, b: ArrayLike<number>) => {
      let e = 0
      for (let i = 0; i < b.length; i++) e = Math.max(e, Math.abs(a[i] - b[i]))
      return e
    }
    report.push(
      `${substeps} substep(s): max |Δ| position ${err(cpu.data.position, g.position).toExponential(2)}, velocity ${err(cpu.data.velocity, g.velocity).toExponential(2)}, ` +
        `C ${err(cpu.data.affine, g.affine).toExponential(2)}, F ${err(cpu.data.deformation, g.deformation).toExponential(2)}`
    )
    const lowest = Math.min(
      ...Array.from(
        { length: g.count },
        (_, p) =>
          g.position[p * 3 + 1] - groundAt(cpu.heights, 16, 16, 0.25, g.position[p * 3], g.position[p * 3 + 2])[0]
      )
    )
    report.push(`  GPU lowest particle vs ground ${lowest.toExponential(2)} m`)
    const f32 = (a: ArrayLike<number>) => Array.from(a, (v) => Number(v.toPrecision(8)))
    runs.push({
      substeps,
      count: g.count,
      position: f32(g.position),
      velocity: f32(g.velocity),
      affine: f32(g.affine),
      deformation: f32(g.deformation)
    })
  }
  const result = { options, slope, emit, dt, runs }
  Object.assign(window, { mpmWaterCheck: result, mpmWaterCheckReport: report })
  return `MPM water GPU vs CPU reference\n${report.join('\n')}`
}
