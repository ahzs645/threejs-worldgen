import * as THREE from 'three/webgpu'
import {
  abs,
  bumpMap,
  cameraPosition,
  distance,
  dot,
  float,
  floor,
  fract,
  mix,
  mrt,
  mx_noise_float,
  nodeObject,
  normalView,
  normalize,
  pass,
  positionLocal,
  positionWorld,
  sin,
  smoothstep,
  uniform,
  vec2,
  vec3,
  vec4
} from 'three/tsl'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { SkyMesh } from 'three/addons/objects/SkyMesh.js'
import { ao } from 'three/addons/tsl/display/GTAONode.js'
import { denoise } from 'three/addons/tsl/display/DenoiseNode.js'
import {
  createGdAssetCache,
  GD_FOOTPRINTS,
  GD_ROOF_STYLES,
  GdBuilding,
  listGdBuildingTypes,
  loadGdAssetManifest,
  loadGdBuildingAssets,
  resolveGdBuildingTypeOptions,
  type GdBuildingAssets,
  type GdBuildingInput,
  type GdFootprint,
  type GdRoofStyle
} from 'threejs-city'
import { createShaderWarmupDismiss, getDemoLoader, yieldToMain } from '../../shared/loading'
import { detectWebGPU } from '../../shared/demo-world-config'

const params = new URLSearchParams(location.search)
if (params.get('hideui') === '1') {
  document.body.classList.add('hide-ui')
}

const hud = document.getElementById('hud') as HTMLElement
const demoLoader = getDemoLoader()
const initTask = demoLoader.task('init', 20, 'Initializing WebGPU renderer…')
demoLoader.task('assets', 70, 'Loading GD asset manifest…')
demoLoader.task('build', 10, 'Preparing building solver…')

const hasWebGPU = await detectWebGPU(params)
const renderer = new THREE.WebGPURenderer({
  antialias: true,
  forceWebGL: params.has('webgl') || !hasWebGPU
})
const loaderDismiss = createShaderWarmupDismiss(demoLoader, renderer, 5)
renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
renderer.setSize(innerWidth, innerHeight)
renderer.toneMapping = THREE.ACESFilmicToneMapping
renderer.toneMappingExposure = 0.84
renderer.shadowMap.enabled = true
renderer.shadowMap.type = THREE.VSMShadowMap
document.body.appendChild(renderer.domElement)
await renderer.init().catch((err) => {
  demoLoader.fail(err)
  throw err
})
initTask.update(0.6, 'Baking sky environment…')
await yieldToMain()

const scene = new THREE.Scene()
const horizonColor = new THREE.Color('#c2d3e2')
scene.background = horizonColor
scene.fog = new THREE.Fog(horizonColor, 75, 250)

// Physical sky PMREM environment for realistic daylight IBL & window/metal reflections, paired with a
// calibrated atmospheric sky dome so the horizon never clips pure white under ACES tone mapping.
const SUN_ELEVATION_DEG = 38
const SUN_AZIMUTH_DEG = 42
const sunDir = new THREE.Vector3().setFromSphericalCoords(
  1,
  THREE.MathUtils.degToRad(90 - SUN_ELEVATION_DEG),
  THREE.MathUtils.degToRad(SUN_AZIMUTH_DEG)
)

const pmremSky = new SkyMesh()
pmremSky.scale.setScalar(900)
pmremSky.turbidity.value = 3.0
pmremSky.rayleigh.value = 1.45
pmremSky.mieCoefficient.value = 0.003
pmremSky.mieDirectionalG.value = 0.78
pmremSky.cloudCoverage.value = 0.25
pmremSky.cloudDensity.value = 0.4
pmremSky.sunPosition.value.copy(sunDir)
pmremSky.showSunDisc.value = false

const pmrem = new THREE.PMREMGenerator(renderer)
const envScene = new THREE.Scene()
const envGround = new THREE.Mesh(
  new THREE.CircleGeometry(1500, 32).rotateX(-Math.PI / 2),
  new THREE.MeshBasicMaterial({ color: '#4c4740' })
)
envGround.position.y = -4
envScene.add(pmremSky, envGround)
const envTarget = pmrem.fromScene(envScene, 0.02, 0.1, 2000)
scene.environment = envTarget.texture
scene.environmentIntensity = 0.32
initTask.done('Environment ready')
await yieldToMain()
pmremSky.geometry.dispose()
pmremSky.material.dispose()
envGround.geometry.dispose()
envGround.material.dispose()
pmrem.dispose()

// Calibrated daylight sky dome (soft atmospheric horizon haze blending smoothly into clear zenith blue)
function createDaylightSkyDome(): THREE.Mesh {
  const mat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false })
  const dir = normalize(positionLocal)
  const h = dir.y.clamp(-0.2, 1)
  const zenith = vec3(0.22, 0.42, 0.72)
  const midSky = vec3(0.46, 0.64, 0.84)
  const horizon = vec3(0.66, 0.75, 0.84)
  const lower = vec3(0.44, 0.46, 0.47)
  const upperGrad = mix(horizon, midSky, smoothstep(0.0, 0.24, h))
  const skyGrad = mix(upperGrad, zenith, smoothstep(0.18, 0.75, h))
  const sunGlow = dot(dir, vec3(sunDir.x, sunDir.y, sunDir.z))
    .clamp(0, 1)
    .pow(10)
    .mul(0.18)
  const finalSky = mix(lower, skyGrad.add(vec3(1.0, 0.94, 0.82).mul(sunGlow)), smoothstep(-0.04, 0.03, h))
  mat.colorNode = finalSky
  const dome = new THREE.Mesh(new THREE.SphereGeometry(900, 32, 20), mat)
  dome.frustumCulled = false
  return dome
}
scene.add(createDaylightSkyDome())

const camera = new THREE.PerspectiveCamera(42, innerWidth / innerHeight, 0.2, 1200)
const controls = new OrbitControls(camera, renderer.domElement)
controls.enableDamping = true
controls.maxPolarAngle = Math.PI * 0.495

// High-contrast sunlit key + balanced cool sky / warm earth hemisphere fill (matches Blender sun-to-sky contrast).
const sun = new THREE.DirectionalLight('#ffeed4', 4.6)
sun.castShadow = true
sun.shadow.mapSize.set(2048, 2048)
sun.shadow.radius = 4.0
sun.shadow.blurSamples = 20
sun.shadow.bias = -0.0004
sun.shadow.normalBias = 0.015
scene.add(sun, sun.target)

const hemi = new THREE.HemisphereLight('#c6d7eb', '#564d42', 0.38)
scene.add(hemi)

// Ground-truth ambient occlusion (GTAO + edge-preserving denoise) for realistic contact shadows & facade depth.
// A non-multisampled pre-pass provides depth/normals compatible with WebGPU WGSL textureGather while the main
// scene pass retains full MSAA antialiasing.
const pipeline = new THREE.RenderPipeline(renderer)
const prePass = pass(scene, camera, { samples: 0 })
prePass.setMRT(mrt({ output: normalView }))
const prePassNormal = prePass.getTextureNode()
const prePassDepth = prePass.getTextureNode('depth')

const scenePass = pass(scene, camera)
const scenePassColor = scenePass.getTextureNode('output')

const aoPass = ao(prePassDepth, prePassNormal, camera)
aoPass.resolutionScale = 0.5
aoPass.radius.value = 0.9
aoPass.thickness.value = 1.4
aoPass.scale.value = 1.5
aoPass.samples.value = 12
aoPass.useTemporalFiltering = false

const aoDenoised = denoise(aoPass.getTextureNode(), prePassDepth, prePassNormal, camera)
aoDenoised.radius.value = 4
aoDenoised.lumaPhi.value = 5
aoDenoised.depthPhi.value = 5
aoDenoised.normalPhi.value = 5

const aoFactor = mix(float(1), nodeObject(aoDenoised as unknown as THREE.Node<'vec4'>).r, float(0.78))
pipeline.outputNode = vec4(scenePassColor.rgb.mul(aoFactor), scenePassColor.a)

// Procedural world-space PBR textured ground: weathered architectural concrete/stone for city, natural grass for suburban/rural.
const uGroundMode = uniform(0) // 0 = weathered urban concrete/stone paving, 1 = residential/rural lawn grass
function createTexturedGroundMaterial(): THREE.MeshStandardNodeMaterial {
  const p = positionWorld.xz
  const camDist = distance(positionWorld, cameraPosition)
  const detailFade = float(1).sub(smoothstep(16, 85, camDist))
  const jointFade = float(1).sub(smoothstep(16, 62, camDist))

  // --- Weathered urban concrete / stone courtyard (subtle wide joints, aggregate grain, organic patina) ---
  const tileScale = float(3.6)
  const gridPos = p.div(tileScale)
  const cell = floor(gridPos)
  const local = fract(gridPos)
  const edgeDist = abs(local.sub(0.5)).mul(2)
  const jointX = smoothstep(0.986, 0.996, edgeDist.x)
  const jointZ = smoothstep(0.986, 0.996, edgeDist.y)
  const jointMask = jointX.add(jointZ).clamp(0, 1).mul(jointFade)

  const cellHash = fract(sin(dot(cell, vec2(127.1, 311.7))).mul(43758.5453))
  const macroPatch = mx_noise_float(p.mul(0.06)).mul(0.5).add(0.5)
  const midWear = mx_noise_float(p.mul(0.24)).mul(0.5).add(0.5)
  const fineGrain = mx_noise_float(p.mul(3.4)).mul(0.5).add(0.5)
  const microGrain = mx_noise_float(p.mul(11.0)).mul(0.5).add(0.5)

  const slabBase = mix(
    vec3(0.222, 0.217, 0.208),
    mix(vec3(0.214, 0.209, 0.2), vec3(0.232, 0.226, 0.216), cellHash),
    jointFade
  )
  const weathered = slabBase.mul(mix(float(0.86), float(1.12), macroPatch.mul(0.6).add(midWear.mul(0.4))))
  const grained = weathered.mul(
    mix(float(1), mix(float(0.91), float(1.08), fineGrain.mul(0.6).add(microGrain.mul(0.4))), detailFade)
  )
  const paveColor = mix(grained, vec3(0.14, 0.136, 0.13), jointMask.mul(0.32))
  const paveRough = mix(float(0.84), float(0.95), midWear.mul(0.55).add(fineGrain.mul(0.45)))
    .add(jointMask.mul(0.05))
    .clamp(0, 1)
  const paveBump = fineGrain.mul(0.45).add(microGrain.mul(0.35)).mul(detailFade).sub(jointMask.mul(0.45))

  // --- Natural mowed residential / rural grass (low-chroma photographic olive-emerald turf with organic patches) ---
  const grassMacro = mx_noise_float(p.mul(0.065)).mul(0.5).add(0.5)
  const grassClump = mx_noise_float(p.mul(0.36)).mul(0.5).add(0.5)
  const grassBlade = mx_noise_float(p.mul(4.5)).mul(0.5).add(0.5)
  const grassMicro = mx_noise_float(p.mul(14.0)).mul(0.5).add(0.5)

  const turfDark = vec3(0.068, 0.118, 0.04)
  const turfLight = vec3(0.125, 0.178, 0.064)
  const turfDry = vec3(0.148, 0.138, 0.072)
  const grassBase = mix(turfDark, turfLight, grassMacro.mul(0.6).add(grassClump.mul(0.4)))
  const grassTinted = mix(grassBase, turfDry, smoothstep(0.62, 0.88, grassClump).mul(0.3))
  const grassColor = grassTinted.mul(
    mix(float(1), mix(float(0.85), float(1.14), grassBlade.mul(0.6).add(grassMicro.mul(0.4))), detailFade)
  )
  const grassRough = mix(float(0.89), float(0.97), grassClump.mul(0.5).add(grassBlade.mul(0.5)))
  const grassBump = grassBlade.mul(0.55).add(grassMicro.mul(0.45)).mul(detailFade)

  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0.0 })
  mat.colorNode = mix(paveColor, grassColor, uGroundMode)
  mat.roughnessNode = mix(paveRough, grassRough, uGroundMode)
  mat.normalNode = bumpMap(mix(paveBump, grassBump, uGroundMode), mix(float(0.16), float(0.26), uGroundMode))
  return mat
}

// Ground seated slightly below y = 0 so flush ground-floor bases and driveways never z-fight.
const groundGeo = new THREE.CircleGeometry(420, 64)
const groundMat = createTexturedGroundMaterial()
const ground = new THREE.Mesh(groundGeo, groundMat)
ground.rotation.x = -Math.PI / 2
ground.position.y = -0.004
ground.receiveShadow = true
scene.add(ground)

// UI elements
const elType = document.getElementById('typeSelect') as HTMLSelectElement
const elSeed = document.getElementById('seedSlider') as HTMLInputElement
const elSeedVal = document.getElementById('seedVal') as HTMLElement
const elFootprint = document.getElementById('footprintSelect') as HTMLSelectElement
const elRoof = document.getElementById('roofSelect') as HTMLSelectElement
const elSizeX = document.getElementById('sizeXSlider') as HTMLInputElement
const elSizeXVal = document.getElementById('sizeXVal') as HTMLElement
const elSizeY = document.getElementById('sizeYSlider') as HTMLInputElement
const elSizeYVal = document.getElementById('sizeYVal') as HTMLElement
const elSizeZ = document.getElementById('sizeZSlider') as HTMLInputElement
const elSizeZVal = document.getElementById('sizeZVal') as HTMLElement
const elWingDrop = document.getElementById('wingDropSlider') as HTMLInputElement
const elWingDropVal = document.getElementById('wingDropVal') as HTMLElement
const elSetback = document.getElementById('setbackSlider') as HTMLInputElement
const elSetbackVal = document.getElementById('setbackVal') as HTMLElement
const elNoise = document.getElementById('noiseSlider') as HTMLInputElement
const elNoiseVal = document.getElementById('noiseVal') as HTMLElement
const elPitch = document.getElementById('pitchSlider') as HTMLInputElement
const elPitchVal = document.getElementById('pitchVal') as HTMLElement
const elRise = document.getElementById('riseSlider') as HTMLInputElement
const elRiseVal = document.getElementById('riseVal') as HTMLElement
const elClutter = document.getElementById('clutterSlider') as HTMLInputElement
const elClutterVal = document.getElementById('clutterVal') as HTMLElement
const elReset = document.getElementById('resetBtn') as HTMLButtonElement

for (const fp of GD_FOOTPRINTS) {
  const opt = document.createElement('option')
  opt.value = fp
  opt.textContent = fp
  elFootprint.appendChild(opt)
}
for (const rf of GD_ROOF_STYLES) {
  const opt = document.createElement('option')
  opt.value = rf
  opt.textContent = rf
  elRoof.appendChild(opt)
}

// Page-relative: root-absolute /assets/ 404s under the /demo/ base (common 103). The GLBs are in Git LFS.
const glbBase = new URL('../../assets/glb/', location.href).href
const manifestUrl = `${glbBase}manifest.json`
const notBuilt = (err: unknown) =>
  new Error(
    `Building module GLBs not found under ${glbBase} (scripts/blender/assets/glb/ is in Git LFS: run git lfs pull -I 'scripts/blender/assets/glb/**'). ${err}`
  )
const manifestTask = demoLoader.task('assets', 70, 'Fetching GD asset manifest…')
const manifest = await loadGdAssetManifest(manifestUrl).catch((err) => {
  demoLoader.fail(notBuilt(err))
  throw err
})
manifestTask.update(0.15, 'Catalog loaded')
const typeSlugs = listGdBuildingTypes(manifest)
const assetCache = createGdAssetCache()

// Populate grouped building-type selector
const groups = ['city', 'suburban', 'rural']
for (const grp of groups) {
  const og = document.createElement('optgroup')
  og.label = grp.charAt(0).toUpperCase() + grp.slice(1)
  for (const slug of typeSlugs) {
    const spec = manifest.buildingTypes[slug]
    if (spec.group !== grp) continue
    const opt = document.createElement('option')
    opt.value = slug
    opt.textContent = spec.name
    og.appendChild(opt)
  }
  elType.appendChild(og)
}

const requestedType = params.get('type')
let activeType = requestedType && manifest.buildingTypes[requestedType] ? requestedType : 'brownstone'
elType.value = activeType

const azDeg = Number.isFinite(Number(params.get('az'))) && params.has('az') ? Number(params.get('az')) : -36
const elDeg = Number.isFinite(Number(params.get('el'))) && params.has('el') ? Number(params.get('el')) : 21

let building: GdBuilding | null = null
let activeAssets: GdBuildingAssets | null = null
let loadToken = 0

function syncControlsFromBuilding(b: GdBuilding): void {
  const o = b.options
  elSeed.value = String(o.seed)
  elSeedVal.textContent = String(o.seed)
  elFootprint.value = o.footprint
  elRoof.value = o.roofStyle
  elSizeX.value = String(o.sizeX)
  elSizeXVal.textContent = String(o.sizeX)
  elSizeY.value = String(o.sizeY)
  elSizeYVal.textContent = String(o.sizeY)
  elSizeZ.value = String(o.sizeZ)
  elSizeZVal.textContent = String(o.sizeZ)
  elWingDrop.value = String(o.wingDrop)
  elWingDropVal.textContent = String(o.wingDrop)
  elSetback.value = o.setback.toFixed(2)
  elSetbackVal.textContent = o.setback.toFixed(2)
  elNoise.value = o.heightNoise.toFixed(2)
  elNoiseVal.textContent = o.heightNoise.toFixed(2)
  elPitch.value = o.roofPitch.toFixed(2)
  elPitchVal.textContent = o.roofPitch.toFixed(2)
  elRise.value = o.roofMaxRise.toFixed(2)
  elRiseVal.textContent = o.roofMaxRise.toFixed(2)
  elClutter.value = o.clutterDensity.toFixed(2)
  elClutterVal.textContent = o.clutterDensity.toFixed(2)
}

function fitSunShadow(b: GdBuilding): void {
  const box = b.stats.bounds
  if (box.isEmpty()) return
  const center = new THREE.Vector3()
  const size = new THREE.Vector3()
  box.getCenter(center)
  box.getSize(size)
  const radius = Math.max(size.length() * 0.5, 4)

  // Place sun far enough behind the building along sunDir and fit the orthographic shadow frustum
  // tightly to both the building bounds and its projected shadow on y = 0.
  const sunDist = Math.max(radius * 3.5, 36)
  sun.target.position.set(center.x, 0, center.z)
  sun.position.copy(sun.target.position).addScaledVector(sunDir, sunDist)
  sun.target.updateMatrixWorld()
  sun.updateMatrixWorld()

  const shadowCam = sun.shadow.camera
  shadowCam.position.copy(sun.position)
  shadowCam.up.set(0, 1, 0)
  shadowCam.lookAt(sun.target.position)
  shadowCam.updateMatrixWorld(true)
  const invView = shadowCam.matrixWorldInverse

  const pts: THREE.Vector3[] = []
  const xs = [box.min.x, box.max.x]
  const ys = [box.min.y, box.max.y]
  const zs = [box.min.z, box.max.z]
  for (const x of xs) {
    for (const y of ys) {
      for (const z of zs) {
        pts.push(new THREE.Vector3(x, y, z))
      }
    }
  }
  const projScale = Math.max(box.max.y, 0) / Math.max(sunDir.y, 0.15)
  for (const x of xs) {
    for (const z of zs) {
      pts.push(new THREE.Vector3(x - sunDir.x * projScale, 0, z - sunDir.z * projScale))
    }
  }

  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity
  for (const pt of pts) {
    pt.applyMatrix4(invView)
    if (pt.x < minX) minX = pt.x
    if (pt.x > maxX) maxX = pt.x
    if (pt.y < minY) minY = pt.y
    if (pt.y > maxY) maxY = pt.y
    if (pt.z < minZ) minZ = pt.z
    if (pt.z > maxZ) maxZ = pt.z
  }

  const pad = Math.max(radius * 0.12, 1.8)
  shadowCam.left = minX - pad
  shadowCam.right = maxX + pad
  shadowCam.bottom = minY - pad
  shadowCam.top = maxY + pad
  shadowCam.near = Math.max(0.5, -maxZ - pad * 2)
  shadowCam.far = -minZ + pad * 2
  shadowCam.updateProjectionMatrix()
}

function frameBuilding(b: GdBuilding): void {
  const box = b.stats.bounds
  if (box.isEmpty()) return
  const center = new THREE.Vector3()
  const size = new THREE.Vector3()
  box.getCenter(center)
  box.getSize(size)

  const radius = Math.max(size.length() * 0.5, 4)
  const fovRad = THREE.MathUtils.degToRad(camera.fov)
  const dist = (radius / Math.sin(fovRad * 0.5)) * 0.88
  const az = THREE.MathUtils.degToRad(azDeg)
  const el = THREE.MathUtils.degToRad(elDeg)

  controls.target.set(center.x, center.y * 0.92, center.z)
  camera.position.set(
    center.x + Math.sin(az) * Math.cos(el) * dist,
    center.y * 0.92 + Math.sin(el) * dist,
    center.z + Math.cos(az) * Math.cos(el) * dist
  )
  controls.update()
  fitSunShadow(b)
}

function updateHud(b: GdBuilding, loadMs?: number): void {
  const s = b.stats
  const o = b.options
  const spec = b.assets.typeSpec
  const loadStr = loadMs !== undefined ? ` · loaded in ${loadMs.toFixed(0)} ms` : ''
  hud.textContent =
    `threejs-city · GD Building · ${spec.name} (${spec.group})\n` +
    `seed ${o.seed} · ${o.sizeX}x${o.sizeY}x${o.sizeZ} · ${o.footprint} · ${o.roofStyle} roof\n` +
    `${s.solidCells} solid cells · ${s.moduleInstances} modules + ${s.clutterInstances} clutter (${s.instancedMeshCount} InstancedMeshes)\n` +
    `${s.roofTriangles.toLocaleString()} roof tris · ${s.totalTriangles.toLocaleString()} total tris${loadStr}`
}

async function selectType(slug: string, initialOverrides: GdBuildingInput = {}, reframe = true): Promise<void> {
  const token = ++loadToken
  activeType = slug
  const typeName = manifest.buildingTypes[slug]?.name ?? slug
  hud.textContent = `loading ${typeName}…`
  if (!demoLoader.visible) demoLoader.show(`Loading ${typeName}…`)
  loaderDismiss.reset()
  const assetsTask = demoLoader.task('assets', 70, `Loading ${typeName} assets…`)
  const buildTask = demoLoader.task('build', 10, `Waiting for ${typeName} meshes…`)
  try {
    const t0 = performance.now()
    const loaded = await loadGdBuildingAssets(manifest, slug, {
      baseUrl: glbBase,
      cache: assetCache,
      anisotropy: 16,
      onProgress: (done, total, detail) => {
        if (token === loadToken) {
          assetsTask.update(
            0.15 + 0.85 * (total > 0 ? done / total : 1),
            detail ?? `Loading ${typeName} (${done}/${total})…`
          )
        }
      }
    })
    if (token !== loadToken) return

    assetsTask.done('Building assets ready')
    buildTask.update(0.5, `Assembling ${typeName}…`)
    await yieldToMain()
    if (token !== loadToken) return

    activeAssets = loaded
    if (!building) {
      building = new GdBuilding(loaded, initialOverrides)
      scene.add(building.object)
    } else {
      building.setAssets(loaded, initialOverrides)
    }

    uGroundMode.value = loaded.typeSpec.group === 'city' || slug === 'supermarket' ? 0 : 1
    syncControlsFromBuilding(building)
    if (reframe) frameBuilding(building)
    else fitSunShadow(building)
    updateHud(building, performance.now() - t0)
    buildTask.done('Building ready')
    Object.assign(globalThis, { building, scene, camera, controls, manifest, selectType })
  } catch (err) {
    if (token === loadToken) demoLoader.fail(err)
    throw err
  }
}

// Parse optional URL overrides for first load
const initialOverrides: GdBuildingInput = {}
if (params.has('seed')) initialOverrides.seed = Number(params.get('seed'))
if (params.has('footprint')) initialOverrides.footprint = params.get('footprint') as GdFootprint
if (params.has('roof')) initialOverrides.roofStyle = params.get('roof') as GdRoofStyle
if (params.has('sizeX')) initialOverrides.sizeX = Number(params.get('sizeX'))
if (params.has('sizeY')) initialOverrides.sizeY = Number(params.get('sizeY'))
if (params.has('sizeZ')) initialOverrides.sizeZ = Number(params.get('sizeZ'))

await selectType(activeType, initialOverrides, true)

// Wire UI controls
elType.addEventListener('change', () => {
  void selectType(elType.value, {}, true)
})

elSeed.addEventListener('input', () => {
  if (!building || !activeAssets) return
  const seed = Number(elSeed.value)
  // Re-derive seeded footprint, roof style, and wing drop when seed changes (matching Blender make_building)
  const derived = resolveGdBuildingTypeOptions(activeAssets.typeSpec, { seed }, activeAssets)
  building.reset(derived)
  syncControlsFromBuilding(building)
  fitSunShadow(building)
  updateHud(building)
})

const bindChange = (el: HTMLInputElement | HTMLSelectElement, apply: () => GdBuildingInput): void => {
  el.addEventListener('input', () => {
    if (!building) return
    building.set(apply())
    syncControlsFromBuilding(building)
    fitSunShadow(building)
    updateHud(building)
  })
}

bindChange(elFootprint, () => ({ footprint: elFootprint.value as GdFootprint }))
bindChange(elRoof, () => ({ roofStyle: elRoof.value as GdRoofStyle }))
bindChange(elSizeX, () => ({ sizeX: Number(elSizeX.value) }))
bindChange(elSizeY, () => ({ sizeY: Number(elSizeY.value) }))
bindChange(elSizeZ, () => ({ sizeZ: Number(elSizeZ.value) }))
bindChange(elWingDrop, () => ({ wingDrop: Number(elWingDrop.value) }))
bindChange(elSetback, () => ({ setback: Number(elSetback.value) }))
bindChange(elNoise, () => ({ heightNoise: Number(elNoise.value) }))
bindChange(elPitch, () => ({ roofPitch: Number(elPitch.value) }))
bindChange(elRise, () => ({ roofMaxRise: Number(elRise.value) }))
bindChange(elClutter, () => ({ clutterDensity: Number(elClutter.value) }))

elReset.addEventListener('click', () => {
  if (!building) return
  building.reset({})
  syncControlsFromBuilding(building)
  frameBuilding(building)
  updateHud(building)
})

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight
  camera.updateProjectionMatrix()
  renderer.setSize(innerWidth, innerHeight)
})

renderer.setAnimationLoop(() => {
  controls.update()
  loaderDismiss.beforeRender()
  pipeline.render()
  loaderDismiss.afterRender()
})
