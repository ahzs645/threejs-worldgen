import * as THREE from 'three/webgpu'
import {
  PCFShadowFilter,
  abs,
  cameraPosition,
  clamp,
  dFdx,
  dFdy,
  distance,
  dot,
  exp,
  float,
  floor,
  fog,
  fract,
  fwidth,
  hash,
  length,
  max,
  min,
  mix,
  mx_fractal_noise_float,
  mx_noise_float,
  mx_worley_noise_vec2,
  normalView,
  normalWorld,
  normalize,
  pass,
  positionView,
  positionWorld,
  pow,
  renderGroup,
  select,
  smoothstep,
  uniform,
  vec2,
  vec3
} from 'three/tsl'
import { bloom } from 'three/addons/tsl/display/BloomNode.js'
import type { TerrainInput, World, WorldTerrain } from 'threejs-biomes'
import { Sky, shadowFocus, type CloudOptions } from 'threejs-sky'
import type { Grass, GrassMap } from 'threejs-grass'
import {
  createGlobeTerrain,
  createGlobeWorld,
  DEMO_GLOBE_ATMOSPHERE,
  DEMO_GLOBE_CLOUDS,
  DEMO_GLOBE_RADIUS,
  setGlobeSkySun,
  syncGlobeTerrain,
  updateGlobeClipPlanes,
  type GlobeFlatPadOptions
} from './globe'

export { applyCleanChromeFromSearch, installDemoShot, setDemoChrome, type DemoShotTarget } from './demo-shot'
export { installDemoFpsCounter, type DemoFpsHandle, type DemoFpsStats } from './fps-counter'
export {
  DEMO_PACKAGES,
  createDemoWorld,
  createExclusionPredicate,
  detectWebGPU,
  resolveDepthBufferMode,
  resolveDemoPackages,
  type DemoBloomOptions,
  type DemoGrassOptions,
  type DemoPackage,
  type DemoPropsOptions,
  type DemoSkyOptions,
  type DemoTreesOptions,
  type DemoVehiclesOptions,
  type DemoWaterOptions,
  type DemoWorld,
  type DemoWorldLoadingOptions,
  type DemoWorldOptions,
  type DepthBufferMode
} from './demo-world'
export {
  DemoLoader,
  afterFirstFrame,
  createShaderWarmupDismiss,
  getDemoLoader,
  warmGrassAsync,
  warmRiversAsync,
  warmTerrainAsync,
  yieldToMain,
  yieldToPaint,
  type DemoLoaderOptions,
  type LoaderTask,
  type ShaderWarmupDismiss
} from './loading'

/** Rolling hills shared by both demos. */
export const hills = (x: number, z: number) =>
  Math.sin(x * 0.03) * 4 + Math.cos(z * 0.025) * 5 + Math.sin((x + z) * 0.011) * 8

/** Keeps a camera above the terrain. Orbit controls know nothing about hills, so orbiting (or
 *  auto-rotating) at a fixed height can otherwise dip the camera under a rise. */
export function keepAboveGround(camera: THREE.Camera, height: (x: number, z: number) => number, clearance = 0.6) {
  const ground = height(camera.position.x, camera.position.z)
  if (ground === ground && camera.position.y < ground + clearance) camera.position.y = ground + clearance
}

export function hillsGeometry(size = 1000, segments = 320) {
  const geo = new THREE.PlaneGeometry(size, size, segments, segments).rotateX(-Math.PI / 2)
  const pos = geo.attributes.position
  for (let i = 0; i < pos.count; i++) pos.setY(i, hills(pos.getX(i), pos.getZ(i)))
  geo.computeVertexNormals()
  return geo
}

export const HAZE = new THREE.Color('#aebfcc')

/** Optional live weather inputs (matches `treeUniforms` / `WeatherInputs`). */
export interface GroundWeather {
  wetness?: THREE.Node | number
  snow?: THREE.Node | number
  burn?: THREE.Node | number
  damage?: THREE.Node | number
}

const SHADOW_RANGE = 110
const SHADOW_DISTANCE = 250
export const EQUINOX_DATE = '2026-03-20T14:46:00Z'

/** Returns the reference solar longitude at the March equinox so observer coordinates can aim `Sky`'s sun. */
export function equinoxSunLongitude(sky: Sky): number {
  sky.update(0)
  return (12 - sky.state.solarTime) * 15
}

/** Orients a `Sky` built on `EQUINOX_DATE` to match a world-space unit sun direction vector. */
export function setSkySunDirection(sky: Sky, dir: THREE.Vector3, sunLon: number): THREE.Vector3 {
  const unit = dir.clone().normalize()
  const delta = Math.asin(THREE.MathUtils.clamp(-unit.x, -1, 1))
  const lat = Math.atan2(unit.z, unit.y)
  sky.set({
    observer: { latitude: THREE.MathUtils.radToDeg(lat), longitude: sunLon + THREE.MathUtils.radToDeg(delta) }
  })
  sky.update(0)
  return unit
}

/** Orients a `Sky` built on `EQUINOX_DATE` to `(elevationDeg, azimuthDeg)` in Three.js spherical coordinates. */
export function setSkySunAngles(sky: Sky, elevationDeg: number, azimuthDeg: number, sunLon: number): THREE.Vector3 {
  const dir = new THREE.Vector3().setFromSphericalCoords(
    1,
    THREE.MathUtils.degToRad(90 - elevationDeg),
    THREE.MathUtils.degToRad(azimuthDeg)
  )
  return setSkySunDirection(sky, dir, sunLon)
}

/**
 * Photoreal-ish outdoor setup for a WebGPURenderer: `threejs-sky` atmosphere + volumetric clouds + IBL,
 * a shadow-casting sun with wide soft-edge coverage that follows the camera, sun-aware aerial
 * perspective haze, ACES tone mapping and bloom.
 */
export interface EnvironmentOptions {
  /** Reuse an existing spherical (or flat) World instead of creating the default 120 km north-pole globe. */
  world?: World
  /** Flatten a circular pad at the north-pole origin when auto-creating the globe world. */
  flatPad?: GlobeFlatPadOptions
  /** Use full earthLike planetary climate belts when auto-creating the globe world. */
  planetScale?: boolean
  /** Mount streaming spherical `WorldTerrain` automatically (default `true`). */
  terrain?: boolean
  /** Overrides passed to `createGlobeTerrain`. */
  terrainOptions?: TerrainInput
  /** Cloud overrides merged on top of `DEMO_GLOBE_CLOUDS`. */
  clouds?: Partial<CloudOptions>
  /** Initial sun elevation, degrees (default `28`). */
  sunElevation?: number
  /** Initial sun azimuth, degrees (default `50`). */
  sunAzimuth?: number
  /** Cast shadows from `Sky`'s sun (default `true`). */
  shadows?: boolean
}

/**
 * Photoreal-ish spherical-globe outdoor setup for a WebGPURenderer: a `threejs-biomes` globe world
 * (`R = 120 km`) + streaming `WorldTerrain`, `threejs-sky` atmosphere + volumetric clouds + IBL,
 * shadow-casting sun with wide soft-edge coverage, altitude-aware aerial perspective haze,
 * ACES tone mapping and bloom.
 */
export function createEnvironment(
  renderer: THREE.WebGPURenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  options: EnvironmentOptions = {}
) {
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 0.86
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFShadowMap

  const ownsWorld = !options.world
  const world =
    options.world ??
    createGlobeWorld({
      flatPad: options.flatPad,
      planetScale: options.planetScale
    })
  const sphere = world.options.surface === 'sphere'
  const origin = world.frame.origin
  const planetCenter: [number, number, number] = sphere ? [-origin[0], -origin[1], -origin[2]] : [0, -6.371e6, 0]
  const radius = sphere ? world.options.radius || DEMO_GLOBE_RADIUS : 6.371e6

  const sky = new Sky({
    renderer,
    scene,
    camera,
    world,
    clock: { date: EQUINOX_DATE, paused: true },
    observer: sphere ? { frame: 'planet', planetCenter } : { latitude: 0, longitude: 0 },
    atmosphere: sphere ? DEMO_GLOBE_ATMOSPHERE : undefined,
    clouds: { ...DEMO_GLOBE_CLOUDS, ...options.clouds },
    lighting: {
      shadows: options.shadows ?? true,
      lightDistance: SHADOW_DISTANCE,
      sunIntensity: 3.2,
      environmentIntensity: 0.52,
      environmentFacesPerFrame: 6,
      fog: false,
      autoExposure: false
    }
  })
  const sunLon = sphere ? 0 : equinoxSunLongitude(sky)

  const sun = sky.sun
  sun.shadow.mapSize.set(4096, 4096)
  sun.shadow.radius = 2
  sun.shadow.bias = -0.00035
  sun.shadow.normalBias = 0.04
  Object.assign(sun.shadow.camera, {
    left: -SHADOW_RANGE,
    right: SHADOW_RANGE,
    top: SHADOW_RANGE,
    bottom: -SHADOW_RANGE,
    near: 1,
    far: 600
  })
  sun.shadow.camera.updateProjectionMatrix()

  // Fade shadows smoothly over the outer 12% of the shadow box so no diagonal rectangle seams appear.
  const pcfFilter = PCFShadowFilter as unknown as (inputs: Record<string, unknown>) => THREE.Node<'float'>
  ;(sun.shadow as THREE.DirectionalLightShadow & { filterNode?: unknown }).filterNode = (inputs: {
    depthTexture: THREE.DepthTexture
    shadowCoord: THREE.Node
    shadow: THREE.DirectionalLightShadow
    depthLayer: number
  }) => {
    const pcf = pcfFilter(inputs)
    const coord = inputs.shadowCoord as unknown as {
      x: THREE.Node<'float'>
      y: THREE.Node<'float'>
    }
    const edgeX = min(coord.x, float(1).sub(coord.x))
    const edgeY = min(coord.y, float(1).sub(coord.y))
    const edgeFade = smoothstep(0.0, 0.12, min(edgeX, edgeY))
    return mix(float(1), pcf, edgeFade)
  }

  // Keep a FogExp2 instance on `scene.fog` so callers like `corn.ts` (`scene.fog.density = ...`)
  // drive the density of the sun-aware aerial perspective node below, fading out gently cleanly into space.
  const sceneFog = new THREE.FogExp2(HAZE, 0.0014)
  scene.fog = sceneFog
  const uSunDir = uniform(new THREE.Vector3(0.4, 0.5, 0.3).normalize())
  const fogDensity = uniform(sceneFog.density)
    .setGroup(renderGroup)
    .onRenderUpdate(() => sceneFog.density)
  const toFrag = positionWorld.sub(cameraPosition)
  const dist = length(toFrag)
  const viewDir = toFrag.div(max(dist, 1e-4))
  const mu = dot(viewDir, uSunDir)

  // Altitude attenuation: exact 1D exponential height integral across a 200 m aerosol scale height,
  // tapering off above ~2 km so orbital zooms reveal clean atmospheric limb scattering.
  const scaleHeight = 200
  const camAlt = sphere
    ? max(float(0), length(cameraPosition.sub(vec3(planetCenter[0], planetCenter[1], planetCenter[2]))).sub(radius))
    : max(float(0), cameraPosition.y)
  const fragAlt = sphere
    ? length(positionWorld.sub(vec3(planetCenter[0], planetCenter[1], planetCenter[2]))).sub(radius)
    : positionWorld.y
  const camY = clamp(camAlt, -40, 2000)
  const dy = fragAlt.sub(camAlt).div(scaleHeight)
  const startDens = exp(camY.div(scaleHeight).negate())
  const heightFactor = select(abs(dy).lessThan(1e-3), float(1).sub(dy.mul(0.5)), float(1).sub(exp(dy.negate())).div(dy))
  const opticalDepth = fogDensity.mul(dist).mul(startDens).mul(heightFactor)
  const orbitFade = float(1).sub(smoothstep(1800, 9500, camAlt))
  const fogFactor = float(1)
    .sub(exp(opticalDepth.mul(opticalDepth).negate()))
    .mul(orbitFade)

  // Sun-aware scattering: warm forward Mie glow toward the sun, balanced Rayleigh blue away.
  const sunElev = clamp(uSunDir.y, 0, 1)
  const lowSun = float(1).sub(smoothstep(0.03, 0.35, sunElev))
  const daylight = smoothstep(-0.08, 0.22, uSunDir.y)
  const rayleighCool = mix(vec3(0.3, 0.44, 0.72), vec3(0.22, 0.3, 0.52), lowSun)
  const mieWarm = mix(vec3(0.76, 0.6, 0.4), vec3(0.88, 0.5, 0.24), lowSun)
  const forwardBroad = pow(clamp(mu.mul(0.5).add(0.5), 0, 1), 2.4).mul(0.42)
  const forwardAureole = pow(max(mu, 0), 6).mul(0.58)
  const mieWeight = clamp(forwardBroad.add(forwardAureole), 0, 1)
  const horizonLift = smoothstep(-0.35, 0.15, viewDir.y).mul(0.22).add(0.84)
  const aerialColor = mix(rayleighCool, mieWarm, mieWeight).mul(horizonLift).mul(daylight)
  ;(scene as THREE.Scene & { fogNode?: THREE.Node | null }).fogNode = fog(aerialColor, fogFactor)

  const terrain = options.terrain === false ? null : createGlobeTerrain(world, camera, scene, options.terrainOptions)
  terrain?.update(24)

  const sunDir = new THREE.Vector3()
  const camX = new THREE.Vector3()
  const camYVec = new THREE.Vector3()
  const worldUp = new THREE.Vector3(0, 1, 0)
  const altUp = new THREE.Vector3(0, 0, 1)

  /** Keep the shadow frustum centred on the camera (common 105), snapped in light space to avoid shimmer. */
  const sunFocus = new THREE.Vector3()
  function placeSun(target: THREE.Vector3) {
    const cam = sun.shadow.camera
    const texel = (cam.right - cam.left) / sun.shadow.mapSize.x
    const upRef = Math.abs(sunDir.y) > 0.99 ? altUp : worldUp
    camX.crossVectors(upRef, sunDir).normalize()
    camYVec.crossVectors(sunDir, camX)
    const tx = Math.round(target.dot(camX) / texel) * texel
    const ty = Math.round(target.dot(camYVec) / texel) * texel
    const tz = target.dot(sunDir)
    sun.target.position.set(0, 0, 0).addScaledVector(camX, tx).addScaledVector(camYVec, ty).addScaledVector(sunDir, tz)
    sun.position.copy(sun.target.position).addScaledVector(sunDir, SHADOW_DISTANCE)
    sun.target.updateMatrixWorld()
    sun.updateMatrixWorld()
  }

  function setSun(elevationDeg: number, azimuthDeg: number) {
    const d = sphere
      ? setGlobeSkySun(sky, elevationDeg, azimuthDeg)
      : setSkySunAngles(sky, elevationDeg, azimuthDeg, sunLon)
    sunDir.copy(d)
    uSunDir.value.copy(d)
    const low = 1 - THREE.MathUtils.smoothstep(d.y, 0.02, 0.35)
    sceneFog.color.setRGB(0.45 + 0.25 * low, 0.62 - 0.05 * low, 0.86 - 0.32 * low)
    if (terrain && sphere) syncGlobeTerrain(terrain, world, d)
    placeSun(shadowFocus(camera, sun.shadow.camera, sunFocus))
  }
  setSun(options.sunElevation ?? 28, options.sunAzimuth ?? 50)

  const pipeline = new THREE.RenderPipeline(renderer)
  const scenePass = pass(scene, camera)
  const color = scenePass.getTextureNode('output')
  const bloomPass = bloom(color, 0.08, 0.25, 3.2) // HDR threshold keeps bloom to the sun disc and specular glints
  pipeline.outputNode = color.add(bloomPass)

  /** `target` is ignored: shadows follow the camera (common 105). */
  function follow(_target?: THREE.Vector3) {
    if (sphere && camera instanceof THREE.PerspectiveCamera) {
      updateGlobeClipPlanes(
        camera,
        planetCenter,
        radius,
        0.5,
        undefined,
        world.height(camera.position.x, camera.position.z)
      )
    }
    sky.update(0)
    if (terrain && sphere) syncGlobeTerrain(terrain, world, sky.state.sunDirection)
    placeSun(shadowFocus(camera, sun.shadow.camera, sunFocus))
  }

  return {
    sky,
    sun,
    world,
    terrain,
    pipeline,
    bloomPass,
    setSun,
    follow,
    render: () => pipeline.render(),
    dispose() {
      pipeline.dispose()
      bloomPass.dispose()
      terrain?.dispose()
      if (ownsWorld) {
        // World has no GPU resources, release references cleanly.
      }
      ;(scene as THREE.Scene & { fogNode?: THREE.Node | null }).fogNode = null
      scene.fog = null
      scene.environment = null
      sky.dispose()
    }
  }
}

/** Screen-space derivative bump mapping (Mikkelsen 2010), guarded against degenerate triangles. */
function perturbNormal(height: THREE.Node<'float'>, strength: number | THREE.Node<'float'>): THREE.Node<'vec3'> {
  const sx = dFdx(positionView)
  const sy = dFdy(positionView)
  const n = normalView
  const r1 = sy.cross(n)
  const r2 = n.cross(sx)
  const det = sx.dot(r1)
  const dh = vec2(dFdx(height), dFdy(height)).mul(strength)
  const grad = det.sign().mul(dh.x.mul(r1).add(dh.y.mul(r2)))
  const perturbed = det.abs().mul(n).sub(grad)
  return normalize(select(dot(perturbed, perturbed).greaterThan(1e-20), perturbed, n))
}

const asFloat = (v: THREE.Node | number): THREE.Node<'float'> =>
  typeof v === 'number' ? float(v) : (v as THREE.Node<'float'>)

/** Applies optional live `burn`, `wetness`, and `snow` states to a procedural ground surface. */
function applyGroundWeather(
  baseColor: THREE.Node<'vec3'>,
  baseRoughness: THREE.Node<'float'>,
  baseNormal: THREE.Node<'vec3'>,
  baseSpecularIntensity: THREE.Node<'float'>,
  p: THREE.Node<'vec2'>,
  nMacro: THREE.Node<'float'>,
  nMid: THREE.Node<'float'>,
  nDetail: THREE.Node<'float'>,
  resolved: (wavelength: number) => THREE.Node<'float'>,
  aaStep: (edge: THREE.Node<'float'> | number, v: THREE.Node<'float'>) => THREE.Node<'float'>,
  weather: GroundWeather
) {
  let color = baseColor
  let roughness = baseRoughness
  let normal = baseNormal
  let specularIntensity = baseSpecularIntensity

  if (weather.burn !== undefined) {
    const burn = clamp(asFloat(weather.burn), 0, 1)
    const burnEdge = nMacro.mul(0.55).add(nMid.mul(0.3)).add(nDetail.mul(0.15))
    const edgeBand = burn.mul(burn.oneMinus()).mul(4).add(0.15)
    const charred = aaStep(0.45, burn.add(burnEdge.sub(0.5).mul(0.35).mul(edgeBand)))
    const scorched = smoothstep(0.03, 0.42, burn).mul(charred.oneMinus())
    color = mix(color, color.mul(vec3(0.42, 0.22, 0.1)), scorched.mul(0.8))
    const ashPocket = nMid.mul(nMid).mul(0.35).add(nDetail.mul(0.1))
    const ash = smoothstep(0.65, 1.0, burn).mul(ashPocket)
    const charCol = mix(vec3(0.022, 0.019, 0.016), color.mul(0.12), 0.28)
    color = mix(color, mix(charCol, vec3(0.15, 0.14, 0.13), ash), charred)
    roughness = mix(roughness, float(0.95), charred)
    specularIntensity = mix(specularIntensity, float(0.06), charred)
  }

  if (weather.wetness !== undefined) {
    const wet = clamp(asFloat(weather.wetness), 0, 1)
    const lum = dot(color, vec3(0.2126, 0.7152, 0.0722))
    const soaked = mix(vec3(lum), color, 1.25).mul(0.48)
    color = mix(color, soaked, wet)
    roughness = mix(roughness, float(0.28), wet.mul(0.82))
    specularIntensity = mix(specularIntensity, float(0.42), wet.mul(0.5))
    const flat = smoothstep(0.9, 0.99, clamp(normalWorld.y, 0, 1))
    const basin = nMacro.mul(0.45).add(nMid.mul(0.35)).add(nDetail.mul(0.2))
    const puddle = flat.mul(smoothstep(basin.sub(0.12), basin.add(0.12), wet.mul(0.82)))
    color = mix(color, color.mul(0.68), puddle)
    roughness = mix(roughness, float(0.08), puddle)
    specularIntensity = mix(specularIntensity, float(0.85), puddle)
    normal = normalize(mix(normal, normalView, puddle.mul(0.7)))
  }

  if (weather.snow !== undefined) {
    const snow = clamp(asFloat(weather.snow), 0, 1)
    const up = clamp(normalWorld.y, 0, 1)
    const snowEdge = nMid.sub(0.5).mul(0.45).add(nDetail.sub(0.5).mul(0.2))
    const threshold = float(1).sub(snow.mul(0.65))
    const cover = smoothstep(threshold, threshold.add(0.14), up.add(snowEdge)).mul(smoothstep(0, 0.08, snow))
    const sparkle = mix(
      float(0),
      smoothstep(0.82, 0.95, mx_noise_float(p.mul(26).add(cameraPosition.xz.mul(0.03)))),
      resolved(0.06)
    )
      .mul(cover)
      .mul(0.35)
    const drift = nMacro.mul(0.06).add(nMid.mul(0.04)).add(0.9)
    const snowShade = mix(vec3(0.78, 0.85, 0.95), vec3(0.95, 0.97, 1.0), up.mul(0.5).add(0.5)).mul(drift)
    color = mix(color, snowShade, cover).add(vec3(sparkle))
    roughness = mix(roughness, float(0.72), cover).sub(sparkle.mul(0.3)).clamp(0.05, 1)
    specularIntensity = mix(specularIntensity, float(0.24), cover)
    normal = normalize(mix(normal, perturbNormal(nDetail.mul(0.5).add(nMid.mul(0.35)), 0.045), cover.mul(0.85)))
  }

  return { color, roughness, normal, specularIntensity }
}

/**
 * Ground material for both meadow/farmland (`grass` provided: warm dry thatch/soil under grass
 * and micro-bumped gravel dirt paths/distant hills) and forest scenes (no `grass`: procedural PBR
 * soil, moss, fallen pine needles/leaf litter, world-space bump, and optional live weather states).
 */
export function createGroundMaterial(grass?: Grass, weather?: GroundWeather) {
  const p = positionWorld.xz
  const footprint = max(length(fwidth(p)), 1e-4)
  const resolved = (wavelength: number) => smoothstep(1.2, 3.5, float(wavelength).div(footprint))
  const aaStep = (edge: THREE.Node<'float'> | number, v: THREE.Node<'float'>) => {
    const w = max(fwidth(v), 1e-4)
    const e = typeof edge === 'number' ? float(edge) : edge
    return smoothstep(e.sub(w), e.add(w), v)
  }

  const material = new THREE.MeshPhysicalNodeMaterial({
    roughness: 0.92,
    metalness: 0,
    specularIntensity: 0.12
  })

  if (grass) {
    const u = grass.uniforms
    const nMacro = mx_noise_float(p.mul(0.07)).mul(0.5).add(0.5)
    const nMid = mx_noise_float(p.mul(0.35)).mul(0.5).add(0.5)
    const nMeso = mix(float(0.5), mx_fractal_noise_float(p.mul(1.1), 3, 2.0, 0.5).mul(0.5).add(0.5), resolved(0.95))
    const nFine = mix(float(0.5), mx_noise_float(p.mul(2.7)).mul(0.5).add(0.5), resolved(0.37))
    const nMicro = mix(float(0.5), mx_noise_float(p.mul(9.0)).mul(0.5).add(0.5), resolved(0.11))
    const pebbleWarp = vec2(nMeso, nFine).sub(0.5).mul(0.55)
    const pebbleCoarseCell = mx_worley_noise_vec2(p.mul(2.1).add(pebbleWarp))
    const pebbleFineCell = mx_worley_noise_vec2(p.mul(6.2).add(pebbleWarp.mul(0.6)))
    const pebblesCoarse = mix(float(0.22), smoothstep(0.42, 0.08, pebbleCoarseCell.x), resolved(0.48))
    const pebblesFine = mix(float(0.2), smoothstep(0.4, 0.08, pebbleFineCell.x), resolved(0.16))
    const pebbles = pebblesFine.mul(0.58).add(pebblesCoarse.mul(0.42))

    // Rich shaded humus & warm dry thatch under grass, darkened at roots via `aoNode` so blades
    // pop crisply while preserving warm organic mottling rather than cool grey-taupe putty.
    const thatch = vec3(0.145, 0.095, 0.036)
    const loam = vec3(0.042, 0.026, 0.012)
    const strawFlecks = smoothstep(0.45, 0.8, nFine.mul(0.55).add(nMicro.mul(0.45)))
    const warmSoil = mix(loam, thatch, nMeso.mul(0.42).add(nFine.mul(0.33)).add(strawFlecks.mul(0.35)))
    const under = mix(warmSoil, u.baseColor.mul(0.65), 0.2)

    // Exposed dirt paths & agricultural soil: warm sun-baked tan/ochre clearly separated from
    // shaded grass humus, with packed loam ruts, pale mineral gravel chips, and crevice AO.
    const dirtLoam = vec3(0.16, 0.1, 0.045)
    const dirtDust = vec3(0.35, 0.245, 0.13)
    const gravelStone = vec3(0.42, 0.37, 0.295)
    const creviceAO = float(1).sub(smoothstep(0.24, 0.45, pebbleFineCell.x).mul(0.18).mul(resolved(0.16)))
    const dirtBody = mix(dirtLoam, dirtDust, nMeso.mul(0.55).add(nFine.mul(0.45)))
    const dirt = mix(dirtBody, gravelStone, clamp(pebbles.mul(0.55), 0, 0.58))
      .mul(float(0.84).add(nMid.mul(0.18)).add(nMeso.mul(0.14)))
      .mul(creviceAO)

    const coverage = grass.mapNode(p).coverage
    const covBlend = smoothstep(0.15, 0.7, coverage)
    const shoulder = smoothstep(0.02, 0.28, coverage).mul(smoothstep(0.75, 0.35, coverage))
    const shoulderZone = smoothstep(0.55, 0.05, coverage)
    const shoulderGrit = mix(float(0.5), mx_noise_float(p.mul(16.0)).mul(0.5).add(0.5), resolved(0.06))
    const shoulderPebbles = pebbles.mul(shoulderZone)

    const distToCam = distance(positionWorld, cameraPosition)
    // Dark humus only where blades are dense: as the LODs thin them out, the soil turns meadow-coloured by the
    // same amount, so no dark band shows through the 20–60 m thinning (grass #01).
    const thinned = float(1).sub(grass.densityNode(distToCam))
    const farBlend = max(smoothstep(22, 95, distToCam), thinned)
    const dryPatch = smoothstep(0.42, 0.72, nMacro).mul(u.patchiness)
    const meadowBase = mix(u.baseColor, u.tipColor, 0.44)
    const field = mix(meadowBase, vec3(0.26, 0.2, 0.085), dryPatch.mul(0.38)).mul(
      float(0.86).add(nMacro.mul(0.26)).add(nMeso.sub(0.5).mul(0.18))
    )
    const underDetailed = mix(
      under,
      gravelStone.mul(float(0.72).add(shoulderGrit.mul(0.35))),
      clamp(shoulderPebbles.mul(0.38), 0, 0.35)
    )
    const ground = mix(underDetailed, field, farBlend)

    let color: THREE.Node<'vec3'> = mix(dirt, ground, covBlend).mul(float(1).sub(shoulder.mul(0.22)))
    let roughness: THREE.Node<'float'> = mix(
      mix(float(0.92), float(0.54), pebbles),
      mix(float(0.92).sub(shoulderPebbles.mul(0.2)), float(0.84), farBlend),
      covBlend
    )
    let specularIntensity: THREE.Node<'float'> = mix(
      mix(float(0.28), float(0.58), pebbles),
      mix(float(0.2), float(0.45), shoulderPebbles),
      covBlend
    )
    const dirtHeight = pebbles
      .mul(0.26)
      .add(nFine.mul(0.28))
      .add(nMicro.mul(0.14))
      .add(nMeso.mul(0.42))
      .add(nMid.mul(0.38))
      .add(shoulderGrit.mul(0.1))
    const meadowHeight = nFine
      .mul(0.22)
      .add(nMeso.mul(0.42))
      .add(nMid.mul(0.45))
      .add(nMacro.mul(0.35))
      .add(shoulderPebbles.mul(0.2))
      .add(shoulderGrit.mul(shoulderZone).mul(0.12))
    let normal = perturbNormal(mix(dirtHeight, meadowHeight, covBlend), mix(float(0.36), float(0.24), covBlend))

    if (weather && (weather.wetness || weather.snow || weather.burn)) {
      const w = applyGroundWeather(
        color,
        roughness,
        normal,
        specularIntensity,
        p,
        nMacro,
        nMid,
        nFine,
        resolved,
        aaStep,
        weather
      )
      color = w.color
      roughness = w.roughness
      normal = w.normal
      specularIntensity = w.specularIntensity
    }

    material.colorNode = color
    material.roughnessNode = roughness
    material.normalNode = normal
    material.specularIntensityNode = specularIntensity
    material.aoNode = mix(float(1), mix(float(0.26), float(0.56), farBlend), covBlend).mul(
      float(1).sub(shoulder.mul(0.18))
    )
    return material
  }

  // Non-grass forest floor: procedural PBR soil, moss, fallen pine needles / leaf litter & stone grit.
  const warp = vec2(mx_noise_float(p.mul(0.045).add(11.3)), mx_noise_float(p.mul(0.045).add(47.1))).mul(4.5)
  const pw = p.add(warp)
  const slope = float(1).sub(clamp(normalWorld.y, 0, 1))
  const valley = smoothstep(8, -10, positionWorld.y)

  const nMacro = mx_fractal_noise_float(pw.mul(0.035), 2, 2.0, 0.5).mul(0.5).add(0.5)
  const nMid = mx_noise_float(pw.mul(0.18).add(5.2)).mul(0.5).add(0.5)
  const nMeso = mx_fractal_noise_float(pw.mul(0.55), 3, 2.0, 0.5).mul(0.5).add(0.5)
  const nDetail = mix(float(0.5), mx_noise_float(p.mul(1.4)).mul(0.5).add(0.5), resolved(0.7))
  const nNeedle = mix(
    float(0.5),
    mx_noise_float(vec2(p.x.mul(5.5), p.y.mul(3.2)).add(nDetail.mul(1.4)))
      .mul(0.5)
      .add(0.5),
    resolved(0.22)
  )
  const pebbleCell = mx_worley_noise_vec2(p.mul(2.9).add(vec2(nDetail.mul(0.65), nMid.mul(0.65))))
  const pebbles = mix(float(0.45), smoothstep(0.42, 0.1, pebbleCell.x), resolved(0.35)).mul(
    smoothstep(0.32, 0.72, nMeso)
  )
  const grit = mix(float(0.5), mx_noise_float(p.mul(8.5)).mul(0.5).add(0.5), resolved(0.12))

  const soil = mix(
    vec3(0.095, 0.068, 0.044),
    vec3(0.175, 0.125, 0.082),
    nMeso.mul(0.35).add(nDetail.mul(0.4)).add(grit.mul(0.25))
  )
  const litter = mix(
    vec3(0.19, 0.115, 0.055),
    vec3(0.29, 0.19, 0.095),
    nNeedle.mul(0.55).add(nMeso.mul(0.2)).add(nDetail.mul(0.25))
  )
  const moss = mix(
    vec3(0.065, 0.115, 0.036),
    vec3(0.115, 0.175, 0.058),
    nDetail.mul(0.45).add(nNeedle.mul(0.35)).add(nMeso.mul(0.2))
  )
  const stone = mix(
    vec3(0.18, 0.17, 0.155),
    vec3(0.27, 0.255, 0.23),
    pebbles.mul(0.45).add(nMeso.mul(0.2)).add(grit.mul(0.35))
  )

  const litterWeight = smoothstep(0.25, 0.72, nMacro.mul(0.65).add(nMid.mul(0.35))).mul(smoothstep(0.28, 0.05, slope))
  const mossWeight = smoothstep(0.35, 0.78, nMid.mul(0.6).add(valley.mul(0.4))).mul(smoothstep(0.22, 0.04, slope))
  const stoneWeight = clamp(
    smoothstep(0.08, 0.3, slope.add(nMacro.sub(0.5).mul(0.12))).add(
      pebbles.mul(0.32).mul(smoothstep(0.65, 0.35, litterWeight))
    ),
    0,
    1
  )

  let color: THREE.Node<'vec3'> = mix(soil, litter, litterWeight)
  color = mix(color, moss, mossWeight.mul(0.85))
  color = mix(color, stone, stoneWeight)

  let roughness: THREE.Node<'float'> = mix(
    mix(float(0.9), float(0.82), litterWeight),
    float(0.58).add(grit.mul(0.12)),
    stoneWeight
  )
  roughness = mix(roughness, float(0.88), mossWeight.mul(0.85))
  let specularIntensity: THREE.Node<'float'> = mix(
    float(0.26),
    float(0.52),
    stoneWeight.mul(0.65).add(pebbles.mul(0.35))
  )

  const height = nMacro
    .mul(0.4)
    .add(nMid.mul(0.36))
    .add(nMeso.mul(0.34))
    .add(nDetail.mul(0.32))
    .add(nNeedle.mul(litterWeight).mul(0.2))
    .add(pebbles.mul(stoneWeight.mul(0.55).add(0.25)).mul(0.28))
    .add(grit.mul(0.14))
  let normal = perturbNormal(height, 0.28)

  if (weather && (weather.wetness || weather.snow || weather.burn)) {
    const w = applyGroundWeather(
      color,
      roughness,
      normal,
      specularIntensity,
      p,
      nMacro,
      nMid,
      nDetail,
      resolved,
      aaStep,
      weather
    )
    color = w.color
    roughness = w.roughness
    normal = w.normal
    specularIntensity = w.specularIntensity
  }

  material.colorNode = color
  material.roughnessNode = roughness
  material.normalNode = normal
  material.specularIntensityNode = specularIntensity
  material.aoNode = mix(float(0.68), float(1), nMeso.mul(0.55).add(nDetail.mul(0.45)))
  return material
}

/** Erases a winding dirt path into a grass map. */
export function paintPath(map: GrassMap) {
  for (let z = -150; z <= 150; z += 0.5) {
    const x = Math.sin(z * 0.045) * 14 + Math.sin(z * 0.013) * 22 + 6
    map.paint(x, z, { mode: 'erase', radius: 1.9, strength: 1 })
  }
}

/** Top-down preview of a grass map (green = grass, tan = bare). Call `update()` each frame. */
export function createMinimap(map: GrassMap, size = 160) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 128
  Object.assign(canvas.style, {
    position: 'fixed',
    left: '12px',
    bottom: '12px',
    width: `${size}px`,
    height: `${size}px`,
    border: '1px solid #fff6',
    borderRadius: '6px',
    imageRendering: 'pixelated',
    zIndex: '10'
  })
  const ctx = canvas.getContext('2d')!
  const img = ctx.createImageData(128, 128)
  let version = -1
  const marker = { x: 0, z: 0 }
  function update(viewer?: THREE.Vector3) {
    if (viewer) Object.assign(marker, { x: viewer.x, z: viewer.z })
    if (map.texture.version !== version) {
      version = map.texture.version
      const step = map.resolution / 128
      for (let j = 0; j < 128; j++) {
        for (let i = 0; i < 128; i++) {
          const k = (Math.floor(j * step) * map.resolution + Math.floor(i * step)) * 4
          const c = map.data[k] / 255
          const h = map.data[k + 1] / 255
          const o = (j * 128 + i) * 4
          img.data[o] = 150 - c * 110
          img.data[o + 1] = 125 + c * (40 + h * 60)
          img.data[o + 2] = 90 - c * 60
          img.data[o + 3] = 255
        }
      }
    }
    ctx.putImageData(img, 0, 0)
    const mx = ((marker.x - map.minX) / map.size) * 128
    const mz = ((marker.z - map.minZ) / map.size) * 128
    ctx.fillStyle = '#ff3b30'
    ctx.fillRect(mx - 2, mz - 2, 4, 4)
  }
  return { canvas, update }
}

/**
 * Procedural ashlar limestone/travertine plaza material with anti-aliased mortar joints,
 * per-slab grain variation, weathered roughness, and optional urban street asphalt band.
 */
export function createPlazaGroundMaterial(
  options: { tileScale?: number; streetZ?: readonly [number, number] } = {}
): THREE.MeshStandardNodeMaterial {
  const tileScale = options.tileScale ?? 1.25
  const p = positionWorld.xz
  const uvTile = vec2(p.x.add(floor(p.y.div(tileScale)).mul(tileScale * 0.5)), p.y).div(tileScale)
  const cell = floor(uvTile)
  const f = fract(uvTile)
  const edge = min(min(f.x, float(1).sub(f.x)), min(f.y, float(1).sub(f.y)))
  const fw = clamp(max(length(fwidth(uvTile)), 1e-4), 1e-4, 0.25)
  const jointMask = float(1).sub(smoothstep(float(0.014), float(0.014).add(fw.mul(1.8)), edge))
  const bevel = smoothstep(float(0.01), float(0.06), edge)

  const cellSeed = cell.x.mul(127.1).add(cell.y.mul(311.7))
  const slabTone = hash(cellSeed).sub(0.5).mul(0.09)
  const grainCoarse = mx_noise_float(p.mul(0.85)).mul(0.5).add(0.5)
  const grainFine = mx_noise_float(p.mul(5.2)).mul(0.5).add(0.5)
  const patina = mx_fractal_noise_float(p.mul(0.24), 3, 2.0, 0.5).mul(0.5).add(0.5)

  const warmStone = vec3(0.42, 0.39, 0.345)
  const coolStone = vec3(0.355, 0.345, 0.325)
  const mortarCol = vec3(0.165, 0.155, 0.145)
  const slabCol: THREE.Node<'vec3'> = mix(coolStone, warmStone, patina.mul(0.65).add(0.2))
    .add(vec3(slabTone))
    .mul(float(0.86).add(grainCoarse.mul(0.14)).add(grainFine.mul(0.09)))
    .mul(mix(float(0.76), float(1.0), bevel))

  let color: THREE.Node<'vec3'> = mix(slabCol, mortarCol, jointMask)
  let rough: THREE.Node<'float'> = mix(
    clamp(float(0.78).sub(grainCoarse.mul(0.16)).add(grainFine.mul(0.08)), 0.52, 0.92),
    float(0.95),
    jointMask
  )

  if (options.streetZ) {
    const [zMin, zMax] = options.streetZ
    const streetMask = smoothstep(zMin - 0.12, zMin + 0.12, p.y).mul(
      float(1).sub(smoothstep(zMax - 0.12, zMax + 0.12, p.y))
    )
    const curbBand = smoothstep(zMin - 0.42, zMin - 0.3, p.y)
      .mul(float(1).sub(smoothstep(zMin - 0.05, zMin + 0.05, p.y)))
      .add(smoothstep(zMax - 0.05, zMax + 0.05, p.y).mul(float(1).sub(smoothstep(zMax + 0.3, zMax + 0.42, p.y))))
      .clamp(0, 1)
    const agg = mx_noise_float(p.mul(18.0)).mul(0.5).add(0.5)
    const asphalt = vec3(0.065, 0.068, 0.072).mul(float(0.85).add(agg.mul(0.28)).add(patina.mul(0.12)))
    const zMid = (zMin + zMax) * 0.5
    const stripe = float(1)
      .sub(smoothstep(0.05, 0.09, abs(p.y.sub(zMid))))
      .mul(smoothstep(0.55, 0.6, abs(fract(p.x.mul(0.16)).sub(0.5))))
    const roadCol = mix(asphalt, vec3(0.62, 0.54, 0.24), stripe.mul(0.75))
    color = mix(color, vec3(0.46, 0.45, 0.43), curbBand)
    color = mix(color, roadCol, streetMask)
    rough = mix(rough, clamp(float(0.84).sub(patina.mul(0.16)).add(agg.mul(0.08)), 0.58, 0.95), streetMask)
  }

  const height = grainFine.mul(0.18).add(grainCoarse.mul(0.22)).add(bevel.mul(0.15)).sub(jointMask.mul(0.28))
  const eps = 0.04
  const dHdx = dFdx(height)
    .div(max(length(dFdx(positionWorld.xz)), 1e-4))
    .mul(eps)
  const dHdz = dFdy(height)
    .div(max(length(dFdy(positionWorld.xz)), 1e-4))
    .mul(eps)
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.78, metalness: 0.02 })
  mat.colorNode = color
  mat.roughnessNode = rough
  mat.normalNode = normalize(normalView.add(vec3(dHdx.negate(), 0, dHdz.negate()).mul(0.35)))
  mat.aoNode = mix(float(0.68), float(1), bevel.mul(float(1).sub(jointMask.mul(0.4))))
  return mat
}
