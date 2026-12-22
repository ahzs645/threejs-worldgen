import {
  BatchedMesh,
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  Group,
  Matrix4,
  Mesh,
  Quaternion,
  Uint16BufferAttribute,
  Uint32BufferAttribute,
  Vector3,
  type Camera,
  type Material,
  type Object3D
} from 'three/webgpu'
import { batchIndirectIndex, hash } from 'three/tsl'
import { hash01, type FlattenPath, type LocalFrame, type World } from 'threejs-biomes'
import { subscribeScene } from 'threejs-heightfield'
import { decorateRoads, Props, type RoadSurface } from 'threejs-props'
import type { Climate } from './architecture.ts'
import { buildingGeometry, detailGeometry, detailInstances, DETAIL_SHAPES } from './building-mesh.ts'
import type { Building } from './buildings.ts'
import { cityData, type CityData } from './data.ts'
import {
  applyFacadeUniforms,
  BuildingWeather,
  createCityUniforms,
  createFacadeMaterial,
  createRoofMaterial
} from './facade-material.ts'
import { createFieldMaterial } from './field-material.ts'
import { fieldGeometry } from './field-mesh.ts'
import type { RoadGraph } from './graph.ts'
import type { MeshData } from './mesh-builder.ts'
import { mergeOptions, resolveCityOptions, type CityInput, type CityOptions, type Weather } from './options.ts'
import { planCity, type CityPlan } from './plan.ts'
import { pointInPolygon } from './polygon.ts'
import { createRoadMaterial, roadSurfaceLook } from './road-material.ts'
import { roadGeometry } from './road-mesh.ts'
import { Site } from './site.ts'
import { holdThreeCache, loadBlenderAssets, loadBlenderCatalog } from './blender-assets.ts'
import { CityBlenderView, planCityBlenderAssets, type CityBlenderPlan } from './blender-city.ts'
import { cityModifiers, modifierPoint, resettleBuilding } from './terrain.ts'
import {
  CityWfcView,
  getSyntheticCitySocketWfcBundle,
  getSyntheticCityWfcBundle,
  loadCitySocketWfcBundle,
  loadCitySocketWfcManifest,
  loadCityWfcBundle,
  planCitySocketWfcBuildings,
  planCitySocketWfcBuildingsAsync,
  planCityWfcBuildings,
  planCityWfcBuildingsAsync,
  type CitySocketWfcPlan,
  type CityWfcPlan,
  type LoadedCitySocketWfcBundle,
  type LoadedCityWfcBundle
} from './wfc-buildings.ts'

/** Live counters of a {@link City}. */
export interface CityStats {
  /** True once generation has finished and meshes exist. */
  ready: boolean
  /** True once asynchronous WFC/Blender modular views have finished mounting (or are disabled). */
  modularReady: boolean
  /** Road length, km. */
  roadKm: number
  /** Road edges. */
  roads: number
  /** Junctions (nodes where three or more roads meet). */
  junctions: number
  /** Bridges. */
  bridges: number
  /** City blocks. */
  blocks: number
  /** Lots. */
  lots: number
  /** Buildings. */
  buildings: number
  /** Buildings synthesized via wave function collapse + Blender modular configset assets. */
  wfcBuildings: number
  /** Buildings placed from standalone procedural Blender catalog GLBs. */
  blenderBuildings: number
  /** Contextual props, rooftop clutter, RVs, livestock, farm structures, and crops placed from Blender catalog GLBs. */
  blenderProps: number
  /** Estimated residents. */
  population: number
  /** Terrain modifiers registered on the world. */
  modifiers: number
  /** Milliseconds spent generating (plan and meshes). */
  generationMs: number
  /** Buildings currently drawn at full detail. */
  detailed: number
}

/** Options for {@link City.create}: settings plus the objects a city needs (not JSON). */
export interface CityCreateOptions extends CityInput {
  /** The world the settlement stands on (its height, water and climate; flattening goes here). */
  world: World
  /** Local frame the settlement is laid out in (`world.frame` by default; `world.frameAt(lat, lon)` on planets). */
  frame?: LocalFrame
  /** Floating origin subtracted when positioning the city in render space (planets; `[0, 0, 0]` by default). */
  origin?: [number, number, number]
  /** Camera for level of detail. Without one, everything stays at full detail. */
  camera?: Camera
  /** If given, the city is added to it and updates itself via `scene.onBeforeRender`. */
  scene?: Object3D
  /** Optional progress callback invoked during initial asynchronous city generation. */
  onProgress?: (fraction: number, detail: string) => void
}

const _cam = new Vector3()
const _m = new Matrix4()
const _p = new Vector3()
const _q = new Quaternion()
const _s = new Vector3()
const _y = new Vector3(0, 1, 0)

interface Batch {
  mesh: BatchedMesh
  /** Geometry ids per building, full level first (empty: no instance). */
  geometry: number[][]
  instance: number[]
  /** Simple level past the shadow range: no shadow casting. */
  far: boolean
}

/**
 * A procedural settlement on a threejs-biomes `World`: roads grown along a tensor field, blocks, lots and
 * buildings in a few `BatchedMesh` draw calls with procedural facades, terrain flattened under
 * roads and buildings. Everything derives from the options and the world.
 *
 * @example
 * ```ts
 * const world = new World({ seed: 7 })
 * const city = await City.create({ world, camera, scene, size: 'town', center: [400, -200] })
 * city.set({ facade: { night: 1 } })  // lights on
 * ```
 */
export class City {
  /** Root object: positioned at the centre on the world surface, y along the local up. */
  readonly object = new Group()
  /** Child of `object` in frame-local coordinates: add props here at positions from {@link City.data}. */
  readonly local = new Group()
  /** Shader uniforms (night, window grids, weather, road look). */
  readonly uniforms = createCityUniforms()
  /** Live counters. */
  readonly stats: CityStats = {
    ready: false,
    modularReady: false,
    roadKm: 0,
    roads: 0,
    junctions: 0,
    bridges: 0,
    blocks: 0,
    lots: 0,
    buildings: 0,
    wfcBuildings: 0,
    blenderBuildings: 0,
    blenderProps: 0,
    population: 0,
    modifiers: 0,
    generationMs: 0,
    detailed: 0
  }
  /** The world. */
  readonly world: World
  /** The frame the city is laid out in. */
  readonly frame: LocalFrame
  /** Floating origin subtracted from world-space placement (`[0, 0, 0]` by default). */
  origin: [number, number, number]
  /** Camera used for LOD; can be swapped any time. */
  camera: Camera | null
  /** Resolved settings. Change them with {@link City.set} / {@link City.reset}. */
  options: CityOptions
  /** The generated plan (roads, lots, buildings), or `null` while generating. */
  plan: CityPlan | null = null

  private input: CityInput = {}
  private planKey = ''
  private meshKey = ''
  private propsKey = ''
  private worldKey = ''
  private wfcLoadSeq = 0
  private modularPromise: Promise<void> = Promise.resolve()
  private job: Generator<void, CityPlan> | null = null
  private jobTime = 0
  private modifiers: FlattenPath[] = []
  /** Walls and roofs: full/simple (casting shadows) and far simple (not casting). */
  private batches: Batch[] = []
  private details: BatchedMesh | null = null
  private detailIds: number[][] = []
  private wfcView: CityWfcView | null = null
  private wfcBuildingIds: Set<number> = new Set()
  private blenderView: CityBlenderView | null = null
  private blenderBuildingIds: Set<number> = new Set()
  private roads: Mesh | null = null
  private road: RoadSurface | null = null
  private props: Props | null = null
  private fields: Mesh | null = null
  private materials: Material[] = []
  private weather: BuildingWeather | null = null
  private lodState: Uint8Array = new Uint8Array(0)
  private lastCam = new Vector3(Infinity, 0, 0)
  private index = new Map<number, number[]>()
  private unhook = () => {}
  private unlisten: () => void

  /** Creates a city and (unless `progressive`) generates it asynchronously in short main-thread slices. */
  static async create(options: CityCreateOptions): Promise<City> {
    if (options.progressive) return new City(options)
    const city = new City({ ...options, progressive: true })
    const budget = Math.max(4, Math.min(20, options.buildBudget ?? 14))
    let steps = 0
    while (!city.stats.ready) {
      city.update(budget)
      steps++
      options.onProgress?.(city.stats.ready ? 1 : Math.min(0.92, steps * 0.08), 'Generating city blocks & lots…')
      if (city.stats.ready) break
      if (typeof setTimeout === 'function') await new Promise<void>((resolve) => setTimeout(resolve, 0))
    }
    city.input.progressive = options.progressive
    city.options.progressive = false
    return city
  }

  /** Prefer {@link City.create}. */
  constructor({ world, frame, origin, camera, scene, onProgress: _onProgress, ...input }: CityCreateOptions) {
    this.world = world
    this.frame = frame ?? world.frame
    this.origin = origin ? [origin[0], origin[1], origin[2]] : [0, 0, 0]
    this.camera = camera ?? null
    this.object.name = 'City'
    this.object.add(this.local)
    this.options = resolveCityOptions(input)
    this.worldKey = this.worldOptionsKey()
    this.unlisten = world.onChange(() => {
      const key = this.worldOptionsKey()
      if (key === this.worldKey) return
      this.worldKey = key
      this.planKey = ''
      this.apply()
    })
    this.set(input)
    if (scene) {
      scene.add(this.object)
      this.unhook = subscribeScene(scene, () => this.update())
    }
  }

  /** Resolves once asynchronous modular WFC/Blender building views for the current city finish mounting. */
  whenModularReady(): Promise<void> {
    return this.modularPromise
  }

  /** Sets the floating origin subtracted from world-space placement (`world` frame positions stay relative to `frame`). */
  setOrigin(origin: [number, number, number]): this {
    this.origin = [origin[0], origin[1], origin[2]]
    const f = this.frame
    const [cx, cz] = this.options.center
    const p = f.toWorld(cx, 0, cz)
    this.object.position.set(p[0] - this.origin[0], p[1] - this.origin[1], p[2] - this.origin[2])
    this.lastCam.set(Infinity, 0, 0)
    return this
  }

  /** Changes settings, merging into the current input. Looks are instant; layout changes regenerate. */
  set(input: CityInput): this {
    this.input = mergeOptions(this.input, input)
    return this.apply()
  }

  /** Replaces all settings (anything not given goes back to its default). */
  reset(input: CityInput = {}): this {
    this.input = mergeOptions({}, input)
    return this.apply()
  }

  /** The road graph (for navigation), or `null` while generating. */
  get graph(): RoadGraph | null {
    return this.plan?.graph ?? null
  }

  /** Buildings (empty while generating). */
  get buildings(): Building[] {
    return this.plan?.buildings ?? []
  }

  /** Plain-data snapshot for props, vehicles and crowds (frame-local coordinates), or `null` while generating. */
  data(): CityData | null {
    return this.plan ? cityData(this.plan, this.options.roads) : null
  }

  /** The building at frame-local (x, z), or `null`. */
  buildingAt(x: number, z: number): Building | null {
    const list = this.index.get(cellKey(Math.floor(x / 50), Math.floor(z / 50)))
    if (!list || !this.plan) return null
    for (const id of list) {
      const b = this.plan.buildings[id]
      if (b.parts.some((p) => pointInPolygon(x, z, p.tiers[0].polygon))) return b
    }
    return null
  }

  /** Overrides weather for one building (0..1 each; the larger of this and `options.weather.walls/roofs` applies). */
  setBuildingWeather(id: number, weather: Partial<Weather>): void {
    this.weather?.set(id, weather)
  }

  /** Throws away the current settlement and generates it again (e.g. after editing the world by hand). */
  regenerate(): void {
    this.planKey = ''
    this.apply()
  }

  /**
   * Advances progressive generation (within `budget` ms) and updates level of detail. Called
   * automatically when a `scene` was given (and by `<City>`); otherwise call it once per frame.
   */
  update(budget: number = this.options.buildBudget): void {
    if (this.job) {
      const start = performance.now()
      do {
        // at least one step per call, so any budget (even 0) makes progress
        const r = this.job.next()
        if (r.done) this.finish(r.value)
      } while (this.job && performance.now() - start < budget)
      this.jobTime += performance.now() - start
    }
    this.updateLod()
  }

  /** Removes the city, its terrain modifiers and its GPU resources. */
  dispose(): void {
    this.unhook()
    this.unlisten()
    this.wfcLoadSeq++
    this.job = null
    this.clearModifiers()
    this.clearMeshes()
    this.object.removeFromParent()
  }

  // ------------------------------------------------------------------------------------------

  private worldOptionsKey(): string {
    const { modifiers: _m, ...rest } = this.world.options
    return JSON.stringify(rest)
  }

  private apply(): this {
    const o = (this.options = resolveCityOptions(this.input))
    applyFacadeUniforms(this.uniforms, o.facade, o.buildings.floorHeight, o.weather)
    this.road?.set(roadSurfaceLook(o.roadLook))
    this.props?.set({ states: o.weather.roads })
    this.wfcView?.setNight(o.facade.night, o.facade.lightIntensity)

    // Place the root on the world surface (shifted by the floating origin), oriented to the frame.
    const f = this.frame
    const [cx, cz] = o.center
    const p = f.toWorld(cx, 0, cz)
    this.object.position.set(p[0] - this.origin[0], p[1] - this.origin[1], p[2] - this.origin[2])
    _m.makeBasis(new Vector3(...f.east), new Vector3(...f.up), new Vector3(-f.north[0], -f.north[1], -f.north[2]))
    this.object.quaternion.setFromRotationMatrix(_m)
    this.local.position.set(-cx, 0, -cz)

    const { facade, roadLook, props, weather: _w, lod: _l, wfc, progressive: _p, buildBudget: _b, ...layout } = o
    const planKey = JSON.stringify(layout)
    const meshKey = JSON.stringify([facade.walls, facade.roofs, facade.variation, roadLook.kerbHeight, wfc])
    if (planKey !== this.planKey) {
      this.planKey = planKey
      this.meshKey = meshKey
      this.start()
    } else if (meshKey !== this.meshKey) {
      this.meshKey = meshKey
      if (this.plan) this.buildMeshes(this.plan)
    } else if (this.plan && JSON.stringify(props) !== this.propsKey) {
      this.buildProps(this.plan)
    }
    this.lastCam.set(Infinity, 0, 0)
    return this
  }

  private start() {
    const o = this.options
    this.clearModifiers()
    const t0 = performance.now()
    const s = this.frame.sample(o.center[0], o.center[1])
    const climate: Climate = {
      temperature: s.temperature,
      moisture: s.moisture,
      biome: this.world.options.biomes[s.biomes[0]]?.id ?? ''
    }
    this.job = planCity(Site.frameFn(this.frame), o, climate)
    this.jobTime = performance.now() - t0
    this.stats.ready = false
    if (!o.progressive) this.update(Infinity)
  }

  private finish(plan: CityPlan) {
    const t0 = performance.now()
    this.job = null
    this.plan = plan
    const o = this.options
    const t = o.terrain
    if (t.flatten) {
      const to = (x: number, z: number, y: number) => modifierPoint(this.world, this.frame, x, z, y)
      this.modifiers = cityModifiers(plan, to, t, (x, z) => this.frame.height(x, z))
      // One change notification for the whole batch.
      this.world.options.modifiers.push(...this.modifiers)
      this.world.set({})
    }
    for (const b of plan.buildings) resettleBuilding(b, (x, z) => this.frame.height(x, z), t)
    this.index.clear()
    for (const b of plan.buildings) {
      const seen = new Set<number>()
      for (const part of b.parts)
        for (const [x, z] of part.tiers[0].polygon) {
          const k = cellKey(Math.floor(x / 50), Math.floor(z / 50))
          if (seen.has(k)) continue
          seen.add(k)
          const list = this.index.get(k)
          if (list) list.push(b.id)
          else this.index.set(k, [b.id])
        }
    }
    this.buildMeshes(plan)
    const g = plan.graph
    Object.assign(this.stats, {
      ready: true,
      roadKm: g.totalLength() / 1000,
      roads: g.edges.length,
      junctions: g.nodes.filter((n) => n.edges.length >= 3).length,
      bridges: g.edges.filter((e) => e.bridge).length,
      blocks: plan.blocks.length,
      lots: plan.lots.length,
      buildings: plan.buildings.length,
      population: plan.population,
      modifiers: this.modifiers.length,
      generationMs: this.jobTime + performance.now() - t0
    })
  }

  private clearModifiers() {
    if (!this.modifiers.length) return
    const mine = new Set<unknown>(this.modifiers)
    const list = this.world.options.modifiers
    for (let i = list.length - 1; i >= 0; i--) if (mine.has(list[i])) list.splice(i, 1)
    this.modifiers = []
    this.world.set({})
  }

  private clearMeshes() {
    for (const b of this.batches) {
      b.mesh.removeFromParent()
      b.mesh.dispose()
    }
    if (this.details) {
      this.details.removeFromParent()
      this.details.dispose()
    }
    this.details = null
    this.detailIds = []
    if (this.roads) {
      this.roads.removeFromParent()
      this.roads.geometry.dispose()
    }
    if (this.fields) {
      this.fields.removeFromParent()
      this.fields.geometry.dispose()
    }
    this.fields = null
    this.props?.dispose()
    this.props = null
    for (const m of this.materials) m.dispose()
    this.weather?.dispose()
    this.wfcView?.dispose()
    this.wfcView = null
    this.wfcBuildingIds = new Set()
    this.blenderView?.dispose()
    this.blenderView = null
    this.blenderBuildingIds = new Set()
    this.stats.wfcBuildings = 0
    this.stats.blenderBuildings = 0
    this.stats.blenderProps = 0
    this.batches = []
    this.roads = null
    this.road = null
    this.materials = []
    this.weather = null
  }

  private buildBuildingBatches(plan: CityPlan, excludeIds: Set<number>) {
    for (const b of this.batches) {
      b.mesh.removeFromParent()
      b.mesh.dispose()
    }
    if (this.details) {
      this.details.removeFromParent()
      this.details.dispose()
    }
    this.batches = []
    this.details = null
    this.detailIds = []
    const [facade, roof, , detail] = this.materials
    const o = this.options
    const f = o.facade
    const origin = plan.center
    const color = new Color()
    const rgb = (hex: string, k: number): [number, number, number] => {
      color.set(hex)
      return [color.r * k, color.g * k, color.b * k]
    }
    const pickHex = (list: string[], r: number) => list[Math.floor(r * list.length) % list.length] ?? '#cccccc'
    const meshes = plan.buildings.map((b) => {
      const k = 1 + (hash01(b.id, 7, 3, 1) - 0.5) * 2 * f.variation
      const flat = b.parts[0].roof === 'flat'
      const roofList =
        b.parts[0].roof === 'sawtooth' ? f.roofs.metal : flat ? f.roofs.concrete : f.roofs[b.roofMaterial]
      return buildingGeometry(b, origin, {
        wall: rgb(b.tint ?? pickHex(f.walls[b.material], b.seed), k),
        roof: rgb(pickHex(roofList, hash01(b.id, 9, 1, 2)), 1 + (k - 1) * 0.5),
        overhang: o.architectures[plan.architecture].overhang,
        parapet: b.style === 'house' ? 0 : 0.9
      })
    })
    // Modular (WFC/Blender) buildings only get the simple level here: their full level is the modular view.
    const levels = (full: MeshData, simple: MeshData, id: number) => (excludeIds.has(id) ? [simple] : [full, simple])
    const batches = [
      batch(
        meshes.map((m, i) => levels(m.walls, m.simpleWalls, i)),
        facade,
        true
      ),
      batch(
        meshes.map((m, i) => levels(m.roofs, m.simpleRoofs, i)),
        roof,
        true
      ),
      batch(
        meshes.map((m) => [m.simpleWalls]),
        facade,
        false
      ),
      batch(
        meshes.map((m) => [m.simpleRoofs]),
        roof,
        false
      )
    ]
    for (const b of batches) {
      if (!b) continue
      // Start every building at the full level (what `updateLod` sees with no camera).
      for (const id of excludeIds) if (b.instance[id] >= 0) b.mesh.setVisibleAt(b.instance[id], false)
      if (b.far) for (const inst of b.instance) if (inst >= 0) b.mesh.setVisibleAt(inst, false)
      this.batches.push(b)
      this.object.add(b.mesh)
    }
    this.resetLod(plan)

    // Repeated details (balconies, plant, tanks, chimneys, AC units, stilts): one instanced batch
    // sharing a unit geometry per shape, scaled and turned per instance.
    const perBuilding = plan.buildings.map((b) => (excludeIds.has(b.id) ? [] : detailInstances(b, origin)))
    const total = perBuilding.reduce((n, l) => n + l.length, 0)
    if (total) {
      const units = DETAIL_SHAPES.map((s) => toGeometry(detailGeometry(s)))
      const verts = units.reduce((n, g) => n + g.attributes.position.count, 0),
        idx = units.reduce((n, g) => n + g.index!.count, 0)
      const mesh = new BatchedMesh(total, verts, idx, detail)
      const ids = units.map((g) => mesh.addGeometry(g))
      units.forEach((g) => g.dispose())
      this.detailIds = perBuilding.map((list) =>
        list.map((d) => {
          const inst = mesh.addInstance(ids[d.shape])
          _q.setFromAxisAngle(_y, -d.angle)
          mesh.setMatrixAt(inst, _m.compose(_p.set(d.x, d.y, d.z), _q, _s.set(d.width, d.height, d.depth)))
          return inst
        })
      )
      mesh.computeBoundingSphere()
      mesh.castShadow = false
      mesh.receiveShadow = true
      mesh.name = 'Details'
      this.details = mesh
      this.object.add(mesh)
    }
  }

  private async applyModularViewsAsync(
    seq: number,
    plan: CityPlan,
    volPlan: CityWfcPlan | null,
    volBundle: LoadedCityWfcBundle | null,
    socketPlan: CitySocketWfcPlan | null,
    socketBundle: LoadedCitySocketWfcBundle | null,
    blenderPlan: CityBlenderPlan | null,
    blenderTemplates: ReadonlyMap<string, Object3D> | null
  ): Promise<void> {
    const yieldTick = () =>
      typeof setTimeout === 'function' ? new Promise<void>((resolve) => setTimeout(resolve, 0)) : Promise.resolve()
    if (seq !== this.wfcLoadSeq || this.plan !== plan) return

    this.wfcView?.dispose()
    this.wfcView = null
    this.blenderView?.dispose()
    this.blenderView = null

    const wfcIds = new Set<number>([...(volPlan?.buildingIds ?? []), ...(socketPlan?.buildingIds ?? [])])
    const blenderIds = new Set<number>(blenderPlan?.buildingIds ?? [])
    const allExcluded = new Set<number>([...wfcIds, ...blenderIds])

    this.wfcBuildingIds = wfcIds
    this.blenderBuildingIds = blenderIds
    this.stats.wfcBuildings = wfcIds.size
    this.stats.blenderBuildings = blenderIds.size
    this.stats.blenderProps = blenderPlan?.propPlacements.length ?? 0

    this.buildBuildingBatches(plan, allExcluded)
    await yieldTick()
    if (seq !== this.wfcLoadSeq || this.plan !== plan) return

    const hasVol = Boolean(volPlan && volBundle && volPlan.placements.length > 0)
    const hasSocket = Boolean(socketPlan && socketBundle && socketPlan.placements.length > 0)
    if (hasVol || hasSocket) {
      const nextWfcView = new CityWfcView(
        hasVol ? volPlan : null,
        hasVol ? volBundle : null,
        this.options.facade,
        hasSocket ? socketPlan : null,
        hasSocket ? socketBundle : null
      )
      if (seq !== this.wfcLoadSeq || this.plan !== plan) {
        nextWfcView.dispose()
        return
      }
      this.wfcView = nextWfcView
      this.object.add(this.wfcView.object)
      await yieldTick()
      if (seq !== this.wfcLoadSeq || this.plan !== plan) return
    }

    if (
      blenderPlan &&
      blenderTemplates &&
      blenderTemplates.size > 0 &&
      (blenderPlan.buildingPlacements.length > 0 || blenderPlan.propPlacements.length > 0)
    ) {
      const nextBlenderView = new CityBlenderView(blenderPlan, blenderTemplates)
      if (seq !== this.wfcLoadSeq || this.plan !== plan) {
        nextBlenderView.dispose()
        return
      }
      this.blenderView = nextBlenderView
      this.object.add(this.blenderView.object)
    }

    this.resetLod(plan)
  }

  private applyModularViews(
    plan: CityPlan,
    volPlan: CityWfcPlan | null,
    volBundle: LoadedCityWfcBundle | null,
    socketPlan: CitySocketWfcPlan | null,
    socketBundle: LoadedCitySocketWfcBundle | null,
    blenderPlan: CityBlenderPlan | null,
    blenderTemplates: ReadonlyMap<string, Object3D> | null
  ) {
    this.wfcView?.dispose()
    this.wfcView = null
    this.blenderView?.dispose()
    this.blenderView = null

    const wfcIds = new Set<number>([...(volPlan?.buildingIds ?? []), ...(socketPlan?.buildingIds ?? [])])
    const blenderIds = new Set<number>(blenderPlan?.buildingIds ?? [])
    const allExcluded = new Set<number>([...wfcIds, ...blenderIds])

    this.wfcBuildingIds = wfcIds
    this.blenderBuildingIds = blenderIds
    this.stats.wfcBuildings = wfcIds.size
    this.stats.blenderBuildings = blenderIds.size
    this.stats.blenderProps = blenderPlan?.propPlacements.length ?? 0

    this.buildBuildingBatches(plan, allExcluded)

    const hasVol = Boolean(volPlan && volBundle && volPlan.placements.length > 0)
    const hasSocket = Boolean(socketPlan && socketBundle && socketPlan.placements.length > 0)
    if (hasVol || hasSocket) {
      this.wfcView = new CityWfcView(
        hasVol ? volPlan : null,
        hasVol ? volBundle : null,
        this.options.facade,
        hasSocket ? socketPlan : null,
        hasSocket ? socketBundle : null
      )
      this.object.add(this.wfcView.object)
    }

    if (
      blenderPlan &&
      blenderTemplates &&
      blenderTemplates.size > 0 &&
      (blenderPlan.buildingPlacements.length > 0 || blenderPlan.propPlacements.length > 0)
    ) {
      this.blenderView = new CityBlenderView(blenderPlan, blenderTemplates)
      this.object.add(this.blenderView.object)
    }

    this.resetLod(plan)
  }

  private planSyntheticWfc(plan: CityPlan): {
    volPlan: CityWfcPlan
    volBundle: LoadedCityWfcBundle
    socketPlan: CitySocketWfcPlan | null
    socketBundle: LoadedCitySocketWfcBundle | null
  } {
    const o = this.options
    const volCap = o.wfc.socketWfc ? Math.ceil(o.wfc.maxBuildings * 0.55) : o.wfc.maxBuildings
    const volBundle = getSyntheticCityWfcBundle()
    const volPlan = planCityWfcBuildings(
      plan,
      { ...o.wfc, maxBuildings: volCap },
      volBundle.manifest,
      o.facade,
      o.weather,
      volBundle.compiled
    )
    const socketCap = Math.max(0, o.wfc.maxBuildings - volPlan.buildingIds.size)
    let socketPlan: CitySocketWfcPlan | null = null
    let socketBundle: LoadedCitySocketWfcBundle | null = null
    if (o.wfc.socketWfc && socketCap > 0) {
      socketBundle = getSyntheticCitySocketWfcBundle()
      socketPlan = planCitySocketWfcBuildings(
        plan,
        { ...o.wfc, maxBuildings: socketCap },
        socketBundle.manifest,
        o.facade,
        o.weather,
        volPlan.buildingIds
      )
    }
    return { volPlan, volBundle, socketPlan, socketBundle }
  }

  private buildMeshes(plan: CityPlan) {
    this.clearMeshes()
    const seq = ++this.wfcLoadSeq
    const o = this.options
    const f = o.facade
    const origin = plan.center
    this.weather = new BuildingWeather(plan.buildings.length)
    const facade = createFacadeMaterial(this.uniforms, this.weather)
    const roof = createRoofMaterial(this.uniforms, this.weather)
    const road = createRoadMaterial(this.uniforms, o.roadLook)
    this.road = road
    // Per-detail shade (0.85…1.1) from the batch instance id, folded in before weather: a BatchedMesh
    // instance colour (setColorAt) would be multiplied in after colorNode and tint the snow.
    const detail = createRoofMaterial(this.uniforms, null, hash(batchIndirectIndex).mul(0.25).add(0.85))
    this.materials = [facade, roof, road.material, detail]

    // Mount WFC modular buildings immediately using synthetic fallback in synthetic/Node mode,
    // and upgrade asynchronously in the browser once Blender `configset.json`, `tileset.json`, and `catalog.json` GLBs load.
    if (o.wfc.mode === 'off') {
      this.applyModularViews(plan, null, null, null, null, null, null)
      this.stats.modularReady = true
      this.modularPromise = Promise.resolve()
    } else if (o.wfc.mode === 'synthetic' || (o.wfc.mode === 'auto' && typeof window === 'undefined')) {
      const { volPlan, volBundle, socketPlan, socketBundle } = this.planSyntheticWfc(plan)
      this.applyModularViews(plan, volPlan, volBundle, socketPlan, socketBundle, null, null)
      this.stats.modularReady = true
      this.modularPromise = Promise.resolve()
    } else {
      // Mount procedural building batches immediately in the browser while real or synthetic-fallback
      // WFC/Blender assets solve asynchronously in short time-sliced chunks below.
      this.stats.modularReady = false
      this.applyModularViews(plan, null, null, null, null, null, null)

      this.modularPromise = (async () => {
        // Keep THREE.Cache on across the overlapping configset, tileset and catalog loads (shared textures dedupe).
        const releaseCache = holdThreeCache()
        try {
          const yieldTick = () =>
            typeof setTimeout === 'function'
              ? new Promise<void>((resolve) => setTimeout(resolve, 0))
              : Promise.resolve()
          const [volBundle, socketRecord, catalog] = await Promise.all([
            loadCityWfcBundle(o.wfc),
            o.wfc.socketWfc ? loadCitySocketWfcManifest(o.wfc) : Promise.resolve(null),
            o.wfc.blenderCatalog ? loadBlenderCatalog(o.wfc.catalogUrl, o.wfc.assetBase) : Promise.resolve(null)
          ])
          if (seq !== this.wfcLoadSeq || this.plan !== plan) return
          const opts = this.options

          let blenderPlan: CityBlenderPlan | null = null
          let blenderTemplates: Map<string, Object3D> | null = null
          if (catalog && opts.wfc.blenderCatalog) {
            blenderPlan = planCityBlenderAssets(plan, opts.wfc, catalog.manifest.assets, new Set(), (fx, fz) =>
              this.frame.height(fx, fz)
            )
            await yieldTick()
            if (seq !== this.wfcLoadSeq || this.plan !== plan) return
            const neededIds = [
              ...new Set([
                ...blenderPlan.buildingPlacements.map((p) => p.id),
                ...blenderPlan.propPlacements.map((p) => p.id)
              ])
            ]
            if (neededIds.length > 0) {
              blenderTemplates = await loadBlenderAssets(neededIds, {
                catalogUrl: opts.wfc.catalogUrl,
                baseUrl: catalog.baseUrl,
                buildings: opts.wfc.blenderBuildings,
                fallback: false
              })
              await yieldTick()
              if (seq !== this.wfcLoadSeq || this.plan !== plan) return
              if (neededIds.some((id) => !blenderTemplates!.has(id))) {
                const availableAssets = catalog.manifest.assets.filter((a) => blenderTemplates!.has(a.id))
                blenderPlan = planCityBlenderAssets(plan, opts.wfc, availableAssets, new Set(), (fx, fz) =>
                  this.frame.height(fx, fz)
                )
                await yieldTick()
                if (seq !== this.wfcLoadSeq || this.plan !== plan) return
              }
            }
          }

          const blenderBIds = blenderPlan?.buildingIds ?? new Set<number>()
          const volCap = opts.wfc.socketWfc ? Math.ceil(opts.wfc.maxBuildings * 0.55) : opts.wfc.maxBuildings
          const volPlan = volBundle
            ? await planCityWfcBuildingsAsync(
                plan,
                { ...opts.wfc, maxBuildings: volCap },
                volBundle.manifest,
                opts.facade,
                opts.weather,
                volBundle.compiled,
                blenderBIds,
                { budgetMs: 12 }
              )
            : null
          await yieldTick()
          if (seq !== this.wfcLoadSeq || this.plan !== plan) return

          const socketCap = Math.max(0, opts.wfc.maxBuildings - (volPlan?.buildingIds.size ?? 0))
          const socketExclude = new Set<number>([...blenderBIds, ...(volPlan?.buildingIds ?? [])])
          let socketPlan =
            socketRecord && socketCap > 0
              ? await planCitySocketWfcBuildingsAsync(
                  plan,
                  { ...opts.wfc, maxBuildings: socketCap },
                  socketRecord.manifest,
                  opts.facade,
                  opts.weather,
                  socketExclude,
                  { budgetMs: 12 }
                )
              : null
          await yieldTick()
          if (seq !== this.wfcLoadSeq || this.plan !== plan) return

          let socketBundle: LoadedCitySocketWfcBundle | null = null
          if (socketPlan && socketPlan.placements.length > 0) {
            const usedTileIds = new Set(socketPlan.placements.map((p) => p.assetId))
            socketBundle = await loadCitySocketWfcBundle(opts.wfc, usedTileIds).catch(() => null)
            if (seq !== this.wfcLoadSeq || this.plan !== plan) return
            if (!socketBundle || [...usedTileIds].some((id) => !socketBundle!.library.has(id))) {
              socketPlan = null
              socketBundle = null
            }
          }

          if (blenderPlan && blenderPlan.propPlacements.length > 0 && (volPlan || socketPlan)) {
            const wfcReplaced = new Set<number>([...(volPlan?.buildingIds ?? []), ...(socketPlan?.buildingIds ?? [])])
            const filteredProps = blenderPlan.propPlacements.filter(
              (p) => p.buildingId === undefined || !wfcReplaced.has(p.buildingId)
            )
            if (filteredProps.length !== blenderPlan.propPlacements.length) {
              blenderPlan = { ...blenderPlan, propPlacements: filteredProps }
            }
          }

          const hasBlenderContent = Boolean(
            blenderPlan &&
              blenderTemplates &&
              blenderTemplates.size > 0 &&
              (blenderPlan.buildingPlacements.length > 0 || blenderPlan.propPlacements.length > 0)
          )
          const hasVolContent = Boolean(volPlan && volBundle && volPlan.placements.length > 0)
          const hasSocketContent = Boolean(socketPlan && socketBundle && socketPlan.placements.length > 0)
          if (!hasVolContent && !hasSocketContent && !hasBlenderContent) return

          await this.applyModularViewsAsync(
            seq,
            plan,
            volPlan,
            volBundle,
            socketPlan,
            socketBundle,
            blenderPlan,
            blenderTemplates
          )
        } finally {
          releaseCache()
          if (seq === this.wfcLoadSeq && this.plan === plan) this.stats.modularReady = true
        }
      })()
    }

    const site = plan.site
    const roadData = roadGeometry(plan.graph, plan.profiles, origin, (x, z) => site.height(x, z), {
      kerbHeight: o.roadLook.kerbHeight,
      offset: o.terrain.roadOffset,
      deckThickness: 1.2,
      pierSpacing: 24
    })
    if (roadData.count) {
      this.roads = new Mesh(toGeometry(roadData), road.material)
      this.roads.receiveShadow = true
      this.roads.name = 'Roads'
      this.object.add(this.roads)
    }

    // A farm's fields and yard, hugging the ground as drawn (the planning grid misses its relief between samples).
    const farm = plan.farm
    if (farm) {
      const heights = new Map<string, number>() // grid corners are shared by up to four cells
      const ground = (x: number, z: number) => {
        const k = `${x},${z}`
        let h = heights.get(k)
        if (h === undefined) heights.set(k, (h = this.frame.height(x, z)))
        return h
      }
      const fm = o.farm
      const look = {
        rowContrast: fm.rowContrast,
        tramlines: fm.tramlines,
        yardColor: fm.yardColor,
        offset: fm.fieldOffset,
        step: fm.fieldStep
      }
      const data = fieldGeometry(farm, origin, ground, look, (x, z) => site.height(x, z))
      if (data.count) {
        const material = createFieldMaterial(this.uniforms, fm)
        this.materials.push(material)
        this.fields = new Mesh(toGeometry(data), material)
        this.fields.receiveShadow = true
        this.fields.name = 'Fields'
        this.object.add(this.fields)
      }
    }
    // Street furniture (threejs-props): lights, hydrants, signs and traffic lights along the roads.
    this.buildProps(plan)

    this.resetLod(plan)
  }

  private buildProps(plan: CityPlan) {
    this.props?.dispose()
    this.props = null
    const o = this.options
    this.propsKey = JSON.stringify(o.props)
    if (!o.props.enabled) return
    const { enabled: _enabled, seed, ...decorate } = o.props
    const data = cityData(plan, o.roads)
    const placements = decorateRoads(
      data.roads,
      this.world,
      { ...decorate, seed: seed ?? o.seed },
      { frame: this.frame, lots: data.lots }
    )
    this.props = new Props({ placements, states: o.weather.roads, nightNode: this.uniforms.night, castShadow: false })
    this.local.add(this.props.object)
  }

  /** Forces the next `updateLod` to re-apply every building's level (views or batches were rebuilt). */
  private resetLod(plan: CityPlan) {
    this.lodState = new Uint8Array(plan.buildings.length).fill(255)
    this.lastCam.set(Infinity, 0, 0)
  }

  private updateLod() {
    const plan = this.plan
    if (!plan || !this.camera) {
      this.stats.detailed = plan?.buildings.length ?? 0
      return
    }
    this.camera.getWorldPosition(_cam)
    this.object.worldToLocal(_cam)
    const lod = this.options.lod
    if (_cam.distanceTo(this.lastCam) < lod.simple * 0.02) return
    this.lastCam.copy(_cam)
    const [ox, oz] = plan.center
    let detailed = 0
    // 0 full, 1 simple (casts shadows), 2 simple past the shadow range, 3 hidden.
    for (const b of plan.buildings) {
      const d = Math.hypot(b.center[0] - ox - _cam.x, b.base + b.height * 0.5 - _cam.y, b.center[1] - oz - _cam.z)
      const state = d > lod.hide ? 3 : d > lod.shadows ? 2 : d > lod.simple ? 1 : 0
      if (state === 0) detailed++
      if (state === this.lodState[b.id]) continue
      this.lodState[b.id] = state
      const modular = this.wfcBuildingIds.has(b.id) || this.blenderBuildingIds.has(b.id)
      for (const batch of this.batches) {
        const inst = batch.instance[b.id]
        if (inst < 0) continue
        const show = batch.far ? state === 2 : state === 1 || (state === 0 && !modular)
        batch.mesh.setVisibleAt(inst, show)
        const ids = batch.geometry[b.id]
        if (show && !batch.far) batch.mesh.setGeometryIdAt(inst, ids[state === 0 ? 0 : ids.length - 1])
      }
      if (this.details) for (const inst of this.detailIds[b.id]) this.details.setVisibleAt(inst, state === 0)
      if (modular) {
        this.wfcView?.setBuildingVisible(b.id, state === 0)
        this.blenderView?.setBuildingVisible(b.id, state === 0)
      }
    }
    this.blenderView?.updateProps(_cam, lod.simple)
    this.stats.detailed = detailed
    if (this.roads) this.roads.visible = Math.hypot(_cam.x, _cam.y, _cam.z) - plan.radius < lod.roads
  }
}

function cellKey(i: number, j: number) {
  return ((i + 32768) & 0xffff) | (((j + 32768) & 0xffff) << 16)
}

/** Plain mesh data → BufferGeometry. */
function toGeometry(d: MeshData): BufferGeometry {
  const g = new BufferGeometry()
  for (const [k, a] of Object.entries(d.attributes)) g.setAttribute(k, new Float32BufferAttribute(a, d.itemSizes[k]))
  g.setIndex(
    d.index instanceof Uint16Array ? new Uint16BufferAttribute(d.index, 1) : new Uint32BufferAttribute(d.index, 1)
  )
  g.computeBoundingBox()
  g.computeBoundingSphere()
  return g
}

/**
 * One BatchedMesh holding one or more level geometries per building (`levels[b]`, full first); one instance per
 * building switches between them. A building with any empty level gets no instance.
 */
function batch(levels: MeshData[][], material: Material, castShadow: boolean): Batch | null {
  let verts = 0,
    idx = 0,
    n = 0
  for (const list of levels) {
    if (!list.length || list.some((d) => !d.count)) continue
    for (const d of list) {
      verts += d.count
      idx += d.index.length
    }
    n++
  }
  if (!n) return null
  const mesh = new BatchedMesh(n, verts, idx, material)
  const geometry: number[][] = [],
    instance: number[] = []
  for (const list of levels) {
    if (!list.length || list.some((d) => !d.count)) {
      geometry.push([])
      instance.push(-1)
      continue
    }
    const ids = list.map((d) => {
      const g = toGeometry(d)
      const id = mesh.addGeometry(g)
      g.dispose()
      return id
    })
    geometry.push(ids)
    instance.push(mesh.addInstance(ids[0]))
  }
  mesh.computeBoundingSphere()
  mesh.castShadow = castShadow
  mesh.receiveShadow = true
  return { mesh, geometry, instance, far: !castShadow }
}
