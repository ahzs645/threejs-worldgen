import * as THREE from 'three/webgpu'
import GUI from 'three/addons/libs/lil-gui.module.min.js'
import { createGlobePatchGeometry } from '../../shared/globe'
import { createDemoWorld, createPlazaGroundMaterial, getDemoLoader, yieldToPaint } from '../../shared/shared'
import {
  WFC_AMBIENT_GRASS,
  WFC_PAD_OFFSET,
  WFC_STAGE_Y,
  WFC_TERRAIN_CONFIG,
  WFC_TREES_CONFIG,
  trimWfcWorld
} from '../shared/site-scenery'
import {
  DEFAULT_SPOT_SIZE,
  VolumeBuildingModel,
  VolumeGrid,
  applyTextureFilteringToLibrary,
  createSyntheticConfigSet,
  type DetailRegionRule,
  type Vec3
} from 'threejs-wave-function-collapse'

/**
 * Dual-grid Volume -> Configuration -> Detail WFC interactive architectural editor.
 *
 * Automatically loads ticket 45's real Blender `configset.json` + GLBs when available (via `?configset=<url>`
 * or `/assets/cfg/configset.json`), and falls back to the built-in plain-grey architectural synthetic
 * configset (or when `?synthetic` / `?configset=synthetic` is passed).
 */

type EditorTool = 'add' | 'remove' | 'footprint'
type MassingPreset = 'courtyard' | 'stepped' | 'plaza' | 'twins'

const STAGE_Y = WFC_STAGE_Y
const VOLUME_DIMS: Vec3 = [16, 10, 16]
const CELL_SIZE: Vec3 = DEFAULT_SPOT_SIZE

const params = new URLSearchParams(location.search)
const loader = getDemoLoader()
const configSetTask = loader.task('configset', 40, 'Waiting for world setup…')
const solveTask = loader.task('volume-solve', 10, 'Preparing volumetric solver…')
const env = await createDemoWorld({
  omit: [],
  fov: 44,
  cameraPosition: [36, 28 + STAGE_Y, 38],
  target: [0, 7.5 + STAGE_Y, 0],
  exposure: 1.04,
  // No bloom: with water, bloom makes createDemoWorld pick logarithmic depth on WebGPU, which writes frag_depth and
  // kills early-Z for every material (common 79/83/102). Its 3.2 HDR threshold only ever lit the sun disc here.
  bloom: false,
  loading: { taskId: 'world', weight: 50, autoDone: false },
  terrainWarmupMs: 250,
  flatPad: { radius: 52, falloff: 120, elevation: STAGE_Y + WFC_PAD_OFFSET },
  clearRadius: 35,
  exclude: (x, z) => Math.max(Math.abs(x), Math.abs(z)) < 34,
  trees: WFC_TREES_CONFIG,
  grass: WFC_AMBIENT_GRASS,
  terrain: WFC_TERRAIN_CONFIG,
  sky: { elevation: 34, azimuth: 220, shadowRange: 42, shadowDistance: 120 }
})
const { renderer, scene, camera } = env
trimWfcWorld(env)
const controls = env.controls!

// Architectural stone paver plaza tapering below `WorldTerrain` cleanly outside the interactive volume bounds; grid hidden unless `?grid`.
const groundGeo = createGlobePatchGeometry(68, 48, () => STAGE_Y, { lift: 0, edgeDrop: 0.56, taperStart: 0.44 })
const groundMat = createPlazaGroundMaterial({ tileScale: 1.35, streetZ: [20.5, 26.5] })
const ground = new THREE.Mesh(groundGeo, groundMat)
ground.receiveShadow = true
scene.add(ground)

// Perimeter dressed-stone curbs anchoring the courtyard pad and flanking the foreground street band.
const streetTrim = new THREE.Group()
const curbMat = new THREE.MeshStandardNodeMaterial({ color: '#8d8a82', roughness: 0.85, metalness: 0.04 })
for (const [w, d, x, z] of [
  [58.4, 0.38, 0, -29],
  [0.38, 58.4, -29, 0],
  [0.38, 58.4, 29, 0],
  [58.4, 0.34, 0, 20.32],
  [58.4, 0.34, 0, 26.68]
] as const) {
  const curb = new THREE.Mesh(new THREE.BoxGeometry(w, 0.16, d), curbMat)
  curb.position.set(x, STAGE_Y + 0.08, z)
  curb.castShadow = curb.receiveShadow = true
  streetTrim.add(curb)
}
scene.add(streetTrim)

const [sx, sy, sz] = CELL_SIZE
const spotDims: Vec3 = [VOLUME_DIMS[0] - 1, VOLUME_DIMS[1] - 1, VOLUME_DIMS[2] - 1]
const spotOffsetX = -((spotDims[0] - 1) * sx) / 2
const spotOffsetZ = -((spotDims[2] - 1) * sz) / 2
const pointOriginX = spotOffsetX - sx * 0.5
const pointOriginZ = spotOffsetZ - sz * 0.5

const gridHelper = new THREE.GridHelper(spotDims[0] * sx, spotDims[0], '#5a5f63', '#73787c')
gridHelper.position.y = STAGE_Y + 0.015
gridHelper.visible = params.has('grid')
scene.add(gridHelper)

function populatePreset(grid: VolumeGrid, preset: MassingPreset): void {
  grid.clear()
  if (preset === 'courtyard') {
    // Perimeter architectural courtyard block with stepped north wing and corner setback.
    grid.fillBox([3, 0, 3], [12, 4, 12])
    grid.carve([6, 0, 6], [9, 4, 9])
    grid.fillBox([3, 5, 3], [12, 6, 5])
    grid.fillBox([3, 5, 6], [5, 5, 10])
    // Carve an entrance plaza notch on the south-west corner.
    grid.carve([3, 0, 11], [4, 6, 12])
  } else if (preset === 'stepped') {
    // Stepped modernist podium + midrise + slender upper setback tower.
    grid.fillBox([3, 0, 3], [12, 2, 12])
    grid.fillBox([4, 3, 4], [11, 5, 10])
    grid.fillBox([5, 6, 5], [9, 8, 8])
  } else if (preset === 'plaza') {
    // L-shaped civic building framing a corner courtyard.
    grid.fillBox([3, 0, 3], [12, 5, 6])
    grid.fillBox([3, 0, 7], [6, 4, 12])
    grid.fillBox([3, 6, 3], [8, 7, 5])
  } else {
    // Twin midrise slabs linked by a 2-storey skybridge.
    grid.fillBox([2, 0, 3], [6, 6, 12])
    grid.fillBox([9, 0, 3], [13, 5, 12])
    grid.fillBox([7, 2, 6], [8, 3, 9])
  }
}

const grid = new VolumeGrid(VOLUME_DIMS)
populatePreset(grid, 'courtyard')

const fallbackConfigSet = createSyntheticConfigSet(CELL_SIZE)
const configSetParam = params.get('configset')
const forceSynthetic = params.has('synthetic') || configSetParam === 'synthetic'
const configSetUrls: readonly string[] | null = forceSynthetic
  ? null
  : configSetParam
    ? [configSetParam]
    : ['/assets/cfg/configset.json']

const presetParam = params.get('preset') as MassingPreset | null
const initialPreset: MassingPreset =
  presetParam && ['courtyard', 'stepped', 'plaza', 'twins'].includes(presetParam) ? presetParam : 'courtyard'
if (initialPreset !== 'courtyard') {
  populatePreset(grid, initialPreset)
}
const seedParam = Number(params.get('seed'))

const editorState = {
  tool: 'add' as EditorTool,
  preset: initialPreset,
  seed: Number.isInteger(seedParam) && seedParam > 0 ? seedParam : 7,
  materialVariant: params.get('variant') || 'auto',
  footprintHeight: 4,
  enableMultiBlocks: true,
  facadeCoherence: params.get('coherence') !== '0',
  streetStorefronts: true,
  showColliders: false,
  showPoints: false
}

const buildRegionRules = (): DetailRegionRule[] =>
  editorState.streetStorefronts
    ? [
        {
          min: [0, 0, 0],
          max: [spotDims[0] - 1, 0, spotDims[2] - 1],
          facing: ['pz'],
          requireTags: ['storefront'],
          filterMode: 'matching-only'
        }
      ]
    : []

let volumeResult: Awaited<ReturnType<typeof VolumeBuildingModel.createWithFallback>>
try {
  volumeResult = await VolumeBuildingModel.createWithFallback(
    grid,
    configSetUrls,
    fallbackConfigSet,
    {
      seed: editorState.seed,
      materialVariant: editorState.materialVariant,
      enableMultiBlocks: editorState.enableMultiBlocks,
      facadeCoherence: editorState.facadeCoherence,
      regionRules: buildRegionRules()
    },
    {
      onProgress: (loaded, total, detail) => {
        if (total > 0 && loaded >= total) {
          configSetTask.done('ConfigSet loaded')
          solveTask.update(0.35, 'Solving volumetric building…')
        } else {
          configSetTask.update(total > 0 ? loaded / total : 1, detail ?? `Loading configset (${loaded}/${total})…`)
        }
      }
    }
  )
} catch (err) {
  loader.fail(err)
  throw err
}
configSetTask.done()
solveTask.done('Building ready')
const { model, usedFallback } = volumeResult
model.object.position.y = STAGE_Y
applyTextureFilteringToLibrary(model.library, renderer)
scene.add(model.object)

// Optional wireframe overlay for greedy box colliders.
const colliderGroup = new THREE.Group()
colliderGroup.position.y = STAGE_Y
colliderGroup.visible = editorState.showColliders
scene.add(colliderGroup)
const colliderMat = new THREE.LineBasicMaterial({ color: '#d8e3eb', transparent: true, opacity: 0.72 })

function rebuildColliderOverlay(): void {
  while (colliderGroup.children.length > 0) {
    const child = colliderGroup.children[colliderGroup.children.length - 1]
    colliderGroup.remove(child)
    if (child instanceof THREE.LineSegments) child.geometry.dispose()
  }
  const boxes = model.getColliders()
  for (const box of boxes) {
    const bg = new THREE.BoxGeometry(box.halfExtents[0] * 2, box.halfExtents[1] * 2, box.halfExtents[2] * 2)
    const edges = new THREE.EdgesGeometry(bg)
    bg.dispose()
    const line = new THREE.LineSegments(edges, colliderMat)
    line.position.set(box.center[0], box.center[1], box.center[2])
    colliderGroup.add(line)
  }
}

// Optional instanced lattice points overlay (Phantom Brigade corner-occupancy visualization).
const pointSphereGeo = new THREE.SphereGeometry(0.24, 10, 8)
const pointSphereMat = new THREE.MeshStandardNodeMaterial({ color: '#4d7ea8', roughness: 0.45, metalness: 0.1 })
let pointsMesh: THREE.InstancedMesh | null = null

function rebuildPointsOverlay(): void {
  if (pointsMesh) {
    scene.remove(pointsMesh)
    pointsMesh.dispose()
    pointsMesh = null
  }
  if (!editorState.showPoints) return
  const count = grid.countOccupied()
  if (count === 0) return
  pointsMesh = new THREE.InstancedMesh(pointSphereGeo, pointSphereMat, count)
  const mat = new THREE.Matrix4()
  let idx = 0
  const [nx, ny, nz] = grid.dims
  for (let y = 0; y < ny; y++) {
    for (let z = 0; z < nz; z++) {
      for (let x = 0; x < nx; x++) {
        if (!grid.isOccupied(x, y, z)) continue
        mat.makeTranslation(pointOriginX + x * sx, STAGE_Y + y * sy + sy * 0.5, pointOriginZ + z * sz)
        pointsMesh.setMatrixAt(idx++, mat)
      }
    }
  }
  pointsMesh.instanceMatrix.needsUpdate = true
  scene.add(pointsMesh)
}

// Hover wireframe cursor showing the targeted volume point.
const cursorGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(sx * 0.96, sy * 0.96, sz * 0.96))
const cursorMat = new THREE.LineBasicMaterial({ color: '#f0f4f8', transparent: true, opacity: 0.85 })
const cursorBox = new THREE.LineSegments(cursorGeo, cursorMat)
cursorBox.visible = false
scene.add(cursorBox)

let lastUpdateLabel = 'full'
let lastRecomputedSpots = 0

const hud = document.getElementById('hud')
function refreshHud(): void {
  if (!hud) return
  const sol = model.solution
  const stats = sol?.stats
  const colliders = model.getColliders()
  const sourceLabel = usedFallback
    ? 'synthetic architectural configset (55 canonical)'
    : `${model.session.compiled.manifest.name ?? 'real configset'} (real GLBs)`
  hud.textContent = [
    `threejs-wave-function-collapse · volume editor · ${sourceLabel}`,
    `volume ${VOLUME_DIMS.join('×')} pts → ${spotDims.join('×')} spots · occupied ${grid.countOccupied()} · seed ${editorState.seed} · palette ${model.activeMaterialVariant} · coherence ${editorState.facadeCoherence ? 'on' : 'off'}`,
    `${lastUpdateLabel} solve ${(stats?.elapsedMs ?? 0).toFixed(2)} ms · wfc spots ${stats?.wfcSpots ?? 0} · pre-collapsed ${stats?.preCollapsedSpots ?? 0}${lastRecomputedSpots > 0 ? ` · cfg updated ${lastRecomputedSpots}` : ''}`,
    `chunks ${model.view.chunkCount} · multi-blocks ${stats?.multiBlocksPlaced ?? 0} · colliders ${colliders.length} boxes · draw calls ${model.view.drawCallCount} · instances ${model.view.instanceCount}`
  ].join('\n')
}
refreshHud()

function fullRebuild(): void {
  lastUpdateLabel = 'full'
  lastRecomputedSpots = 0
  model.setOptions({
    seed: editorState.seed,
    materialVariant: editorState.materialVariant,
    enableMultiBlocks: editorState.enableMultiBlocks,
    facadeCoherence: editorState.facadeCoherence,
    regionRules: buildRegionRules()
  })
  if (editorState.showColliders) rebuildColliderOverlay()
  if (editorState.showPoints) rebuildPointsOverlay()
  refreshHud()
}

// Raycast picking: map world hit point + normal to volume-point grid coordinates.
const raycaster = new THREE.Raycaster()
const pointerNdc = new THREE.Vector2()

function worldToPointCoords(wx: number, wy: number, wz: number): [number, number, number] {
  const px = Math.round((wx - pointOriginX) / sx)
  const py = Math.round((wy - STAGE_Y) / sy)
  const pz = Math.round((wz - pointOriginZ) / sz)
  return [px, py, pz]
}

function pickVolumePoint(clientX: number, clientY: number, mode: EditorTool): [number, number, number] | null {
  pointerNdc.x = (clientX / innerWidth) * 2 - 1
  pointerNdc.y = -(clientY / innerHeight) * 2 + 1
  raycaster.setFromCamera(pointerNdc, camera)

  if (mode === 'footprint') {
    const groundHits = raycaster.intersectObject(ground, false)
    if (groundHits.length === 0) return null
    const p = groundHits[0].point
    const [px, , pz] = worldToPointCoords(p.x, 0, p.z)
    if (px < 1 || px >= VOLUME_DIMS[0] - 1 || pz < 1 || pz >= VOLUME_DIMS[2] - 1) return null
    return [px, 0, pz]
  }

  const buildingHits = raycaster.intersectObjects(model.view.meshes, false)
  if (buildingHits.length > 0) {
    const hit = buildingHits[0]
    const n = hit.face
      ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize()
      : new THREE.Vector3(0, 1, 0)
    const offset = mode === 'remove' ? -0.35 : 0.45
    const target = hit.point.clone().addScaledVector(n, offset * Math.min(sx, sy, sz))
    const [px, py, pz] = worldToPointCoords(target.x, Math.max(STAGE_Y, target.y), target.z)
    if (grid.inBounds(px, py, pz)) return [px, py, pz]
  }

  if (mode === 'add') {
    const groundHits = raycaster.intersectObject(ground, false)
    if (groundHits.length > 0) {
      const p = groundHits[0].point
      const [px, , pz] = worldToPointCoords(p.x, 0, p.z)
      if (grid.inBounds(px, 0, pz)) return [px, 0, pz]
    }
  }
  return null
}

let pointerDownPos = { x: 0, y: 0 }

renderer.domElement.addEventListener('pointerdown', (e) => {
  pointerDownPos = { x: e.clientX, y: e.clientY }
})

renderer.domElement.addEventListener('pointermove', (e) => {
  const effectiveTool: EditorTool = e.shiftKey ? 'remove' : editorState.tool
  const picked = pickVolumePoint(e.clientX, e.clientY, effectiveTool)
  if (!picked) {
    cursorBox.visible = false
    return
  }
  const [px, py, pz] = picked
  cursorBox.position.set(pointOriginX + px * sx, STAGE_Y + py * sy + sy * 0.5, pointOriginZ + pz * sz)
  cursorMat.color.set(effectiveTool === 'remove' ? '#d46a6a' : '#eef4f8')
  cursorBox.visible = true
})

renderer.domElement.addEventListener('pointerup', (e) => {
  const dragDist = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y)
  if (dragDist > 5 || e.button !== 0) return

  const effectiveTool: EditorTool = e.shiftKey ? 'remove' : editorState.tool
  const picked = pickVolumePoint(e.clientX, e.clientY, effectiveTool)
  if (!picked) return
  const [px, py, pz] = picked

  if (effectiveTool === 'footprint') {
    const h = Math.max(1, Math.min(VOLUME_DIMS[1] - 2, Math.round(editorState.footprintHeight)))
    const alreadyFilled = grid.isOccupied(px, 0, pz)
    if (alreadyFilled) {
      grid.carve([px, 0, pz], [px, VOLUME_DIMS[1] - 1, pz])
    } else {
      grid.fillBox([px, 0, pz], [px, h - 1, pz], 1)
    }
    const res = model.applyIncremental()
    lastUpdateLabel = 'incremental'
    lastRecomputedSpots = res.recomputedConfigSpots
  } else {
    const nextVal = effectiveTool === 'add' ? 1 : 0
    const res = model.setPoint(px, py, pz, nextVal)
    if (!res.changed) return
    lastUpdateLabel = 'incremental'
    lastRecomputedSpots = res.recomputedConfigSpots
  }

  if (editorState.showColliders) rebuildColliderOverlay()
  if (editorState.showPoints) rebuildPointsOverlay()
  refreshHud()
})

// Toolbar wiring.
const toolButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('#toolbar button[data-tool]'))
const setActiveTool = (tool: EditorTool) => {
  editorState.tool = tool
  for (const btn of toolButtons) {
    btn.classList.toggle('active', btn.dataset.tool === tool)
  }
}
toolButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    const t = btn.dataset.tool as EditorTool | undefined
    if (t) setActiveTool(t)
  })
})

const presetSelect = document.getElementById('preset-select') as HTMLSelectElement
presetSelect.value = editorState.preset
presetSelect.addEventListener('change', () => {
  editorState.preset = presetSelect.value as MassingPreset
  populatePreset(grid, editorState.preset)
  fullRebuild()
})

const syncGui = () => {
  for (const c of gui.controllersRecursive()) {
    c.updateDisplay()
  }
}

document.getElementById('btn-reseed')?.addEventListener('click', () => {
  editorState.seed++
  syncGui()
  fullRebuild()
})

const btnColliders = document.getElementById('btn-colliders') as HTMLButtonElement
btnColliders.addEventListener('click', () => {
  editorState.showColliders = !editorState.showColliders
  colliderGroup.visible = editorState.showColliders
  btnColliders.classList.toggle('active', editorState.showColliders)
  if (editorState.showColliders) rebuildColliderOverlay()
  syncGui()
})

const btnPoints = document.getElementById('btn-points') as HTMLButtonElement
btnPoints.addEventListener('click', () => {
  editorState.showPoints = !editorState.showPoints
  btnPoints.classList.toggle('active', editorState.showPoints)
  rebuildPointsOverlay()
  syncGui()
})

// Compact lil-gui control panel.
const gui = new GUI({ title: 'Volume Editor' })
gui.add(editorState, 'seed', 1, 999, 1).onFinishChange(() => fullRebuild())
gui
  .add(editorState, 'materialVariant', ['auto', 'default', 'brownstone', 'limestone', 'industrial'])
  .name('Palette')
  .onChange(() => {
    model.setMaterialVariant(editorState.materialVariant)
    refreshHud()
  })
gui.add(editorState, 'footprintHeight', 1, VOLUME_DIMS[1] - 2, 1).name('Paint floors')
gui
  .add(editorState, 'enableMultiBlocks')
  .name('Multi-blocks')
  .onChange(() => fullRebuild())
gui
  .add(editorState, 'facadeCoherence')
  .name('Facade coherence')
  .onChange(() => fullRebuild())
gui
  .add(editorState, 'streetStorefronts')
  .name('Street storefronts')
  .onChange(() => fullRebuild())
gui
  .add(editorState, 'showColliders')
  .name('Show colliders')
  .onChange((v: boolean) => {
    colliderGroup.visible = v
    btnColliders.classList.toggle('active', v)
    if (v) rebuildColliderOverlay()
  })
gui
  .add(editorState, 'showPoints')
  .name('Show volume pts')
  .onChange((v: boolean) => {
    btnPoints.classList.toggle('active', v)
    rebuildPointsOverlay()
  })
gui.close()

addEventListener('beforeunload', () => {
  renderer.setAnimationLoop(null)
  model.dispose()
  colliderMat.dispose()
  pointSphereGeo.dispose()
  pointSphereMat.dispose()
  cursorGeo.dispose()
  cursorMat.dispose()
  groundGeo.dispose()
  groundMat.dispose()
  env.dispose()
  gui.destroy()
})

let lastTime = performance.now()
let dismissFrame = 0
if (loader.visible && !loader.failed) {
  loader.set(0.98, 'Compiling WebGPU shaders…')
  await yieldToPaint()
}
renderer.setAnimationLoop(() => {
  if (loader.visible && !loader.failed) {
    if (dismissFrame === 0) loader.set(0.98, 'Compiling WebGPU shaders…')
    dismissFrame++
    if (dismissFrame >= 2 && !loader.hasPendingTasks()) loader.done()
  }
  const now = performance.now()
  const dt = Math.min(0.1, (now - lastTime) / 1000)
  lastTime = now
  model.update()
  env.update(dt)
  env.render()
})
