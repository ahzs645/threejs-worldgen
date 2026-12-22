// Scene pieces shared by the grid-free graph grammar demo's three.js page (`vanilla/grammar.ts`) and its React Three
// Fiber page (`react/grammar-r3f.tsx`): URL state, model options, the plaza site grounding, camera framing, the HUD
// text and the toolbar wiring.
import * as THREE from 'three/webgpu'
import { clamp, float, vec3 } from 'three/tsl'
import {
  applyContactAO,
  configureDirectionalShadow,
  createContactShadowDecal,
  specularAARoughnessNode,
  worldMicroReliefNode
} from 'threejs-sky'
import {
  ARCHITECTURAL_EXAMPLE_PRESETS,
  compileArchitecturalGrammar,
  type ArchitecturalExamplePreset,
  type CompiledGraphGrammar,
  type GraphGrammarModel
} from 'threejs-wave-function-collapse'
import { createGlobePatchGeometry } from '../../shared/globe'
import { createPlazaGroundMaterial } from '../../shared/shared'

export type CurvedMode = 'none' | 'exterior' | 'all'

/** Toolbar/URL state of the grammar demo. */
export interface GrammarState {
  preset: ArchitecturalExamplePreset
  seed: number
  steps: number
  curved: CurvedMode
  morph: number
  overlay: boolean
  decor: boolean
}

/** Parses `?preset`, `?seed`, `?steps`, `?curved`, `?morph`, `?overlay`, `?decor`, `?variant`, `?closeup`, `?tileset`, `?synthetic`. */
export function readGrammarUrlState(search = location.search) {
  const params = new URLSearchParams(search)
  const presetParam = params.get('preset') as ArchitecturalExamplePreset | null
  const seedParam = Number(params.get('seed'))
  const stepsParam = Number(params.get('steps'))
  const curvedParam = params.get('curved')
  const morphParam = Number(params.get('morph'))
  const tilesetParam = params.get('tileset')
  const forceSynthetic = params.has('synthetic') || tilesetParam === 'synthetic'
  const state: GrammarState = {
    preset: presetParam && ARCHITECTURAL_EXAMPLE_PRESETS.includes(presetParam) ? presetParam : 'chamfered-manor',
    seed: Number.isInteger(seedParam) && seedParam > 0 ? seedParam : 7,
    steps: Number.isInteger(stepsParam) && stepsParam >= 1 && stepsParam <= 16 ? stepsParam : 6,
    curved: curvedParam === 'exterior' || curvedParam === 'all' ? curvedParam : 'none',
    morph: Number.isFinite(morphParam) ? Math.max(-1, Math.min(1, morphParam)) : 0,
    overlay: params.get('overlay') === '1',
    decor: params.get('decor') !== '0'
  }
  const tilesetUrls: readonly string[] | null = forceSynthetic
    ? null
    : tilesetParam
      ? [tilesetParam]
      : ['/assets/wfc/tileset.json']
  return { state, variant: params.get('variant') || 'auto', closeup: params.get('closeup'), tilesetUrls }
}

export const grammarCurvedEdges = (mode: CurvedMode) => ({ mode, curvature: 0.16, segments: 6, directionBias: 1 })

export const grammarModelOptions = (s: GrammarState, variant: string) => ({
  seed: s.seed,
  targetSteps: s.steps,
  parallelMorph: s.morph,
  materialVariant: variant,
  showGraphOverlay: s.overlay,
  showDecorations: s.decor,
  curvedEdges: grammarCurvedEdges(s.curved)
})

// Cache compiled grammars per preset so switching presets is instant.
const grammarCache = new Map<ArchitecturalExamplePreset, CompiledGraphGrammar>()
export function getGrammar(preset: ArchitecturalExamplePreset): CompiledGraphGrammar {
  let g = grammarCache.get(preset)
  if (!g) {
    g = compileArchitecturalGrammar(preset)
    grammarCache.set(preset, g)
  }
  return g
}

export interface SiteClearBox {
  minX: number
  maxX: number
  minZ: number
  maxZ: number
}

/** Tree/grass exclusion box around the initial model's footprint (grown later by {@link GrammarSite.rebuild}). */
export function grammarSiteClearBox(model: GraphGrammarModel): SiteClearBox {
  const box = { minX: -24, maxX: 24, minZ: -24, maxZ: 24 }
  if (model.result) {
    const [minX, minY, maxX, maxY] = model.result.payload.embedded.bounds2D
    const cx0 = (minX + maxX) * 0.5
    const cz0 = -(minY + maxY) * 0.5
    const hw0 = Math.max(16, (maxX - minX) * 0.5 + 8)
    const hd0 = Math.max(16, (maxY - minY) * 0.5 + 8)
    box.minX = cx0 - hw0
    box.maxX = cx0 + hw0
    box.minZ = cz0 - hd0
    box.maxZ = cz0 + hd0
  }
  return box
}

/** `createDemoWorld` / `<DemoWorld>` settings shared by both pages. */
export const GRAMMAR_CAMERA = { fov: 42, near: 0.25, position: [34, 24, 36] as const, target: [0, 6, 0] as const }
export const GRAMMAR_EXPOSURE = 0.96
export const GRAMMAR_CLEAR_RADIUS = 24
export const GRAMMAR_TERRAIN_WARMUP_MS = 250
export const GRAMMAR_SKY = {
  elevation: 27,
  azimuth: 122,
  shadowRange: 38,
  shadowDistance: 120,
  clouds: { coverage: 0.34, density: 0.78 },
  lighting: {
    shadows: true,
    lightDistance: 120,
    sunIntensity: 3.35,
    environmentIntensity: 0.56,
    environmentFacesPerFrame: 6,
    autoExposure: false
  },
  fogDensity: 0.0022
}

function createSiteNodeMaterial(
  baseHex: string,
  roughness: number,
  metalness: number,
  options: {
    macroScale: number
    grainScale: number
    albedoContrast: number
    roughnessContrast: number
    aoHeight: number
    aoStrength: number
  }
): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({ color: baseHex, roughness, metalness })
  const base = vec3(mat.color.r, mat.color.g, mat.color.b)
  const relief = worldMicroReliefNode({
    macroScale: options.macroScale,
    grainScale: options.grainScale,
    albedoContrast: options.albedoContrast,
    roughnessContrast: options.roughnessContrast,
    fadeStart: 16,
    fadeEnd: 120
  })
  mat.colorNode = base.mul(relief.albedoMod) as unknown as THREE.Node<'color'>
  mat.roughnessNode = specularAARoughnessNode(clamp(float(roughness).add(relief.roughnessMod), 0.25, 0.98), 0.4)
  applyContactAO(mat, {
    space: 'world',
    baseY: 0,
    height: options.aoHeight,
    strength: options.aoStrength,
    creviceStrength: 0.22,
    floor: 0.42
  })
  return mat
}

export interface GrammarSite {
  /** Plaza apron, curbs, planters and compass ring; add to the scene. */
  readonly object: THREE.Group
  /** Rebuilds the grounding around `model`'s footprint, grows `clearBox`; returns the shadow range to apply. */
  rebuild(model: GraphGrammarModel, clearBox: SiteClearBox): number | null
  dispose(): void
}

/** Stone plaza apron, granite curbs, corner planters and a compass ring fitted to the building footprint. */
export function createGrammarSite(isClean: boolean): GrammarSite {
  const groundMat = createPlazaGroundMaterial({ tileScale: 1.3 })
  const curbMat = createSiteNodeMaterial('#8a857c', 0.84, 0.04, {
    macroScale: 0.5,
    grainScale: 9.0,
    albedoContrast: 0.12,
    roughnessContrast: 0.08,
    aoHeight: 0.4,
    aoStrength: 0.35
  })
  const soilMat = createSiteNodeMaterial('#36291e', 0.95, 0.0, {
    macroScale: 0.9,
    grainScale: 16.0,
    albedoContrast: 0.16,
    roughnessContrast: 0.06,
    aoHeight: 0.25,
    aoStrength: 0.3
  })
  const foliageMat = createSiteNodeMaterial('#3f5832', 0.86, 0.0, {
    macroScale: 1.1,
    grainScale: 14.0,
    albedoContrast: 0.18,
    roughnessContrast: 0.08,
    aoHeight: 0.65,
    aoStrength: 0.32
  })

  const object = new THREE.Group()
  object.name = 'GrammarSite'
  const siteGroup = new THREE.Group()
  siteGroup.name = 'PlazaGrounding'
  object.add(siteGroup)
  let siteGeometries: THREE.BufferGeometry[] = []
  let siteMaterials: THREE.Material[] = []

  // Subtle radial compass ring on the plaza to highlight continuous non-orthogonal building angles (hidden in `?clean`).
  const ringGeo = new THREE.RingGeometry(24.0, 24.16, 72)
  ringGeo.rotateX(-Math.PI / 2)
  const ringMat = new THREE.MeshStandardNodeMaterial({ color: '#6b7075', roughness: 0.92 })
  const ringMesh = new THREE.Mesh(ringGeo, ringMat)
  ringMesh.position.y = 0.015
  ringMesh.receiveShadow = true
  ringMesh.visible = !isClean
  object.add(ringMesh)

  const clear = () => {
    siteGroup.clear()
    for (const g of siteGeometries) g.dispose()
    for (const m of siteMaterials) m.dispose()
    siteGeometries = []
    siteMaterials = []
  }

  const rebuild = (model: GraphGrammarModel, siteClearBox: SiteClearBox): number | null => {
    clear()
    const res = model.result
    if (!res) return null
    const [minX, minY, maxX, maxY] = res.payload.embedded.bounds2D
    // `toWorld3D` maps 2D `(x, y)` -> `(x, h, -y)`, so 3D Z center negates the 2D Y center.
    const cx = (minX + maxX) * 0.5
    const cz = -(minY + maxY) * 0.5
    const spanX = Math.max(6, maxX - minX)
    const spanZ = Math.max(6, maxY - minY)
    const maxH = res.payload.building.volumes.reduce((m, v) => Math.max(m, v.height), 9)

    // Finite stone courtyard apron matching the preset footprint and tapering seamlessly below `WorldTerrain`.
    const margin = 2.6
    const halfW = spanX * 0.5 + margin
    const halfD = spanZ * 0.5 + margin
    siteClearBox.minX = Math.min(siteClearBox.minX, cx - halfW - 5.5)
    siteClearBox.maxX = Math.max(siteClearBox.maxX, cx + halfW + 5.5)
    siteClearBox.minZ = Math.min(siteClearBox.minZ, cz - halfD - 5.5)
    siteClearBox.maxZ = Math.max(siteClearBox.maxZ, cz + halfD + 5.5)

    const plazaSize = Math.max(halfW, halfD) * 2 + 10
    const plazaGeo = createGlobePatchGeometry(plazaSize, 40, () => 0, {
      lift: 0,
      edgeDrop: 0.52,
      taperStart: 0.41
    })
    const plazaMesh = new THREE.Mesh(plazaGeo, groundMat)
    plazaMesh.position.set(cx, 0, cz)
    plazaMesh.receiveShadow = true
    siteGroup.add(plazaMesh)
    siteGeometries.push(plazaGeo)

    // Soft contact shadow decal anchoring the building base into the stone plaza.
    const decal = createContactShadowDecal({
      width: spanX * 1.18 + 1.8,
      depth: spanZ * 1.18 + 1.8,
      opacity: 0.46,
      softness: 0.54,
      yOffset: 0.014,
      shadowColor: '#0d121a'
    })
    decal.position.set(cx, 0.014, cz)
    siteGroup.add(decal)
    siteGeometries.push(decal.geometry)
    if (!Array.isArray(decal.material)) siteMaterials.push(decal.material)

    // Dressed granite perimeter curb apron with an open civic front entrance gap on +Z.
    const curbH = 0.22
    const curbT = 0.42
    const entryGap = Math.min(spanX * 0.45, 4.4)
    const frontRun = Math.max(0.8, halfW - entryGap * 0.5)

    const addCurb = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const geo = new THREE.BoxGeometry(w, h, d)
      siteGeometries.push(geo)
      const mesh = new THREE.Mesh(geo, curbMat)
      mesh.position.set(x, y, z)
      mesh.castShadow = true
      mesh.receiveShadow = true
      siteGroup.add(mesh)
    }

    // North, West, and East perimeter curbs.
    addCurb(halfW * 2 + curbT, curbH, curbT, cx, curbH * 0.5, cz - halfD)
    addCurb(curbT, curbH, halfD * 2 - curbT, cx - halfW, curbH * 0.5, cz)
    addCurb(curbT, curbH, halfD * 2 - curbT, cx + halfW, curbH * 0.5, cz)
    // Front (+Z) split apron flanking the civic entry opening + low entry bollards.
    addCurb(frontRun, curbH, curbT, cx - (halfW - frontRun * 0.5 + curbT * 0.5), curbH * 0.5, cz + halfD)
    addCurb(frontRun, curbH, curbT, cx + (halfW - frontRun * 0.5 + curbT * 0.5), curbH * 0.5, cz + halfD)
    for (const side of [-1, 1]) {
      addCurb(0.36, 0.72, 0.36, cx + side * (entryGap * 0.5 + 0.35), 0.36, cz + halfD)
    }

    // Four carved corner stone planters with dark garden soil and sculpted multi-lobe boxwood shrubs.
    const planterGeo = new THREE.BoxGeometry(1.45, 0.48, 1.45)
    const soilGeo = new THREE.BoxGeometry(1.16, 0.08, 1.16)
    const bushGeo = new THREE.IcosahedronGeometry(0.46, 2)
    siteGeometries.push(planterGeo, soilGeo, bushGeo)

    const insetX = Math.max(2.2, halfW - 1.15)
    const insetZ = Math.max(2.2, halfD - 1.15)
    const lobes: readonly (readonly [number, number, number, number])[] = [
      [0, 0.76, 0, 1.0],
      [-0.24, 0.66, 0.16, 0.72],
      [0.24, 0.68, -0.14, 0.74]
    ]
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const px = cx + sx * insetX
        const pz = cz + sz * insetZ
        const box = new THREE.Mesh(planterGeo, curbMat)
        box.position.set(px, 0.24, pz)
        box.castShadow = true
        box.receiveShadow = true
        const soil = new THREE.Mesh(soilGeo, soilMat)
        soil.position.set(px, 0.46, pz)
        soil.receiveShadow = true
        siteGroup.add(box, soil)
        for (const [ox, oy, oz, sc] of lobes) {
          const bush = new THREE.Mesh(bushGeo, foliageMat)
          bush.position.set(px + ox, oy, pz + oz)
          bush.scale.set(sc, sc * 0.88, sc)
          bush.castShadow = true
          bush.receiveShadow = true
          siteGroup.add(bush)
        }
      }
    }

    const ringRadius = Math.max(halfW, halfD) + 1.2
    ringMesh.position.set(cx, 0.015, cz)
    ringMesh.scale.setScalar(ringRadius / 24)
    ringMesh.visible = !isClean

    return Math.max(26, Math.max(spanX, spanZ) * 0.78 + maxH * 0.7 + 6)
  }

  return {
    object,
    rebuild,
    dispose() {
      clear()
      groundMat.dispose()
      curbMat.dispose()
      soilMat.dispose()
      foliageMat.dispose()
      ringGeo.dispose()
      ringMat.dispose()
    }
  }
}

/** Applies a {@link GrammarSite.rebuild} shadow range to a demo world handle (vanilla `env` or R3F `useDemoWorld()`). */
export function applyGrammarShadowRange(
  env: { setShadowExtent(extent: number): void; readonly sun: THREE.DirectionalLight | null },
  range: number
) {
  env.setShadowExtent(range)
  if (env.sun) configureDirectionalShadow(env.sun, { range, mapSize: 2048, near: 2, far: 280, radius: 2 })
}

export interface GrammarControlsLike {
  readonly target: THREE.Vector3
  update(): unknown
}

/**
 * Frames `camera`/`controls` on the model: `?closeup=mansard|flat` eave/roof close-ups at ~5 m, otherwise an overview.
 * Returns `true` for the overview, after which the caller rebuilds the site grounding (as the three.js page always has).
 */
export function frameGrammarCamera(
  model: GraphGrammarModel,
  closeup: string | null,
  camera: THREE.Camera,
  controls: GrammarControlsLike
): boolean {
  const res = model.result
  if (!res) return false
  if (closeup === 'mansard') {
    const vol = res.payload.building.volumes.find(
      (v) => !v.isOpen && v.floors > 0 && (v.roofStyle === 'mansard' || v.roofStyle === 'hip')
    )
    if (vol && vol.outerContour.length >= 3) {
      // Pick the front-most eave segment facing the camera (`+X, +Z` in 3D = `+x, -y` in 2D) at ~5 m distance.
      let bestScore = -Infinity
      let mx = 0
      let mz = 0
      let nx = 0.7
      let nz = 0.7
      const pts = vol.outerContour
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i]
        const b = pts[(i + 1) % pts.length]
        const dx = b[0] - a[0]
        const dy = b[1] - a[1]
        const len = Math.hypot(dx, dy)
        if (len < 1.5) continue
        const onx = dy / len
        const onz = dx / len
        const midX = (a[0] + b[0]) * 0.5
        const midZ = -((a[1] + b[1]) * 0.5)
        const score = (onx + onz) * 10 + midX + midZ
        if (score > bestScore) {
          bestScore = score
          mx = midX
          mz = midZ
          nx = onx
          nz = onz
        }
      }
      const targetY = vol.height + 1.05
      camera.position.set(mx + nx * 4.4, targetY + 2.4, mz + nz * 4.4)
      controls.target.set(mx - nx * 0.6, targetY, mz - nz * 0.6)
      controls.update()
      return false
    }
  } else if (closeup === 'flat') {
    // Prefer framing a flat-roof prop (`rflat_s` skylight/HVAC pad) alongside the shell membrane at ~5 m.
    const roofProp = res.placements.find((p) => p.tags?.includes('prop') && p.tags?.includes('roof'))
    if (roofProp) {
      const [px, py, pz] = roofProp.position
      camera.position.set(px + 3.2, py + 2.5, pz + 3.0)
      controls.target.set(px, py + 0.25, pz)
      controls.update()
      return false
    }
    const flatVols = res.payload.building.volumes.filter((v) => !v.isOpen && v.floors > 0 && v.roofStyle === 'flat')
    const vol = flatVols.sort((a, b) => b.outerContour.length - a.outerContour.length || b.height - a.height)[0]
    if (vol && vol.outerContour.length >= 3) {
      let cx = 0
      let cy = 0
      for (const p of vol.outerContour) {
        cx += p[0] / vol.outerContour.length
        cy += p[1] / vol.outerContour.length
      }
      const tx = cx
      const tz = -cy
      const ty = vol.height + 0.12
      camera.position.set(tx + 3.1, ty + 2.7, tz + 2.8)
      controls.target.set(tx, ty, tz)
      controls.update()
      return false
    }
  }
  const [minX, minY, maxX, maxY] = res.payload.embedded.bounds2D
  const cx = (minX + maxX) * 0.5
  const cz = -(minY + maxY) * 0.5
  const span = Math.max(14, Math.hypot(maxX - minX, maxY - minY))
  const maxH = res.payload.building.volumes.reduce((m, v) => Math.max(m, v.height), 9)
  const dist = Math.max(26, span * 1.18 + maxH * 0.65)
  camera.position.set(cx + dist * 0.72, Math.max(18, maxH * 1.15 + dist * 0.36), cz + dist * 0.76)
  controls.target.set(cx, maxH * 0.42, cz)
  controls.update()
  return true
}

export function formatGrammarHud(model: GraphGrammarModel, s: GrammarState, usedFallback: boolean): string {
  const st = model.stats()
  const assetLabel = usedFallback ? 'synthetic architectural kit' : '/assets/wfc/tileset.json (real GLBs)'
  return [
    `threejs-wave-function-collapse · grid-free graph grammar (${s.preset})`,
    `assets: ${assetLabel} · palette: ${st.materialVariant} · status: ${st.status}`,
    `grammar: ${st.primitives} half-edge primitives → ${st.grammarRules} auto rules · seed ${s.seed}`,
    `graph: ${st.vertices} verts · ${st.halfEdges} half-edges · ${st.boundedFaces} faces · null-space dim ${st.nullSpaceDim}`,
    `solve: ${st.solveMs.toFixed(2)} ms · steps ${st.steps} · geo samples ${st.geometrySamples} · curved ${s.curved} · morph ${s.morph.toFixed(2)}`,
    `placements: ${st.placements} · draw calls ${st.drawCalls} · instances ${st.instances}`
  ].join('\n')
}

/** What a toolbar change needs from the page after `model.set(...)`. */
export type GrammarChange = 'preset' | 'frame' | 'site' | 'hud'

/**
 * Wires the `#toolbar` controls (shared markup in both pages' HTML) to `state`, mutating it in place, and calls
 * `onChange(partial, change)` with the model options to apply (empty for a preset switch) and what to refresh.
 * Returns an unbind function.
 */
export function bindGrammarToolbar(
  state: GrammarState,
  onChange: (partial: Record<string, unknown>, change: GrammarChange) => void
): () => void {
  const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
  const presetSelect = el<HTMLSelectElement>('preset-select')
  const curvedSelect = el<HTMLSelectElement>('curved-select')
  const morphSlider = el<HTMLInputElement>('morph-slider')
  const stepsSlider = el<HTMLInputElement>('steps-slider')
  const btnReseed = el<HTMLButtonElement>('btn-reseed')
  const btnOverlay = el<HTMLButtonElement>('btn-overlay')
  const btnDecor = el<HTMLButtonElement>('btn-decor')

  presetSelect.value = state.preset
  curvedSelect.value = state.curved
  morphSlider.value = String(state.morph)
  stepsSlider.value = String(state.steps)
  btnOverlay.classList.toggle('active', state.overlay)
  btnDecor.classList.toggle('active', state.decor)

  const ac = new AbortController()
  const on = (target: HTMLElement, type: string, fn: () => void) =>
    target.addEventListener(type, fn, { signal: ac.signal })

  on(presetSelect, 'change', () => {
    state.preset = presetSelect.value as ArchitecturalExamplePreset
    onChange({}, 'preset')
  })
  on(curvedSelect, 'change', () => {
    state.curved = curvedSelect.value as CurvedMode
    onChange({ curvedEdges: grammarCurvedEdges(state.curved) }, 'site')
  })
  on(morphSlider, 'input', () => {
    state.morph = Number(morphSlider.value)
    onChange({ parallelMorph: state.morph }, 'site')
  })
  on(stepsSlider, 'input', () => {
    state.steps = Number(stepsSlider.value)
    onChange({ targetSteps: state.steps }, 'frame')
  })
  on(btnReseed, 'click', () => {
    state.seed += 1
    onChange({ seed: state.seed }, 'frame')
  })
  on(btnOverlay, 'click', () => {
    state.overlay = !state.overlay
    btnOverlay.classList.toggle('active', state.overlay)
    onChange({ showGraphOverlay: state.overlay }, 'hud')
  })
  on(btnDecor, 'click', () => {
    state.decor = !state.decor
    btnDecor.classList.toggle('active', state.decor)
    onChange({ showDecorations: state.decor }, 'hud')
  })
  return () => ac.abort()
}
