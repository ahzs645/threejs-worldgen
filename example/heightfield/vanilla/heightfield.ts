import * as THREE from 'three/webgpu'
import { createHeightSampler, raycastHeight, slopeAt, type HeightFn } from 'threejs-heightfield'
import { createPanel, specOptions } from '../../shared/panel'
import { createDemoWorld } from '../../shared/shared'
import { panels } from '../shared/heightfield.panel'
import {
  CAMERA_POSITION,
  CAMERA_TARGET,
  PATCH_SIZE,
  SIZE,
  countSurveyHits,
  createHeightfieldFlora,
  createHorizonSkirt,
  createReticle,
  createRockOutcrop,
  createStoneArchBridge,
  createSurveyMeshGeometry,
  createSurveyOverlayMaterial,
  createSurveyState,
  createTerrainMaterial,
  hills,
  slopeColor,
  surface
} from '../shared/heightfield-scene'

// threejs-heightfield sandbox: the two sources it supports, a height function (used as-is) and meshes baked into a
// heightfield (a 140 m highland terrain patch, a weathered stone masonry arch bridge and a stratified rock outcrop),
// visualised with terrain-projected elevation contours, a translucent slope heatmap, a surface-aligned raycastHeight
// reticle, and optional instanced slope markers. Every parameter default of the package is in the shared panel
// (heightfield.panel.ts), with share-by-URL.
const hudEl = document.getElementById('hud')
if (!hudEl) throw new Error('threejs-heightfield sandbox: missing #hud element')
const hud: HTMLElement = hudEl

const env = await createDemoWorld({
  omit: ['grass'],
  cameraPosition: CAMERA_POSITION,
  target: CAMERA_TARGET,
  near: 0.5,
  exposure: 0.72,
  flatPad: { radius: 185, falloff: 140, elevation: -7.0 },
  clearRadius: 145,
  terrain: { castShadow: false, buildBudget: 48, jobsPerWorker: 8 },
  sky: {
    elevation: 26,
    azimuth: 252,
    shadowRange: 135,
    shadowDistance: 260,
    shadowMapSize: 2048,
    clouds: { coverage: 0.42 },
    lighting: { sunIntensity: 3.8, environmentIntensity: 0.56, fogDensity: 0.00032 },
    skyFog: true
  }
})
const { renderer, scene, camera } = env
const controls = env.controls!
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5))
renderer.setSize(innerWidth, innerHeight)
const survey = createSurveyState()
const terrainMat = createTerrainMaterial(survey)
const skirt = createHorizonSkirt()

// Function source: drawn as a 200 m terrain mesh, sampled straight from `hills`.
const fnGeo = surface(SIZE, 160)
const fnSource = new THREE.Mesh(fnGeo, terrainMat)
fnSource.castShadow = false
fnSource.receiveShadow = true

// Mesh source: a 140 m patch (NaN outside it), a stratified rock outcrop and a stone masonry arch bridge.
const patchGeo = surface(PATCH_SIZE, 112)
const patchMesh = new THREE.Mesh(patchGeo, terrainMat)
patchMesh.castShadow = false
patchMesh.receiveShadow = true
const outcrop = createRockOutcrop(survey)
const bridge = createStoneArchBridge(survey)

const meshSource = new THREE.Group()
meshSource.add(patchMesh, outcrop.mesh, bridge.group)

const surveyGhostMat = createSurveyOverlayMaterial(survey)
const surveyGhost = new THREE.Mesh(new THREE.BufferGeometry(), surveyGhostMat)
surveyGhost.visible = false

const reticle = createReticle()
const flora = await createHeightfieldFlora({ camera, renderer, sun: env.sun })
scene.add(skirt.outerSkirt, skirt.meshApron, fnSource, meshSource, surveyGhost, flora.group, reticle.object)

const spec = panels['threejs-heightfield']
const sampler = structuredClone(spec.createHeightSampler.target ?? { maxResolution: 1024 })
const slopeOptions = structuredClone(spec.slopeAt.target ?? { e: 0.25 })
const ray = structuredClone(spec.raycastHeight.target ?? { maxDistance: 2000, step: 0.5 })
const view = {
  source: 'mesh',
  contours: true,
  slopeHeatmap: true,
  markers: false,
  markerGrid: 96,
  showSource: true
}

// Optional instanced sphere markers: one per grid sample, hidden where the sampler gives NaN.
const markerGeometry = new THREE.SphereGeometry(0.45, 8, 6)
const markerMaterial = new THREE.MeshStandardNodeMaterial({ roughness: 0.5 })
let markers: THREE.InstancedMesh | null = null
let sample: HeightFn = hills
let bakeMs = 0
let hits = 0

function syncOverlayUniforms() {
  survey.showContours.value = view.contours ? 1 : 0
  survey.showHeatmap.value = view.slopeHeatmap ? 1 : 0
}

function showSource() {
  const showFn = view.showSource && view.source === 'function'
  const showMesh = view.showSource && view.source === 'mesh'
  fnSource.visible = showFn
  meshSource.visible = showMesh
  skirt.outerSkirt.visible = view.showSource
  skirt.meshApron.visible = showMesh
  flora.group.visible = view.showSource
  surveyGhost.visible = !view.showSource && (view.contours || view.slopeHeatmap)
}

function rebuildSurveyGhost() {
  surveyGhost.geometry.dispose()
  surveyGhost.geometry = createSurveyMeshGeometry(sample, SIZE, 160)
}

// slopeAt is NaN where one of its probes falls off the baked patch (near its edge): no slope there, not a guess.
function slope(x: number, z: number): number | null {
  const s = slopeAt(sample, x, z, slopeOptions.e)
  return Number.isFinite(s) ? s : null
}

function updateSurveyAndMarkers() {
  survey.updateSurvey(sample, slopeOptions.e)
  syncOverlayUniforms()

  const n = view.markerGrid
  if (!view.markers) {
    if (markers) markers.visible = false
    hits = countSurveyHits(sample, n, SIZE)
    showHud()
    return
  }

  if (markers?.count !== n * n) {
    if (markers) {
      scene.remove(markers)
      markers.dispose()
    }
    markers = new THREE.InstancedMesh(markerGeometry, markerMaterial, n * n)
    scene.add(markers)
  }
  markers.visible = true
  const m = new THREE.Matrix4()
  const c = new THREE.Color()
  hits = 0
  for (let j = 0, k = 0; j < n; j++) {
    for (let i = 0; i < n; i++, k++) {
      const x = (i / (n - 1) - 0.5) * SIZE
      const z = (j / (n - 1) - 0.5) * SIZE
      const y = sample(x, z)
      if (y !== y) {
        markers.setMatrixAt(k, m.makeScale(0, 0, 0))
        continue
      }
      hits++
      markers.setMatrixAt(k, m.makeTranslation(x, y + 0.3, z))
      markers.setColorAt(k, slopeColor(slope(x, z), c))
    }
  }
  markers.instanceMatrix.needsUpdate = true
  if (markers.instanceColor) markers.instanceColor.needsUpdate = true
  markers.computeBoundingSphere()
  showHud()
}

// Re-bakes the sampler: only the source and createHeightSampler's options change it.
function build() {
  const t0 = performance.now()
  sample = createHeightSampler(view.source === 'mesh' ? meshSource : hills, sampler.maxResolution)
  bakeMs = performance.now() - t0
  showSource()
  rebuildSurveyGhost()
  updateSurveyAndMarkers()
  cast()
}

// raycastHeight under the pointer with surface-aligned reticle.
const raycaster = new THREE.Raycaster()
const pointer = new THREE.Vector2(0, 0)
let pointerMoved = false
let hit: THREE.Vector3 | null = null
let castUs = 0
function cast() {
  camera.updateMatrixWorld()
  raycaster.setFromCamera(pointer, camera)
  const t0 = performance.now()
  hit = raycastHeight(sample, raycaster.ray.origin, raycaster.ray.direction, ray.maxDistance, ray.step)
  castUs = (performance.now() - t0) * 1000
  const visibleHit = pointerMoved ? hit : null
  survey.updateHit(visibleHit)
  reticle.update(visibleHit, sample, slopeOptions.e)
  showHud()
}

const onPointerMove = (e: PointerEvent) => {
  pointerMoved = true
  pointer.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1)
  cast()
}
renderer.domElement.addEventListener('pointermove', onPointerMove)

function showHud() {
  const source =
    view.source === 'mesh'
      ? `mesh baked at maxResolution ${sampler.maxResolution} in ${bakeMs.toFixed(1)} ms`
      : 'height function (used as-is; maxResolution only applies to meshes)'
  const s = hit ? slope(hit.x, hit.z) : null
  const at = hit
    ? `hit (${hit.x.toFixed(1)}, ${hit.y.toFixed(2)}, ${hit.z.toFixed(1)}) · slope ${s?.toFixed(2) ?? '—'}`
    : 'no hit'
  hud.textContent = `threejs-heightfield — ${source}
${hits.toLocaleString()} / ${(view.markerGrid ** 2).toLocaleString()} samples on terrain (NaN elsewhere)
raycastHeight: ${at} · ${castUs.toFixed(0)} µs`
}

createPanel(
  [
    {
      name: 'threejs-heightfield',
      classes: [
        { name: 'createHeightSampler', target: sampler, onChange: build, ...specOptions(spec.createHeightSampler) },
        { name: 'slopeAt', target: slopeOptions, onChange: updateSurveyAndMarkers, ...specOptions(spec.slopeAt) },
        { name: 'raycastHeight', target: ray, onChange: cast, ...specOptions(spec.raycastHeight) }
      ]
    },
    {
      name: 'sandbox',
      classes: [
        {
          name: 'view',
          target: view,
          choices: { source: ['function', 'mesh'] },
          ranges: { markerGrid: [8, 256, 1] },
          onChange: ([key]) => {
            if (key === 'source') build()
            else if (key === 'markers' || key === 'markerGrid') updateSurveyAndMarkers()
            else if (key === 'contours' || key === 'slopeHeatmap') {
              syncOverlayUniforms()
              showSource()
            } else showSource()
          }
        }
      ]
    }
  ],
  { title: 'threejs-heightfield' }
)
build()

let lastTick = performance.now()
renderer.setAnimationLoop(() => {
  const now = performance.now()
  const dt = Math.min(0.1, (now - lastTick) / 1000)
  lastTick = now
  env.update(dt)
  flora.update(env.sun)
  env.render()
})

// Stream the valley terrain after the first frame (up to 3.5 s) rather than before it; the HUD says so meanwhile.
hud.textContent = 'streaming valley terrain…'
{
  const deadline = performance.now() + 3500
  while (env.terrain && env.terrain.stats.queued + env.terrain.stats.building > 0 && performance.now() < deadline) {
    env.terrain.update(14)
    await new Promise((r) => setTimeout(r, 16))
  }
}
env.terrain?.update(14)
flora.scatter.update(14)
flora.grass.update(14)
env.grass?.update(14)
env.scatter?.update(14)
showHud()

const dispose = () => {
  renderer.setAnimationLoop(null)
  renderer.domElement.removeEventListener('pointermove', onPointerMove)
  // Dispose renderer first so WebGPU attribute deletion doesn't touch an already-dropped device on page unload.
  try {
    renderer.dispose()
    if (markers) markers.dispose()
    markerGeometry.dispose()
    markerMaterial.dispose()
    surveyGhost.geometry.dispose()
    surveyGhostMat.dispose()
    fnGeo.dispose()
    patchGeo.dispose()
    terrainMat.dispose()
    outcrop.dispose()
    bridge.dispose()
    skirt.dispose()
    flora.dispose()
    reticle.dispose()
    survey.dispose()
    env.dispose()
  } catch {
    // Ignore errors when GPUDevice was already lost during page navigation.
  }
}
addEventListener('pagehide', dispose)

Object.assign(globalThis, { sample: () => sample, scene, camera, dispose }) // for poking at it from the console
