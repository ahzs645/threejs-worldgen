import * as THREE from 'three/webgpu'
import {
  WFCModel,
  createSyntheticBuildingTileset,
  type Vec3,
  type WFCModelOptions
} from 'threejs-wave-function-collapse'
import { createGlobePatchGeometry } from '../../shared/globe'
import { createDemoWorld, createPlazaGroundMaterial, getDemoLoader, yieldToPaint } from '../../shared/shared'
import { classOf, createPanel, specOptions } from '../../shared/panel'
import { FOOTPRINT_PRESETS, buildFootprintPreset, panels, type FootprintPreset } from '../shared/wfc.panel'
import {
  WFC_AMBIENT_GRASS,
  WFC_PAD_OFFSET,
  WFC_STAGE_Y,
  WFC_TERRAIN_CONFIG,
  WFC_TREES_CONFIG,
  buildCourtyardPerimeterProps,
  trimWfcWorld
} from '../shared/site-scenery'

// threejs-wave-function-collapse sandbox: synthesizes a multi-storey building from ticket 41's real
// Blender tileset when available (via `?tileset=<url>` or `/assets/wfc/tileset.json`),
// falling back automatically to the built-in synthetic contract-compliant tileset (`?synthetic` forces synthetic).
const params = new URLSearchParams(location.search)
const STAGE_Y = WFC_STAGE_Y
const loader = getDemoLoader()
const tilesetTask = loader.task('tileset', 40, 'Waiting for world setup…')
const solveTask = loader.task('wfc-solve', 10, 'Preparing WFC solver…')
const env = await createDemoWorld({
  omit: [],
  fov: 48,
  cameraPosition: [28, 22 + STAGE_Y, 30],
  target: [0, 6 + STAGE_Y, 0],
  exposure: 1,
  // No bloom: with water, bloom makes createDemoWorld pick logarithmic depth on WebGPU, which writes frag_depth and
  // kills early-Z for every material (common 79/83/102). Its 3.2 HDR threshold only ever lit the sun disc here.
  bloom: false,
  loading: { taskId: 'world', weight: 50, autoDone: false },
  terrainWarmupMs: 1200,
  flatPad: { radius: 56, falloff: 120, elevation: STAGE_Y + WFC_PAD_OFFSET },
  clearRadius: 23,
  exclude: (x, z) => Math.max(Math.abs(x), Math.abs(z)) < 22,
  trees: WFC_TREES_CONFIG,
  grass: WFC_AMBIENT_GRASS,
  terrain: WFC_TERRAIN_CONFIG,
  sky: { elevation: 34, azimuth: 220, shadowRange: 45, shadowDistance: 120 }
})
const { renderer, scene } = env
trimWfcWorld(env)

// Stone-paver architectural courtyard transitioning cleanly into surrounding terrain; grid stays hidden unless `?grid`.
const groundMat = createPlazaGroundMaterial({ tileScale: 1.25 })
const ground = new THREE.Mesh(
  createGlobePatchGeometry(46, 48, () => STAGE_Y, { lift: 0, edgeDrop: 0.52, taperStart: 0.41 }),
  groundMat
)
ground.receiveShadow = true
scene.add(ground)

// Raised granite perimeter curbs & corner planter bollards anchoring the courtyard edge.
const plazaProps = buildCourtyardPerimeterProps(STAGE_Y, 18, 16.2)
scene.add(plazaProps)

const gridHelper = new THREE.GridHelper(45, 15, '#444b48', '#606662')
gridHelper.position.y = STAGE_Y + 0.015
gridHelper.visible = params.has('grid')
scene.add(gridHelper)

// Load ticket 41's real Blender tileset when present, with automatic synthetic fallback.
const fallbackManifest = createSyntheticBuildingTileset()
const tilesetParam = params.get('tileset')
const forceSynthetic = params.has('synthetic') || tilesetParam === 'synthetic'
const tilesetUrls: readonly string[] | null = forceSynthetic
  ? null
  : tilesetParam
    ? [tilesetParam]
    : ['/assets/wfc/tileset.json']

const fpParam = params.get('footprint') as FootprintPreset | null
let activePreset: FootprintPreset = fpParam && FOOTPRINT_PRESETS.includes(fpParam) ? fpParam : 'l-shape'
const seedParam = Number(params.get('seed'))
const initialSeed = Number.isInteger(seedParam) && seedParam > 0 ? seedParam : 7
const initialCoherence = params.get('coherence') !== '0'
const initialVariant = params.get('variant') || 'auto'
const initialSize: Vec3 = [10, 5, 10]

/**
 * Build the sandbox footprint mask, ensuring `u-shape` wings are at least 3 cells wide when the grid
 * allows (`nx >= 9`) so every wing-end facade has a straight-wall bay for windows and entrances rather
 * than two adjacent blank outer corners.
 */
const buildSandboxFootprint = (preset: FootprintPreset, size: Vec3) => {
  if (preset !== 'u-shape' || size[0] < 9) return buildFootprintPreset(preset, size)
  const [nx, ny, nz] = size
  const padX = nx >= 5 ? 1 : 0
  const padZ = nz >= 5 ? 1 : 0
  const cells: (boolean | number)[] = new Array(nx * nz).fill(false)
  for (let z = 0; z < nz; z++) {
    for (let x = 0; x < nx; x++) {
      if (x < padX || x >= nx - padX || z < padZ || z >= nz - padZ) continue
      const relX = (x - padX) / Math.max(1, nx - 2 * padX - 1)
      const relZ = (z - padZ) / Math.max(1, nz - 2 * padZ - 1)
      const inNotch = relX > 0.34 && relX < 0.66 && relZ > 0.45
      if (!inNotch) cells[x + z * nx] = ny
    }
  }
  return { width: nx, depth: nz, cells }
}

let modelResult: Awaited<ReturnType<typeof WFCModel.createWithFallback>>
try {
  modelResult = await WFCModel.createWithFallback(
    tilesetUrls,
    fallbackManifest,
    {
      seed: initialSeed,
      size: initialSize,
      facadeCoherence: initialCoherence,
      materialVariant: initialVariant,
      footprint: buildSandboxFootprint(activePreset, initialSize)
    },
    {
      renderer,
      onProgress: (loaded, total, detail) => {
        if (total > 0 && loaded >= total) {
          tilesetTask.done('Tileset loaded')
          solveTask.update(0.35, 'Solving WFC building…')
        } else {
          tilesetTask.update(total > 0 ? loaded / total : 1, detail ?? `Loading tileset (${loaded}/${total})…`)
        }
      }
    }
  )
} catch (err) {
  loader.fail(err)
  throw err
}
tilesetTask.done()
solveTask.done('Building ready')
const { model, usedFallback } = modelResult
model.object.position.y = STAGE_Y
scene.add(model.object)

const manifest = model.solver.compiled.manifest
const hud = document.getElementById('hud')!
const refreshHud = () => {
  const s = model.stats()
  const [nx, ny, nz] = model.options.size
  const sourceLabel = usedFallback
    ? `synthetic tileset (${manifest.tiles.length} base tiles → ${model.solver.compiled.protoCount} rotated)`
    : `${manifest.name} (real GLBs · ${manifest.tiles.length} base tiles → ${model.solver.compiled.protoCount} rotated)`
  hud.textContent = [
    `threejs-wave-function-collapse · ${sourceLabel}`,
    `grid ${nx}×${ny}×${nz} · footprint ${activePreset} · seed ${model.options.seed} · palette ${s.materialVariant} · status ${s.status}`,
    `solve ${s.solveMs.toFixed(2)} ms · steps ${s.steps} · backtracks ${s.backtracks} · restarts ${s.restarts}`,
    `placements ${s.placements} · draw calls ${s.drawCalls} · instances ${s.instances}`
  ].join('\n')
}
refreshHud()

const applyPreset = (preset: FootprintPreset) => {
  activePreset = preset
  model.set({ footprint: buildSandboxFootprint(preset, model.options.size) })
  refreshHud()
}

const spec = panels['threejs-wave-function-collapse'].WFCModel
const wfcClass = classOf(
  'WFCModel',
  {
    set: (partial: Partial<WFCModelOptions>) => {
      const nextSize = (partial.size ?? model.options.size) as Vec3
      const clampSize: Vec3 = [
        Math.max(3, Math.min(20, Math.round(nextSize[0]))),
        Math.max(2, Math.min(12, Math.round(nextSize[1]))),
        Math.max(3, Math.min(20, Math.round(nextSize[2])))
      ]
      model.set({
        ...partial,
        size: clampSize,
        footprint: buildSandboxFootprint(activePreset, clampSize)
      })
      refreshHud()
    }
  },
  model.options,
  specOptions(spec)
)

const gui = createPanel([{ name: 'threejs-wave-function-collapse', classes: [wfcClass] }], {
  title: 'threejs-wave-function-collapse'
})
const sandboxFolder = gui.addFolder('Sandbox')
const sandboxState = {
  footprint: activePreset as string,
  reseed: () => {
    const nextSeed = model.options.seed + 1
    wfcClass.target.seed = nextSeed
    model.set({ seed: nextSeed })
    refreshHud()
  }
}
sandboxFolder.add(sandboxState, 'footprint', [...FOOTPRINT_PRESETS] as string[]).onChange((v: string) => {
  applyPreset(v as FootprintPreset)
})
sandboxFolder.add(sandboxState, 'reseed').name('Next seed')

document.querySelectorAll<HTMLAnchorElement>('#help a[data-fp]').forEach((a) => {
  a.addEventListener('click', () => {
    const fp = a.dataset.fp as FootprintPreset | undefined
    if (fp) applyPreset(fp)
  })
})
document.querySelector('#help a[data-action="reseed"]')?.addEventListener('click', () => {
  const nextSeed = model.options.seed + 1
  wfcClass.target.seed = nextSeed
  model.set({ seed: nextSeed })
  refreshHud()
})

addEventListener('beforeunload', () => {
  model.dispose()
  ground.geometry.dispose()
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
