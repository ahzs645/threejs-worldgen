import {
  BufferAttribute,
  BufferGeometry,
  CylinderGeometry,
  DynamicDrawUsage,
  Euler,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  PlaneGeometry,
  Quaternion,
  Sphere,
  Vector3,
  type Mesh,
  type MeshBasicNodeMaterial,
  type MeshPhysicalNodeMaterial,
  type Object3D
} from 'three/webgpu'
import { merge } from 'threejs-heightfield'
import { createContactShadowDecal } from 'threejs-sky'
import { InstanceStates, type MaterialStates, type StateLook } from 'threejs-weathering'
import { createWaves, sampleWaves, type Wave, type WaveSample } from 'threejs-water'
import { rgb, type MeshData } from './mesh.ts'
import {
  createFxMaterial,
  createLightPoolMaterial,
  createVehicleMaterial,
  createVehicleUniforms,
  createWakeMaterial,
  createWakeWaveUniforms,
  type VehicleUniforms,
  type WakeWaveUniforms
} from './material.ts'
import type { VehicleParams, VehicleParamsOf, VehicleType } from './models.ts'
import type { RoadNetwork } from './paths.ts'
import { DEFAULT_FLEET, FleetSim, type FleetEnvironment, type FleetInput, type FleetSettings } from './sim.ts'

/** Non-JSON inputs of a {@link Fleet}. */
export interface FleetOptions {
  /** Road network for `roads` routes (threejs-city's `city.graph`). */
  roads?: RoadNetwork | null
  /** Ground height for road nodes without a graded `y`. */
  height?: ((x: number, z: number) => number) | null
  /** Shared weathering look (threejs-weathering `StateLook`). */
  look?: StateLook
  /** Update itself whenever it renders (no `update()` calls needed). */
  autoUpdate?: boolean
  /** Attach soft procedural contact shadow decals beneath land vehicles. */
  contactShadow?: boolean
}

/** What {@link Fleet.vehicle} reports. */
export interface VehicleInfo {
  /** Type. */
  type: VehicleType
  /** Resolved style. */
  style: string
  /** Group index. */
  group: number
  /** Position (fleet-local). */
  position: [number, number, number]
  /** Heading, radians. */
  heading: number
  /** Speed, m/s. */
  speed: number
  /** Material states. */
  states: MaterialStates
  /** On-fire heat, 0…1. */
  heat: number
}

interface PartView {
  mesh: InstancedMesh
  model: number
  part: number
  vehicles: number[]
  look: InstancedBufferAttribute
  states: InstanceStates
}

const _mm = new Matrix4(),
  _mr = new Matrix4(),
  _q = new Quaternion(),
  _e = new Euler(0, 0, 0, 'YXZ')
const _p = new Vector3(),
  _s = new Vector3(1, 1, 1),
  _d = new Vector3(),
  _up = new Vector3(0, 1, 0)
const ZERO = new Matrix4().makeScale(0, 0, 0)
const stage = { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0, hidden: false }
const _wave: WaveSample = { height: 0, nx: 0, ny: 1, nz: 0 }
const HEADLIGHT_TINT = rgb('#ffe4b8')
const TAILLIGHT_TINT = rgb('#ff2418')

function toGeometry(data: MeshData): BufferGeometry {
  const g = new BufferGeometry()
  g.setAttribute('position', new BufferAttribute(data.position, 3))
  g.setAttribute('normal', new BufferAttribute(data.normal, 3))
  g.setAttribute('color', new BufferAttribute(data.color, 3))
  g.setAttribute('vstyle', new BufferAttribute(data.style, 3))
  // Vehicle-space (length, height) coordinates: the material derives the brushing direction of brushed
  // steel (anisotropy) from their screen derivatives, so it follows each instance's rotation.
  const uv = new Float32Array((data.position.length / 3) * 2)
  for (let i = 0, n = uv.length / 2; i < n; i++) {
    uv[i * 2] = data.position[i * 3 + 2] + data.position[i * 3] * data.normal[i * 3 + 2]
    uv[i * 2 + 1] = data.position[i * 3 + 1]
  }
  g.setAttribute('uv', new BufferAttribute(uv, 2))
  g.setIndex(new BufferAttribute(data.index, 1))
  const [x0, y0, z0, x1, y1, z1] = data.bounds
  g.boundingSphere = new Sphere(
    new Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2),
    Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2
  )
  return g
}

/**
 * Thousands of animated vehicles in a few draw calls: one `InstancedMesh` per model part (bodies, wheels,
 * fans, rocket stages), driven every frame from the typed arrays of a {@link FleetSim}. Cars and bikes
 * follow a road network or splines, trains pull their wagons along rails, boats bob, roll and leave wakes,
 * planes bank through their turns, rockets launch and drop stages, carriers carry parked jets. Every
 * vehicle gets wet, snowy, burnt and damaged through threejs-weathering's per-instance states.
 *
 * @example
 * ```ts
 * const fleet = new Fleet({ groups: [
 *   { type: 'car', count: 400, route: { kind: 'roads' } },
 *   { type: 'train', count: 1, params: { wagons: 8, cargo: 'freight' }, route: { kind: 'path', points: rail } },
 *   { type: 'airplane', count: 3, route: { kind: 'circle', center: [0, 600, 0], radius: 2500 } },
 * ] }, { roads: city.graph })
 * scene.add(fleet.object)
 * renderer.setAnimationLoop(() => { fleet.update(); renderer.render(scene, camera) })
 * fleet.set({ exposure: { snowfall: 1 } })   // parked cars collect snow, moving ones shed it
 * ```
 */
export class Fleet {
  /** Add this to your scene. */
  readonly object = new Group()
  /** Resolved settings. */
  settings: FleetSettings
  /** The simulation (typed arrays of every vehicle's pose and state). */
  sim!: FleetSim
  /** Live material uniforms. */
  readonly uniforms: VehicleUniforms
  /** The single material every part shares. */
  readonly material: MeshPhysicalNodeMaterial
  private fxMaterial: MeshBasicNodeMaterial
  private wakeMaterial: MeshBasicNodeMaterial
  private lightPoolMaterial: MeshBasicNodeMaterial
  private views: PartView[] = []
  private poses: Matrix4[] = []
  private fx: InstancedMesh | null = null
  private wakes: InstancedMesh | null = null
  private lightPools: InstancedMesh | null = null
  private contactShadows: { mesh: Mesh; vehicle: number }[] = []
  private wakeWaves: Wave[] = []
  private readonly wakeUniforms: WakeWaveUniforms = createWakeWaveUniforms()
  private roads: RoadNetwork | null
  private height: ((x: number, z: number) => number) | null
  private autoUpdate: boolean
  private contactShadow: boolean
  private key = ''
  private statesKey = ''
  private statesVersion = -1
  private hadHeat = true
  private last = -1
  private lastFrame = -1
  private bounds = new Sphere()

  /** Creates a fleet; anything not in `input` uses {@link DEFAULT_FLEET}. */
  constructor(input: FleetInput = {}, options: FleetOptions = {}) {
    this.settings = merge(structuredClone(DEFAULT_FLEET), input)
    this.roads = options.roads ?? null
    this.height = options.height ?? null
    this.autoUpdate = options.autoUpdate ?? false
    this.contactShadow = options.contactShadow ?? false
    this.uniforms = createVehicleUniforms()
    this.material = createVehicleMaterial(this.uniforms, options.look)
    this.fxMaterial = createFxMaterial()
    this.wakeMaterial = createWakeMaterial(this.wakeUniforms)
    this.lightPoolMaterial = createLightPoolMaterial(this.uniforms)
    this.object.name = 'vehicles'
    this.apply(true)
  }

  /** Merges `input` into the settings. Groups and seed rebuild the fleet; everything else is live. */
  set(input: FleetInput): this {
    merge(this.settings, input)
    this.apply(false, input)
    return this
  }

  /** Replaces all settings: anything not in `input` goes back to {@link DEFAULT_FLEET}. */
  reset(input: FleetInput = {}): this {
    this.settings = merge(structuredClone(DEFAULT_FLEET), input)
    this.apply(false, this.settings)
    return this
  }

  private apply(first: boolean, input: FleetInput = {}): void {
    const s = this.settings
    const key = JSON.stringify([s.seed, s.groups, s.rocket.separation.length])
    if (key !== this.key) {
      this.key = key
      this.rebuild()
      this.statesKey = ''
      input = s
    } else {
      this.sim.settings = s
      if (input.waves !== undefined) this.sim.setWaves(s.waves)
      if (input.leftHand !== undefined) this.sim.setRoads(this.roads)
    }
    if (first || input.waves !== undefined) this.wakeWaves = s.waves ? createWaves(s.waves) : []
    this.uniforms.lights.value = s.lights
    this.uniforms.crumple.value = s.crumple
    // Settings states apply when they change (not on every reset), so weathering picked up in the world sticks.
    const statesKey = JSON.stringify(s.states)
    if (input.states && statesKey !== this.statesKey) {
      this.statesKey = statesKey
      this.applyStates(s.states)
    }
    for (const v of this.views) {
      v.mesh.castShadow = s.castShadow
      v.mesh.receiveShadow = s.receiveShadow
    }
    if (first) this.update(0)
  }

  private applyStates(states: Partial<MaterialStates & { heat: number }>): void {
    const { heat, ...rest } = states
    this.sim.states.setAll(rest)
    if (heat !== undefined) this.sim.heat.fill(Math.max(0, Math.min(1, heat)))
  }

  private rebuild(): void {
    this.disposeMeshes()
    const time = this.sim?.time ?? 0
    this.sim = new FleetSim(this.settings, this.roads, this.height)
    this.sim.time = time
    const sim = this.sim
    this.poses = Array.from({ length: sim.count }, () => new Matrix4())
    const byModel: number[][] = sim.models.map(() => [])
    for (let v = 0; v < sim.count; v++) byModel[sim.model[v]].push(v)
    let fxCapacity = 0,
      wakeCapacity = 0,
      lightPoolCapacity = 0
    sim.models.forEach((model, mi) => {
      const vehicles = byModel[mi]
      if (!vehicles.length) return
      fxCapacity += vehicles.length * (model.exhausts.length + (model.type === 'rocket' ? 3 : 1))
      if (model.wake > 0) wakeCapacity += vehicles.length
      if (model.domain === 'land') {
        const perVehicle = (model.hitch?.kingpin === undefined ? 1 : 0) + (model.hitch?.coupling === undefined ? 1 : 0)
        lightPoolCapacity += vehicles.length * perVehicle
      }
      model.parts.forEach((part, pi) => {
        const capacity = vehicles.length * part.mounts.length
        const geometry = toGeometry(part.mesh)
        const look = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4)
        look.setUsage(DynamicDrawUsage)
        geometry.setAttribute('vehicleLook', look)
        const states = new InstanceStates(capacity).attach(geometry, 'vehicleStates')
        const mesh = new InstancedMesh(geometry, this.material, capacity)
        mesh.instanceMatrix.setUsage(DynamicDrawUsage)
        mesh.name = `${model.type}:${model.style}:${part.name}`
        mesh.boundingSphere = this.bounds
        for (let j = 0; j < vehicles.length; j++) {
          const v = vehicles[j]
          for (let k = 0; k < part.mounts.length; k++)
            look.array.set(sim.tint.subarray(v * 3, v * 3 + 3), (j * part.mounts.length + k) * 4)
        }
        this.views.push({ mesh, model: mi, part: pi, vehicles, look, states })
        this.object.add(mesh)
      })
    })
    if (fxCapacity) {
      const cone = new CylinderGeometry(1, 1, 1, 20, 14, true).translate(0, 0.5, 0)
      const fpos = cone.attributes.position
      for (let i = 0; i < fpos.count; i++) {
        const py = Math.min(1, Math.max(0, fpos.getY(i)))
        const taper = Math.sin(py ** 0.52 * Math.PI) * (1 - 0.25 * py)
        fpos.setX(i, fpos.getX(i) * taper)
        fpos.setZ(i, fpos.getZ(i) * taper)
      }
      cone.computeVertexNormals()
      cone.setAttribute(
        'fxLook',
        new InstancedBufferAttribute(new Float32Array(fxCapacity * 4), 4).setUsage(DynamicDrawUsage)
      )
      this.fx = new InstancedMesh(cone, this.fxMaterial, fxCapacity)
      this.fx.instanceMatrix.setUsage(DynamicDrawUsage)
      this.fx.frustumCulled = false
      this.fx.renderOrder = 2
      this.fx.name = 'vehicle-fx'
      this.object.add(this.fx)
    }
    if (wakeCapacity) {
      const plane = new PlaneGeometry(1, 1, 16, 48).rotateX(-Math.PI / 2).translate(0, 0, -0.5)
      plane.setAttribute(
        'wakeLook',
        new InstancedBufferAttribute(new Float32Array(wakeCapacity * 4), 4).setUsage(DynamicDrawUsage)
      )
      this.wakes = new InstancedMesh(plane, this.wakeMaterial, wakeCapacity)
      this.wakes.instanceMatrix.setUsage(DynamicDrawUsage)
      this.wakes.frustumCulled = false
      this.wakes.renderOrder = 1
      this.wakes.name = 'vehicle-wakes'
      this.object.add(this.wakes)
    }
    if (lightPoolCapacity) {
      const pool = new PlaneGeometry(1, 1)
        .rotateX(-Math.PI / 2)
        .rotateY(Math.PI)
        .translate(0, 0, 0.5)
      pool.setAttribute(
        'beamLook',
        new InstancedBufferAttribute(new Float32Array(lightPoolCapacity * 4), 4).setUsage(DynamicDrawUsage)
      )
      this.lightPools = new InstancedMesh(pool, this.lightPoolMaterial, lightPoolCapacity)
      this.lightPools.instanceMatrix.setUsage(DynamicDrawUsage)
      this.lightPools.frustumCulled = false
      this.lightPools.renderOrder = 1
      this.lightPools.name = 'vehicle-light-pools'
      this.object.add(this.lightPools)
    }
    if (this.contactShadow) {
      for (let v = 0; v < sim.count; v++) {
        const model = sim.models[sim.model[v]]
        if (model.domain !== 'land') continue
        const decal = createContactShadowDecal({
          width: Math.max(0.55, model.size[0] * 1.15),
          depth: Math.max(0.85, model.size[2] * 1.08),
          opacity: 0.5,
          softness: 0.56,
          yOffset: 0.012
        })
        this.contactShadows.push({ mesh: decal, vehicle: v })
        this.object.add(decal)
      }
    }
    this.statesVersion = -1
    this.hadHeat = true
    if (this.autoUpdate && this.views.length) {
      const hook = this.views[0].mesh
      hook.frustumCulled = false
      hook.onBeforeRender = (renderer) => {
        const frame = (renderer as unknown as { info?: { render?: { frame?: number } } }).info?.render?.frame ?? -1
        if (frame === this.lastFrame && frame !== -1) return
        this.lastFrame = frame
        this.update()
      }
    }
  }

  /** Swaps the road network (cars on `roads` routes are re-placed). */
  setRoads(roads: RoadNetwork | null): this {
    this.roads = roads
    this.sim.setRoads(roads)
    return this
  }

  /** Number of vehicles (wagons count one each). */
  get count(): number {
    return this.sim.count
  }

  /** Simulation time, seconds. */
  get time(): number {
    return this.sim.time
  }

  /** Draw calls the fleet costs (one per part mesh, plus fx, wakes, active light pools and contact shadows). */
  get drawCalls(): number {
    return (
      this.views.length +
      (this.fx ? 1 : 0) +
      (this.wakes ? 1 : 0) +
      (this.lightPools?.visible ? 1 : 0) +
      this.contactShadows.length
    )
  }

  /** What vehicle `i` is and where it is. */
  vehicle(i: number): VehicleInfo {
    const s = this.sim,
      m = s.models[s.model[i]],
      p = s.pose
    return {
      type: m.type,
      style: m.style,
      group: s.group[i],
      position: [p[i * 8], p[i * 8 + 1], p[i * 8 + 2]],
      heading: p[i * 8 + 3],
      speed: s.speed[i],
      states: s.states.get(i),
      heat: s.heat[i]
    }
  }

  /** Sets vehicle `i` on fire (`heat` 0…1); it burns, slows to a stop and chars until it burns out or rain douses it. */
  ignite(i: number, heat = 1): this {
    this.sim.heat[i] = Math.max(this.sim.heat[i], heat)
    return this
  }

  /** Sets states of vehicle `i` (wetness, snow, burn, damage). */
  setStates(i: number, states: Partial<MaterialStates>): this {
    this.sim.states.set(i, states)
    return this
  }

  /**
   * Advances and redraws the fleet. Call once per frame.
   * @param dt Seconds since the last call (measured if omitted).
   * @param env Weather, fire and ground states to react to.
   */
  update(dt?: number, env: FleetEnvironment = {}): void {
    if (dt === undefined) {
      const now = typeof performance !== 'undefined' ? performance.now() / 1000 : 0
      dt = this.last < 0 ? 0 : Math.min(0.25, Math.max(0, now - this.last))
      this.last = now
    }
    const sim = this.sim
    sim.step(dt * this.settings.timeScale, env)
    const pose = sim.pose
    // Per-instance states and heat, only when they changed.
    const version = sim.states.attribute.version
    let heat = false
    for (let i = 0; i < sim.count && !heat; i++) heat = sim.heat[i] > 0
    const statesChanged = version !== this.statesVersion
    const heatChanged = heat || this.hadHeat
    this.statesVersion = version
    this.hadHeat = heat
    // Bounds of every vehicle, shared by every part mesh for culling.
    let minX = Infinity,
      minY = Infinity,
      minZ = Infinity,
      maxX = -Infinity,
      maxY = -Infinity,
      maxZ = -Infinity,
      reach = 0
    for (let v = 0; v < sim.count; v++) {
      // Every part and exhaust vent uses the same vehicle transform for this frame.
      if (sim.active[v]) this.vehicleMatrix(v, this.poses[v])
      const x = pose[v * 8],
        y = pose[v * 8 + 1],
        z = pose[v * 8 + 2]
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
      if (z < minZ) minZ = z
      if (z > maxZ) maxZ = z
    }
    for (const m of sim.models) reach = Math.max(reach, Math.hypot(...m.size))
    if (sim.count) {
      this.bounds.center.set((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2)
      this.bounds.radius = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) / 2 + reach
    }
    for (const view of this.views) {
      const model = sim.models[view.model]
      const part = model.parts[view.part]
      const arr = view.mesh.instanceMatrix.array as Float32Array
      const mounts = part.mounts
      for (let j = 0; j < view.vehicles.length; j++) {
        const v = view.vehicles[j],
          o = v * 8
        if (!sim.active[v]) {
          for (let k = 0; k < mounts.length; k++) ZERO.toArray(arr, (j * mounts.length + k) * 16)
          continue
        }
        const transform = this.poses[v]
        const active = model.stages ? sim.activeStage(v) : 0
        for (let k = 0; k < mounts.length; k++) {
          const mount = mounts[k]
          const slot = (j * mounts.length + k) * 16
          if (mount.stage === -1) {
            const a = sim.anchor
            _mm.compose(
              _p.set(a[v * 4], a[v * 4 + 1], a[v * 4 + 2]),
              _q.setFromAxisAngle(_up, a[v * 4 + 3]),
              _s.set(1, 1, 1)
            )
            _mm.toArray(arr, slot)
            continue
          }
          if (mount.stage !== undefined && mount.stage < active) {
            const st = sim.stageState(v, mount.stage, stage)
            if (!st || st.hidden) ZERO.toArray(arr, slot)
            else
              _mm
                .compose(_p.set(st.x, st.y, st.z), _q.setFromEuler(_e.set(st.rx, st.ry, st.rz, 'YXZ')), _s.set(1, 1, 1))
                .toArray(arr, slot)
            continue
          }
          _mm.copy(transform).multiply(_mr.makeTranslation(mount.position[0], mount.position[1], mount.position[2]))
          if (mount.rotation)
            _mm.multiply(
              _mr.makeRotationFromEuler(_e.set(mount.rotation[0], mount.rotation[1], mount.rotation[2], 'YXZ'))
            )
          if (mount.steer) _mm.multiply(_mr.makeRotationY(pose[o + 6] * mount.steer))
          if (mount.spin) {
            const a =
              mount.spin.by === 'distance'
                ? sim.travel[v] * mount.spin.rate
                : sim.time * mount.spin.rate * (0.25 + 0.75 * pose[o + 7])
            _mm.multiply(
              mount.spin.axis === 0
                ? _mr.makeRotationX(a)
                : mount.spin.axis === 1
                  ? _mr.makeRotationY(a)
                  : _mr.makeRotationZ(a)
            )
          }
          _mm.toArray(arr, slot)
        }
      }
      view.mesh.count = view.vehicles.length * mounts.length
      view.mesh.instanceMatrix.needsUpdate = true
      if (statesChanged) {
        const src = sim.states.array,
          dst = view.states.array
        for (let j = 0; j < view.vehicles.length; j++)
          for (let k = 0; k < mounts.length; k++)
            dst.set(src.subarray(view.vehicles[j] * 4, view.vehicles[j] * 4 + 4), (j * mounts.length + k) * 4)
        view.states.attribute.needsUpdate = true
      }
      if (heatChanged) {
        const look = view.look.array as Float32Array
        for (let j = 0; j < view.vehicles.length; j++)
          for (let k = 0; k < mounts.length; k++) look[(j * mounts.length + k) * 4 + 3] = sim.heat[view.vehicles[j]]
        view.look.needsUpdate = true
      }
    }
    this.updateFx()
    this.updateWakes()
    this.updateLightPools()
    this.updateContactShadows()
  }

  private vehicleMatrix(v: number, out: Matrix4): Matrix4 {
    const p = this.sim.pose,
      o = v * 8
    return out.compose(
      _p.set(p[o], p[o + 1], p[o + 2]),
      _q.setFromEuler(_e.set(p[o + 4], p[o + 3], p[o + 5], 'YXZ')),
      _s.set(1, 1, 1)
    )
  }

  private updateFx(): void {
    const fx = this.fx
    if (!fx) return
    const sim = this.sim,
      s = this.settings
    const arr = fx.instanceMatrix.array as Float32Array
    const look = fx.geometry.getAttribute('fxLook') as InstancedBufferAttribute
    const la = look.array as Float32Array
    let n = 0
    const emit = (
      px: number,
      py: number,
      pz: number,
      dir: Vector3,
      radius: number,
      length: number,
      color: [number, number, number],
      intensity: number,
      seed: number
    ) => {
      if (n >= fx.instanceMatrix.count || length <= 0.01) return
      _q.setFromUnitVectors(_up, dir)
      _mm.compose(_p.set(px, py, pz), _q, _s.set(radius, length, radius)).toArray(arr, n * 16)
      la[n * 4] = color[0] * intensity
      la[n * 4 + 1] = color[1] * intensity
      la[n * 4 + 2] = color[2] * intensity
      la[n * 4 + 3] = seed
      n++
    }
    for (let v = 0; v < sim.count; v++) {
      if (!sim.active[v]) continue
      const model = sim.models[sim.model[v]],
        o = v * 8
      if (s.exhaust && model.exhausts.length) {
        const throttle = sim.pose[o + 7]
        if (throttle > 0.01) {
          const transform = this.poses[v]
          const active = model.stages ? sim.activeStage(v) : -1
          for (const ex of model.exhausts) {
            if (ex.stage !== undefined && ex.stage !== active) continue
            _d.set(ex.position[0], ex.position[1], ex.position[2]).applyMatrix4(transform)
            const px = _d.x,
              py = _d.y,
              pz = _d.z
            _d.set(ex.direction[0], ex.direction[1], ex.direction[2]).transformDirection(transform)
            const flicker = model.stages ? 1 : 0.6 + 0.4 * throttle
            let length = ex.length * throttle * flicker
            if (model.stages) {
              // Near the pad the plume can't go through the ground: it spills sideways out of the flame trench.
              const alt = py - sim.anchor[v * 4 + 1]
              length = Math.min(length, Math.max(2, alt + ex.radius))
              const spill = (1 - alt / 80) * throttle
              if (ex.stage === 0 && spill > 0) {
                const h = sim.anchor[v * 4 + 3],
                  c = Math.cos(h),
                  sn = Math.sin(h),
                  a = sim.anchor
                for (const side of [-1, 1])
                  emit(
                    a[v * 4],
                    a[v * 4 + 1] + 1.08,
                    a[v * 4 + 2],
                    _d.set(c * side, 0.06, -sn * side).normalize(),
                    ex.radius * 1.1,
                    model.size[1] * 0.24 * spill,
                    rgb('#ff7a14'),
                    4.2,
                    v + side
                  )
              }
              _d.set(ex.direction[0], ex.direction[1], ex.direction[2]).transformDirection(transform)
            }
            emit(
              px,
              py,
              pz,
              _d,
              ex.radius * (0.8 + 0.2 * throttle),
              length,
              rgb(ex.color),
              model.stages ? 4.8 : 1.6,
              v * 0.37
            )
          }
        }
      }
      const heat = sim.heat[v]
      if (s.flames && heat > 0.02) {
        const h = model.size[1],
          w = Math.min(model.size[0], model.size[2])
        emit(
          sim.pose[o],
          sim.pose[o + 1] + h * 0.35,
          sim.pose[o + 2],
          _d.set(0, 1, 0),
          Math.min(12, w * 0.45),
          Math.min(30, h * (0.8 + 1.6 * heat)),
          FLAME,
          1.4 * heat + 0.3,
          v * 0.71
        )
      }
    }
    fx.count = n
    if (!n) return
    fx.instanceMatrix.needsUpdate = true
    look.needsUpdate = true
  }

  private updateWakes(): void {
    const wakes = this.wakes
    if (!wakes) return
    const sim = this.sim
    const waveCount = Math.min(16, this.wakeWaves.length)
    this.wakeUniforms.waveCount.value = waveCount
    const waveA = this.wakeUniforms.waveA.array as unknown as {
      set(x: number, y: number, z: number, w: number): void
    }[]
    const waveB = this.wakeUniforms.waveB.array as unknown as {
      set(x: number, y: number, z: number, w: number): void
    }[]
    for (let i = 0; i < waveCount; i++) {
      const wv = this.wakeWaves[i]
      waveA[i].set(wv.dirX, wv.dirZ, wv.k, wv.amplitude)
      waveB[i].set(wv.chop, -wv.omega * sim.time, wv.omega, 0)
    }
    const arr = wakes.instanceMatrix.array as Float32Array
    const look = wakes.geometry.getAttribute('wakeLook') as InstancedBufferAttribute
    const la = look.array as Float32Array
    let n = 0
    if (this.settings.wakes)
      for (let v = 0; v < sim.count; v++) {
        const model = sim.models[sim.model[v]],
          speed = sim.speed[v]
        if (!sim.active[v] || !model.wake || speed < 0.5 || n >= wakes.instanceMatrix.count) continue
        const o = v * 8,
          yaw = sim.pose[o + 3],
          sx = Math.sin(yaw),
          cz = Math.cos(yaw)
        const back = model.size[2] * 0.45
        const wx = sim.pose[o] - sx * back
        const wz = sim.pose[o + 2] - cz * back
        const wakeW = Math.min(model.size[0] * 1.4, model.size[0] * model.wake * (1.1 + speed * 0.08))
        const wakeL = Math.min((model.size[2] * 0.8 + speed * 6) * model.wake, 320)
        let seaBase = sim.pose[o + 1]
        let wy = sim.pose[o + 1] + 0.14
        let rx = sim.pose[o + 4]
        let rz = sim.pose[o + 5]
        if (this.wakeWaves.length) {
          const hCenter = sampleWaves(this.wakeWaves, sim.pose[o], sim.pose[o + 2], sim.time, _wave).height
          const h0 = sampleWaves(this.wakeWaves, wx, wz, sim.time, _wave).height
          const h1 = sampleWaves(this.wakeWaves, wx - sx * wakeL * 0.4, wz - cz * wakeL * 0.4, sim.time, _wave).height
          const hw = wakeW * 0.35
          const hL = sampleWaves(this.wakeWaves, wx + cz * hw, wz - sx * hw, sim.time, _wave).height
          const hR = sampleWaves(this.wakeWaves, wx - cz * hw, wz + sx * hw, sim.time, _wave).height
          seaBase = sim.pose[o + 1] - hCenter
          wy = seaBase + h0 + 0.14
          rx = Math.max(-0.45, Math.min(0.45, -Math.atan2(h0 - h1, Math.max(1, wakeL * 0.4))))
          rz = Math.max(-0.45, Math.min(0.45, Math.atan2(hL - hR, Math.max(0.5, hw * 2))))
        }
        _q.setFromEuler(_e.set(rx, yaw, rz, 'YXZ'))
        _mm.compose(_p.set(wx, wy, wz), _q, _s.set(wakeW, 1, wakeL)).toArray(arr, n * 16)
        la[n * 4] = Math.min(1, 0.45 + speed / 7)
        la[n * 4 + 1] = v * 1.3
        la[n * 4 + 2] = seaBase
        la[n * 4 + 3] = waveCount > 0 ? 1 : 0
        n++
      }
    wakes.count = n
    if (!n) return
    wakes.instanceMatrix.needsUpdate = true
    look.needsUpdate = true
  }

  private updateLightPools(): void {
    const pools = this.lightPools
    if (!pools) return
    if (this.uniforms.lights.value <= 0.001) {
      pools.count = 0
      pools.visible = false
      return
    }
    pools.visible = true
    const sim = this.sim
    const arr = pools.instanceMatrix.array as Float32Array
    const look = pools.geometry.getAttribute('beamLook') as InstancedBufferAttribute
    const la = look.array as Float32Array
    const cap = pools.instanceMatrix.count
    let n = 0
    for (let v = 0; v < sim.count && n < cap; v++) {
      if (!sim.active[v]) continue
      const model = sim.models[sim.model[v]]
      if (model.domain !== 'land') continue
      const o = v * 8
      const px = sim.pose[o],
        py = sim.pose[o + 1],
        pz = sim.pose[o + 2],
        yaw = sim.pose[o + 3],
        rx = sim.pose[o + 4],
        rz = sim.pose[o + 5]
      const isBike = model.type === 'bicycle'
      if (model.hitch?.kingpin === undefined && n < cap) {
        _q.setFromEuler(_e.set(rx, yaw, rz, 'YXZ'))
        _p.set(0, 0.045, model.size[2] * 0.48)
          .applyQuaternion(_q)
          .add(_d.set(px, py, pz))
        const w = isBike ? 1.5 : Math.max(2.8, model.size[0] * 1.9)
        const len = isBike ? 7 : Math.min(26, 13 + model.size[2] * 1.2)
        _mm.compose(_p, _q, _s.set(w, 1, len)).toArray(arr, n * 16)
        la[n * 4] = HEADLIGHT_TINT[0] * 1.25
        la[n * 4 + 1] = HEADLIGHT_TINT[1] * 1.25
        la[n * 4 + 2] = HEADLIGHT_TINT[2] * 1.25
        la[n * 4 + 3] = isBike ? 0.25 : 1
        n++
      }
      if (model.hitch?.coupling === undefined && n < cap) {
        _q.setFromEuler(_e.set(rx, yaw, rz, 'YXZ'))
        _p.set(0, 0.042, -model.size[2] * 0.48)
          .applyQuaternion(_q)
          .add(_d.set(px, py, pz))
        _q.setFromEuler(_e.set(-rx, yaw + Math.PI, -rz, 'YXZ'))
        const w = isBike ? 1.1 : Math.max(2.6, model.size[0] * 1.55)
        const len = isBike ? 2.4 : 6.2
        _mm.compose(_p, _q, _s.set(w, 1, len)).toArray(arr, n * 16)
        la[n * 4] = TAILLIGHT_TINT[0] * 1.45
        la[n * 4 + 1] = TAILLIGHT_TINT[1] * 1.45
        la[n * 4 + 2] = TAILLIGHT_TINT[2] * 1.45
        la[n * 4 + 3] = 0
        n++
      }
    }
    pools.count = n
    if (!n) return
    pools.instanceMatrix.needsUpdate = true
    look.needsUpdate = true
  }

  private updateContactShadows(): void {
    if (!this.contactShadows.length) return
    const sim = this.sim
    for (const entry of this.contactShadows) {
      const v = entry.vehicle
      const active = !!sim.active[v]
      entry.mesh.visible = active
      if (!active) continue
      const o = v * 8
      entry.mesh.position.set(sim.pose[o], sim.pose[o + 1] + 0.012, sim.pose[o + 2])
      entry.mesh.rotation.set(sim.pose[o + 4], sim.pose[o + 3], sim.pose[o + 5], 'YXZ')
    }
  }

  private disposeMeshes(): void {
    for (const v of this.views) {
      v.mesh.geometry.dispose()
      v.mesh.dispose()
      this.object.remove(v.mesh)
    }
    this.views = []
    for (const m of [this.fx, this.wakes, this.lightPools])
      if (m) {
        m.geometry.dispose()
        m.dispose()
        this.object.remove(m)
      }
    this.fx = this.wakes = this.lightPools = null
    for (const c of this.contactShadows) {
      c.mesh.geometry.dispose()
      const mats = Array.isArray(c.mesh.material) ? c.mesh.material : [c.mesh.material]
      for (const mat of mats) mat.dispose()
      this.object.remove(c.mesh)
    }
    this.contactShadows = []
  }

  /** Frees GPU resources. */
  dispose(): void {
    this.disposeMeshes()
    this.material.dispose()
    this.fxMaterial.dispose()
    this.wakeMaterial.dispose()
    this.lightPoolMaterial.dispose()
  }
}

const FLAME = rgb('#ff6a1a')

/** Settings of a single {@link Vehicle}. Plain JSON. */
export interface VehicleSettings {
  /** Type. */
  type: VehicleType
  /** Seed: drives proportions, style and details. */
  seed: number | string
  /** Type parameters. */
  params: VehicleParams
  /** Speed its parts animate at (wheels, fans), m/s; it stays in place. */
  speed: number
  /** Body paint (`#rrggbb`), or '' for a seeded palette colour. */
  tint: string
  /** Heading, radians. */
  heading: number
  /** Rockets: launch (and relaunch every `period` seconds) instead of standing on the pad. */
  launch: boolean
  /** Launch period, seconds. */
  period: number
  /** Headlights and lit windows, 0…1. */
  lights: number
  /** Dent depth at full damage, metres. */
  crumple: number
  /** Wetness, snow, burn, damage and `heat` (on fire). */
  states: MaterialStates & { heat: number }
}

/** A {@link VehicleSettings} of one known kind: its parameters are typed from that kind's definitions. */
export type VehicleSettingsOf<K extends VehicleType> = Omit<VehicleSettings, 'type' | 'params'> & {
  type: K
  params: VehicleParamsOf<K>
}

/** Default {@link VehicleSettings}. */
export const DEFAULT_VEHICLE: VehicleSettings = {
  type: 'car',
  seed: 1,
  params: {},
  speed: 0,
  tint: '',
  heading: 0,
  launch: false,
  period: 90,
  lights: 0,
  crumple: 0.12,
  states: { wetness: 0, snow: 0, burn: 0, damage: 0, heat: 0 }
}

/**
 * One procedural vehicle (hero assets, galleries, spawned props): a {@link Fleet} of one, standing at
 * its origin with wheels, fans and propellers turning at `speed`.
 *
 * @example
 * ```ts
 * const bus = new Vehicle({ type: 'car', params: { style: 'bus' }, speed: 8, seed: 3 })
 * scene.add(bus.object)
 * bus.set({ states: { snow: 0.8 } })
 * ```
 */
export class Vehicle {
  /** The fleet behind it. */
  readonly fleet: Fleet
  /** Resolved settings. */
  settings: VehicleSettings

  /** Creates a vehicle; anything not in `input` uses {@link DEFAULT_VEHICLE}. */
  constructor(input: Partial<VehicleSettings> = {}, options: Omit<FleetOptions, 'roads'> = {}) {
    this.settings = merge(structuredClone(DEFAULT_VEHICLE), input)
    this.fleet = new Fleet(this.fleetInput(), options)
  }

  /** Add this to your scene. */
  get object(): Object3D {
    return this.fleet.object
  }

  private fleetInput(): FleetInput {
    const s = this.settings
    const rocketPad = s.type === 'rocket' && s.launch
    return {
      seed: s.seed,
      lights: s.lights,
      crumple: s.crumple,
      states: s.states,
      groups: [
        {
          type: s.type,
          count: 1,
          params: s.params,
          variants: 1,
          tint: s.tint,
          speed: [s.speed, s.speed],
          route: rocketPad
            ? { kind: 'pad', position: [0, 0, 0], heading: s.heading, period: s.period, countdown: 5 }
            : { kind: 'static', position: [0, 0, 0], heading: s.heading }
        }
      ]
    }
  }

  /** Merges `input` into the settings. */
  set(input: Partial<VehicleSettings>): this {
    merge(this.settings, input)
    this.fleet.set(this.fleetInput())
    return this
  }

  /** Replaces all settings (missing ones go back to {@link DEFAULT_VEHICLE}). */
  reset(input: Partial<VehicleSettings> = {}): this {
    this.settings = merge(structuredClone(DEFAULT_VEHICLE), input)
    this.fleet.set(this.fleetInput())
    return this
  }

  /** Animates it. Call once per frame (seconds since the last call; measured if omitted). */
  update(dt?: number, env?: FleetEnvironment): void {
    this.fleet.update(dt, env)
  }

  /** Frees GPU resources. */
  dispose(): void {
    this.fleet.dispose()
  }
}
