import {
  ClampToEdgeWrapping,
  Color,
  DataTexture,
  DoubleSide,
  Group,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  MeshBasicNodeMaterial,
  NoColorSpace,
  PlaneGeometry,
  RGBAFormat,
  RepeatWrapping,
  SphereGeometry,
  Vector3,
  type Camera,
  type Node
} from 'three/webgpu'
import {
  abs,
  asin,
  atan,
  cameraPosition,
  clamp,
  dFdx,
  dFdy,
  dot,
  float,
  fract,
  length,
  log2,
  max,
  mix,
  mx_fractal_noise_float,
  mx_noise_float,
  normalize,
  positionWorld,
  pow,
  select,
  smoothstep,
  texture,
  uniform,
  vec2,
  vec3
} from 'three/tsl'
import { fbm, seedOf, smoothstep as smoothstepCpu, type SurfaceKind } from 'threejs-biomes'
import { merge, resolve } from 'threejs-heightfield'
import type { Weather } from './weather.ts'

/** Cloud layer settings (plain JSON). */
export interface WeatherCloudOptions {
  /** Turn the cloud layer on or off. */
  enabled: boolean
  /** Surface geometry (`'auto'` reads `weather.world.options.surface`, or `'sphere'` / `'plane'`). */
  surface: SurfaceKind | 'auto'
  /** Planet radius for spherical clouds, metres (reads `world.options.radius` when `'auto'`). */
  radius: number
  /** Cloud deck altitude above the surface, metres. */
  altitude: number
  /** Global coverage shift (`−0.5 … +0.5`). */
  coverage: number
  /** Cloud opacity (`0 … 1`). */
  opacity: number
  /** Longitudinal drift multiplier relative to `weather.options.fronts.speed`. */
  driftSpeed: number
  /** Procedural fine cloud detail strength (`0 … 1`). */
  detail: number
  /** Sunlit cloud top tint (`#rrggbb`). */
  tint: string
  /** Shadowed cloud underside tint (`#rrggbb`). */
  undersideTint: string
  /** Storm anvil underside tint (`#rrggbb`). */
  stormTint: string
  /** Forward-scatter silver-lining intensity (`0 … 2`). */
  silverLining: number
  /** Equirectangular cloud map width (spheres). */
  mapWidth: number
  /** Equirectangular cloud map height (spheres). */
  mapHeight: number
}

/** Partial settings for {@link WeatherClouds}. */
export type WeatherCloudInput = Partial<WeatherCloudOptions>

/** Default spherical/planar cloud settings. */
export const DEFAULT_WEATHER_CLOUDS: WeatherCloudOptions = {
  enabled: true,
  surface: 'auto',
  radius: 60_000,
  altitude: 1800,
  coverage: -0.12,
  opacity: 0.85,
  driftSpeed: 1,
  detail: 1,
  tint: '#fffdf8',
  undersideTint: '#485b74',
  stormTint: '#253145',
  silverLining: 0.55,
  mapWidth: 1024,
  mapHeight: 512
}

/** Construction config for {@link WeatherClouds}. */
export interface WeatherCloudsConfig extends WeatherCloudInput {
  /** Weather system driving cloud patterns and drift. */
  weather: Weather
  /** Active camera (positions planar cloud canopy and drives near-deck fade). */
  camera: Camera
  /** Simulation time used for initial map bake, seconds (default `0`). */
  time?: number
  /** Pre-baked equirectangular cloud bytes (used by {@link WeatherClouds.create}). */
  cloudData?: Uint8ClampedArray<ArrayBuffer>
}

const _cam = new Vector3()

/**
 * Bakes an equirectangular cloud map (`flipY = false`, matching `bakePlanetMaps` and `night-lights`)
 * from a {@link Weather} instance at `time` seconds:
 * - `R`: cloud optical density (`0…1`)
 * - `G`: cumulus/anvil top height ridge (`0…1`)
 * - `B`: convective storm cell mask (`0…1`)
 * - `A`: coverage alpha (`0…1`)
 */
interface CloudBakeContext {
  readonly weather: Weather
  readonly time: number
  readonly width: number
  readonly height: number
  readonly coverageBias: number
  readonly out: Uint8ClampedArray<ArrayBuffer>
  readonly R: number
  readonly seed: number
  readonly cw: number
  readonly ch: number
  readonly cMoist: Float32Array
  readonly cTemp: Float32Array
}

function createCloudBakeContext(
  weather: Weather,
  time = 0,
  options: { width?: number; height?: number; coverage?: number } = {}
): CloudBakeContext {
  const width = Math.max(32, Math.round(options.width ?? 1024))
  const height = Math.max(16, Math.round(options.height ?? 512))
  const coverageBias = options.coverage ?? 0
  const out = new Uint8ClampedArray(width * height * 4)

  const world = weather.world
  const R = Math.max(100, world?.options.radius ?? 60_000)
  const seed = seedOf(weather.options.seed) ^ 0x51a7e

  // Sample world climate on a coarse spherical grid first so baking 512K cloud texels runs fast.
  const cw = Math.min(192, width)
  const ch = Math.min(96, height)
  const cMoist = new Float32Array(cw * ch)
  const cTemp = new Float32Array(cw * ch)
  for (let j = 0; j < ch; j++) {
    const lat = ((j + 0.5) / ch - 0.5) * Math.PI
    const cl = Math.cos(lat)
    const sl = Math.sin(lat)
    for (let i = 0; i < cw; i++) {
      const lon = ((i + 0.5) / cw - 0.5) * 2 * Math.PI
      const pt = weather.climateAtPoint(cl * Math.sin(lon) * R, sl * R, cl * Math.cos(lon) * R)
      cMoist[j * cw + i] = pt.moisture
      cTemp[j * cw + i] = pt.temperature
    }
  }

  return { weather, time, width, height, coverageBias, out, R, seed, cw, ch, cMoist, cTemp }
}

function bakeCloudMapRows(ctx: CloudBakeContext, jStart: number, jEnd: number): void {
  const { weather, time, width, height, coverageBias, out, R, seed, cw, ch, cMoist, cTemp } = ctx
  const sampleBilinear = (arr: Float32Array, u: number, v: number) => {
    const x = (((u % 1) + 1) % 1) * cw - 0.5
    const y = Math.max(0, Math.min(ch - 1.001, v * ch - 0.5))
    const i0 = ((Math.floor(x) % cw) + cw) % cw
    const i1 = (i0 + 1) % cw
    const j0 = Math.max(0, Math.floor(y))
    const j1 = Math.min(ch - 1, j0 + 1)
    const fx = x - Math.floor(x)
    const fy = y - j0
    const a = arr[j0 * cw + i0] * (1 - fx) + arr[j0 * cw + i1] * fx
    const b = arr[j1 * cw + i0] * (1 - fx) + arr[j1 * cw + i1] * fx
    return a * (1 - fy) + b * fy
  }

  const fronts = weather.options.fronts
  const evolve = time / Math.max(1, fronts.evolution)
  const stormEnabled = weather.options.storms.enabled && weather.options.storms.chance > 0
  const minStormTemp = weather.options.storms.minTemperature

  const macroOpts = { frequency: 2.4, octaves: 4, lacunarity: 2.1, gain: 0.52 }
  const curlOpts = { frequency: 3.1, octaves: 2, lacunarity: 2.0, gain: 0.5 }
  const wispOpts = { frequency: 9.5, octaves: 4, lacunarity: 2.2, gain: 0.54 }

  for (let j = jStart; j < jEnd; j++) {
    const v = (j + 0.5) / height
    const lat = (v - 0.5) * Math.PI
    const cl = Math.cos(lat)
    const sl = Math.sin(lat)
    const absLat = Math.abs(lat)

    // Atmospheric circulation cloud belts: ITCZ, arid subtropics (~28 deg), mid-lat cyclones (~50 deg).
    const itcz = Math.exp(-((absLat / 0.23) ** 2)) * 0.24
    const subtropic = Math.exp(-(((absLat - 0.48) / 0.2) ** 2)) * 0.23
    const stormTrack = Math.exp(-(((absLat - 0.86) / 0.25) ** 2)) * 0.25
    const beltBias = itcz - subtropic + stormTrack
    const zonalShift = ((time * fronts.speed) / R) * (0.65 - 0.85 * Math.cos(lat * 2))
    const cz = Math.cos(zonalShift)
    const sz = Math.sin(zonalShift)

    for (let i = 0; i < width; i++) {
      const u = (i + 0.5) / width
      const lon = (u - 0.5) * 2 * Math.PI
      const nx0 = cl * Math.sin(lon)
      const ny0 = sl
      const nz0 = cl * Math.cos(lon)

      const nx = nx0 * cz + nz0 * sz
      const ny = ny0
      const nz = -nx0 * sz + nz0 * cz

      const moist = sampleBilinear(cMoist, u, v)
      const temp = sampleBilinear(cTemp, u, v) + weather.options.temperatureOffset

      // Two-stage curl/swirl advection creates realistic comma-shaped cyclones and stretched cirrus bands.
      const qx = fbm(seed + 11, nx, ny + evolve * 0.15, nz, curlOpts)
      const qy = fbm(seed + 12, nz + 3.1, ny, nx - evolve * 0.15, curlOpts)
      const qz = fbm(seed + 13, ny - 1.7, nz, nx + evolve * 0.12, curlOpts)
      const sx = nx + qx * 0.34
      const sy = ny + qy * 0.22
      const sz2 = nz + qz * 0.34

      const synoptic = fbm(seed + 1, sx, sy + evolve * 0.08, sz2, macroOpts)
      const wisp = fbm(seed + 2, nx * 1.4 + qx * 0.55, ny * 0.9, nz * 1.4 + qz * 0.55, wispOpts)

      const field =
        0.48 +
        synoptic * 1.15 +
        wisp * 0.52 +
        fronts.coverage * 0.45 +
        coverageBias +
        fronts.climate * ((moist - 0.45) * 0.48 + beltBias)

      const density = smoothstepCpu(0.46, 0.96, field)
      const softVeil = smoothstepCpu(0.32, 0.72, field) * 0.45
      const cover = Math.min(1, Math.max(density, softVeil))

      // Thick cumulus towers & convective storm anvils peak inside dense warm humid cores.
      const crest = smoothstepCpu(0.55, 0.95, density * 0.85 + Math.max(0, wisp) * 0.65)
      const storm = stormEnabled
        ? smoothstepCpu(0.76, 0.98, field) *
          smoothstepCpu(minStormTemp, minStormTemp + 14, temp) *
          smoothstepCpu(0.25, 0.7, moist)
        : 0

      const p = (j * width + i) * 4
      out[p] = Math.round(cover * 255)
      out[p + 1] = Math.round(crest * 255)
      out[p + 2] = Math.round(storm * 255)
      out[p + 3] = Math.round(cover * 255)
    }
  }
}

export function bakeCloudMap(
  weather: Weather,
  time = 0,
  options: { width?: number; height?: number; coverage?: number } = {}
): Uint8ClampedArray<ArrayBuffer> {
  const ctx = createCloudBakeContext(weather, time, options)
  bakeCloudMapRows(ctx, 0, ctx.height)
  return ctx.out
}

/** Asynchronous time-sliced variant of {@link bakeCloudMap} yielding every `budgetMs` (`12 ms`). */
export async function bakeCloudMapAsync(
  weather: Weather,
  time = 0,
  options: {
    width?: number
    height?: number
    coverage?: number
    budgetMs?: number
    onProgress?: (fraction: number, detail: string) => void
  } = {}
): Promise<Uint8ClampedArray<ArrayBuffer>> {
  const ctx = createCloudBakeContext(weather, time, options)
  const budgetMs = Math.max(4, options.budgetMs ?? 12)
  const H = ctx.height
  let sliceStart = performance.now()
  for (let j = 0; j < H; j += 8) {
    const jEnd = Math.min(H, j + 8)
    bakeCloudMapRows(ctx, j, jEnd)
    if (performance.now() - sliceStart >= budgetMs && jEnd < H) {
      options.onProgress?.(jEnd / H, `Baking global cloud map (${Math.round((jEnd / H) * 100)}%)…`)
      if (typeof setTimeout === 'function') await new Promise<void>((resolve) => setTimeout(resolve, 0))
      sliceStart = performance.now()
    }
  }
  options.onProgress?.(1, 'Cloud map ready…')
  return ctx.out
}

/** Wraps cloud bytes from {@link bakeCloudMap} into a mipmapped `DataTexture`. */
export function createCloudTexture(data: Uint8ClampedArray<ArrayBuffer>, width = 1024, height = 512): DataTexture {
  const tex = new DataTexture(data, width, height, RGBAFormat)
  tex.colorSpace = NoColorSpace
  tex.wrapS = RepeatWrapping
  tex.wrapT = ClampToEdgeWrapping
  tex.minFilter = LinearMipmapLinearFilter
  tex.magFilter = LinearFilter
  tex.generateMipmaps = true
  tex.flipY = false
  tex.needsUpdate = true
  return tex
}

/**
 * Volumetric-look cloud layer driven by {@link Weather} for both spherical planets and flat worlds.
 * Renders from space orbit and the ground alike, casts synchronized shadows onto `WorldTerrain` via
 * `cloudMap` + `driftOffset`, and lights up underneath lightning flashes.
 */
export class WeatherClouds {
  /** Add this group to the scene. */
  readonly object = new Group()
  /** Resolved settings. */
  options!: WeatherCloudOptions
  /** Equirectangular cloud map texture (`R = density, G = thickness, B = storm`). */
  readonly cloudMap: DataTexture
  /** Underlying pixel buffer for `cloudMap`. */
  readonly cloudData: Uint8ClampedArray<ArrayBuffer>
  /** Weather system driving the layer. */
  weather: Weather
  /** Camera for proximity fading and planar canopy tracking. */
  camera: Camera
  /** Current longitudinal drift in radians (for spherical terrain shadow alignment). */
  driftOffset = 0

  /** Live TSL uniforms. */
  readonly uniforms = {
    planetCenter: uniform(new Vector3(0, 0, 0)),
    planetRadius: uniform(60_000),
    altitude: uniform(1800),
    sunDirection: uniform(new Vector3(0.6, 0.55, 0.35).normalize()),
    coverage: uniform(0),
    opacity: uniform(0.92),
    detail: uniform(1),
    tint: uniform(new Color('#fffdf8')),
    undersideTint: uniform(new Color('#485b74')),
    stormTint: uniform(new Color('#253145')),
    silverLining: uniform(0.55),
    lightningFlash: uniform(0),
    driftOffset: uniform(0),
    mapWidth: uniform(1024),
    time: uniform(0),
    windOffset: uniform(new Vector3()),
    isSphere: uniform(1),
    cloudMap: texture(new DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, RGBAFormat))
  }

  private origin: [number, number, number] = [0, 0, 0]
  private sphereMesh: Mesh<SphereGeometry, MeshBasicNodeMaterial>
  private planeMesh: Mesh<PlaneGeometry, MeshBasicNodeMaterial>
  private surfaceKind: SurfaceKind = 'sphere'

  /** Asynchronous constructor that bakes cloud textures in short main-thread slices with progress updates. */
  static async create(
    config: WeatherCloudsConfig & { budgetMs?: number; onProgress?: (fraction: number, detail: string) => void }
  ): Promise<WeatherClouds> {
    const { weather, time = 0, budgetMs, onProgress, ...input } = config
    const resolved = resolve(DEFAULT_WEATHER_CLOUDS, input)
    const w = Math.max(32, Math.round(resolved.mapWidth))
    const h = Math.max(16, Math.round(resolved.mapHeight))
    const cloudData =
      input.cloudData ??
      (await bakeCloudMapAsync(weather, time, {
        width: w,
        height: h,
        coverage: resolved.coverage,
        budgetMs,
        onProgress
      }))
    return new WeatherClouds({ ...input, weather, camera: config.camera, time, cloudData })
  }

  constructor({ weather, camera, time = 0, cloudData, ...input }: WeatherCloudsConfig) {
    this.weather = weather
    this.camera = camera
    this.options = resolve(DEFAULT_WEATHER_CLOUDS, input)
    this.object.name = 'WeatherClouds'

    const w = Math.max(32, Math.round(this.options.mapWidth))
    const h = Math.max(16, Math.round(this.options.mapHeight))
    this.cloudData = cloudData ?? bakeCloudMap(weather, time, { width: w, height: h, coverage: this.options.coverage })
    this.cloudMap = createCloudTexture(this.cloudData, w, h)
    this.uniforms.cloudMap.value = this.cloudMap
    this.uniforms.mapWidth.value = w

    const mat = this.createMaterial()
    this.sphereMesh = new Mesh(new SphereGeometry(1, 128, 96), mat)
    this.sphereMesh.name = 'WeatherCloudsSphere'
    this.sphereMesh.frustumCulled = false
    this.sphereMesh.renderOrder = 2

    const planeGeo = new PlaneGeometry(36_000, 36_000, 48, 48)
    planeGeo.rotateX(-Math.PI / 2)
    // Gentle horizon curvature drop so overhead plane clouds meet atmospheric haze seamlessly.
    const pos = planeGeo.attributes.position
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i)
      const pz = pos.getZ(i)
      pos.setY(i, -(px * px + pz * pz) / 140_000)
    }
    this.planeMesh = new Mesh(planeGeo, mat)
    this.planeMesh.name = 'WeatherCloudsPlane'
    this.planeMesh.frustumCulled = false
    this.planeMesh.renderOrder = 2

    this.object.add(this.sphereMesh, this.planeMesh)
    this.apply()
  }

  /** Merges settings and updates geometry/uniforms immediately. */
  set(input: WeatherCloudInput): this {
    this.options = merge(this.options, input)
    return this.apply()
  }

  /** Replaces all settings with defaults + `input`. */
  reset(input: WeatherCloudInput = {}): this {
    this.options = resolve(DEFAULT_WEATHER_CLOUDS, input)
    return this.apply()
  }

  /** Sets the floating origin (`[x, y, z]`) so the cloud shell aligns with `WorldTerrain`. */
  setOrigin(origin: readonly number[]): this {
    this.origin = [origin[0], origin[1] ?? 0, origin[2] ?? 0]
    this.syncPlacement()
    return this
  }

  /** Sets the unit direction toward the sun (`[x, y, z]` or `Vector3`). */
  setSunDirection(dir: Vector3 | readonly [number, number, number]): this {
    if (Array.isArray(dir)) this.uniforms.sunDirection.value.set(dir[0], dir[1], dir[2]).normalize()
    else this.uniforms.sunDirection.value.copy(dir as Vector3).normalize()
    return this
  }

  /** Sets instantaneous storm cloud illumination from lightning (`0…1+`). */
  setLightningFlash(flash: number): this {
    this.uniforms.lightningFlash.value = Math.max(0, flash)
    return this
  }

  /** Re-bakes `cloudMap` for the current `weather` options at `time` seconds. */
  rebake(time = 0): this {
    const w = this.cloudMap.image.width
    const h = this.cloudMap.image.height
    const baked = bakeCloudMap(this.weather, time, { width: w, height: h, coverage: this.options.coverage })
    this.cloudData.set(baked)
    this.cloudMap.needsUpdate = true
    return this
  }

  /** Animates cloud drift and aligns the layer with the camera/origin for `time` seconds. */
  update(time: number): void {
    const u = this.uniforms
    const o = this.options
    u.time.value = time
    if (!o.enabled) {
      this.object.visible = false
      return
    }
    this.object.visible = true

    if (this.surfaceKind === 'sphere') {
      const R = Math.max(100, this.resolvedRadius())
      this.driftOffset = (time * this.weather.options.fronts.speed * o.driftSpeed) / (R * 2.5)
      u.driftOffset.value = this.driftOffset
      this.syncPlacement()
    } else {
      const [wx, wz] = this.weather.prevailing
      const speed = this.weather.options.fronts.speed * o.driftSpeed
      u.windOffset.value.set(wx * speed * time, 0, wz * speed * time)
      this.camera.getWorldPosition(_cam)
      this.planeMesh.position.set(_cam.x, o.altitude - this.origin[1], _cam.z)
    }
  }

  dispose(): void {
    this.sphereMesh.geometry.dispose()
    this.planeMesh.geometry.dispose()
    ;(this.sphereMesh.material as MeshBasicNodeMaterial).dispose()
    this.cloudMap.dispose()
    this.object.removeFromParent()
  }

  private resolvedRadius(): number {
    return this.weather.world?.options.surface === 'sphere' ? this.weather.world.options.radius : this.options.radius
  }

  private resolvedSurface(): SurfaceKind {
    if (this.options.surface !== 'auto') return this.options.surface
    return this.weather.world?.options.surface === 'sphere' ? 'sphere' : 'plane'
  }

  private syncPlacement() {
    if (this.surfaceKind === 'sphere') {
      const R = this.resolvedRadius()
      const shellR = R + this.options.altitude
      this.sphereMesh.position.set(-this.origin[0], -this.origin[1], -this.origin[2])
      this.sphereMesh.scale.setScalar(shellR)
      this.uniforms.planetCenter.value.set(-this.origin[0], -this.origin[1], -this.origin[2])
      this.uniforms.planetRadius.value = R
    }
  }

  private apply(): this {
    const o = this.options
    const u = this.uniforms
    this.surfaceKind = this.resolvedSurface()
    u.isSphere.value = this.surfaceKind === 'sphere' ? 1 : 0
    u.altitude.value = o.altitude
    u.coverage.value = o.coverage
    u.opacity.value = o.opacity
    u.detail.value = o.detail
    u.tint.value.set(o.tint)
    u.undersideTint.value.set(o.undersideTint)
    u.stormTint.value.set(o.stormTint)
    u.silverLining.value = o.silverLining

    this.object.visible = o.enabled
    this.sphereMesh.visible = o.enabled && this.surfaceKind === 'sphere'
    this.planeMesh.visible = o.enabled && this.surfaceKind === 'plane'
    this.syncPlacement()
    return this
  }

  private createMaterial(): MeshBasicNodeMaterial {
    const m = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: DoubleSide })
    m.name = 'WeatherClouds'
    const u = this.uniforms

    const dir = normalize(positionWorld.sub(u.planetCenter))
    const dDir = dFdx(dir).length().max(dFdy(dir).length())
    const lod = clamp(log2(max(dDir.mul(u.mapWidth).div(2 * Math.PI), 1e-4)), 0, 8)
    const driftU = fract(u.driftOffset.div(2 * Math.PI))

    const equirect = (v: Node<'vec3'>) => {
      const horiz = abs(v.x).add(abs(v.z))
      const lon = select(horiz.greaterThan(1e-6), atan(v.x, v.z), float(0))
      return vec2(
        fract(
          lon
            .div(2 * Math.PI)
            .add(0.5)
            .sub(driftU)
        ),
        asin(clamp(v.y, -1, 1))
          .div(Math.PI)
          .add(0.5)
      )
    }

    const uvSphere = equirect(dir)
    const tex = u.cloudMap.sample(uvSphere).level(lod)

    // Fine live procedural wisps keep clouds sharp down to aircraft/ground close-ups.
    const wisp = mx_fractal_noise_float(dir.mul(42).add(vec3(u.time.mul(0.015), 0, 0)), 3, 2.2, 0.55)
    const puff = mx_noise_float(dir.mul(18).sub(vec3(0, u.time.mul(0.01), 0)))

    // Planar clouds (used when surface === 'plane'): horizontal XZ advected multi-octave cumulus
    // with domain warp and horizontal sun-direction self-shadowing (no north-pole equirectangular pinch).
    const planeXZ = positionWorld.xz.add(u.windOffset.xz).mul(0.00024)
    const planeT = u.time.mul(0.004)
    const planeWarp = vec2(
      mx_noise_float(vec3(planeXZ.x.mul(1.3), planeT, planeXZ.y.mul(1.3))),
      mx_noise_float(vec3(planeXZ.x.mul(1.3).add(7.3), planeT, planeXZ.y.mul(1.3).sub(4.1)))
    ).mul(0.32)
    const pCloud = planeXZ.add(planeWarp)
    const evalPlaneCloud = (p2: Node<'vec2'>) => {
      const macro = mx_fractal_noise_float(vec3(p2.x, planeT, p2.y), 4, 2.05, 0.52)
      const detail = mx_noise_float(vec3(p2.x.mul(3.2).add(3.1), planeT.mul(1.4), p2.y.mul(3.2).sub(1.9)))
      return smoothstep(0.06, 0.68, macro.add(detail.mul(0.24)).add(u.coverage))
    }
    const planeDensity = evalPlaneCloud(pCloud)
    const planeSunSample = evalPlaneCloud(pCloud.add(u.sunDirection.xz.mul(0.14)))
    const planeThickness = smoothstep(0.08, 0.82, planeDensity)
    const planeSelfShadow = clamp(float(1).sub(max(planeSunSample.sub(planeDensity).add(0.14), 0).mul(1.15)), 0.48, 1)
    const planeDistFade = smoothstep(17_500, 4_500, length(positionWorld.xz.sub(cameraPosition.xz)))

    const sphereDensity = clamp(
      tex.r.add(wisp.mul(tex.r).mul(0.24).mul(u.detail)).add(puff.mul(0.08).mul(u.detail).mul(tex.r)),
      0,
      1
    )
    const rawDensity = u.isSphere.greaterThan(0.5).select(sphereDensity, planeDensity)

    // Self-shadowing parallax step along the tangent sun vector reveals crisp 3D cumulus puffs.
    const ndotlSphere = dot(dir, u.sunDirection)
    const tangentSun = u.sunDirection.sub(dir.mul(ndotlSphere))
    const shadowTex = u.cloudMap.sample(equirect(normalize(dir.add(tangentSun.mul(0.009))))).level(lod)
    const selfShadow = clamp(float(1).sub(max(shadowTex.g.sub(tex.g).add(0.18), 0).mul(1.25)), 0.35, 1)

    const ndotl = u.isSphere.greaterThan(0.5).select(ndotlSphere, u.sunDirection.y)
    const dayFactor = smoothstep(-0.04, 0.16, ndotl)
    const twilightBand = smoothstep(-0.1, 0.0, ndotl).mul(smoothstep(0.02, 0.22, ndotl).oneMinus())

    const cloudThickness = u.isSphere.greaterThan(0.5).select(tex.g, planeThickness)
    const cloudSelfShadow = u.isSphere.greaterThan(0.5).select(selfShadow, planeSelfShadow)
    const cloudStorm = u.isSphere.greaterThan(0.5).select(tex.b, float(0))
    const baseLit = mix(u.undersideTint, u.tint, cloudThickness.mul(0.55).add(0.45).mul(cloudSelfShadow))
    const sunlit = mix(baseLit, u.stormTint, cloudStorm.mul(0.65))
    const twilightTint = vec3(1.0, 0.52, 0.26)
    const dayColor = mix(sunlit, twilightTint.mul(1.15), twilightBand.mul(0.62))

    // Mie forward-scatter silver lining around edges near the sun direction.
    const viewDir = normalize(positionWorld.sub(cameraPosition))
    const sunAlign = max(dot(viewDir, u.sunDirection), 0)
    const silver = pow(sunAlign, 7)
      .mul(u.silverLining)
      .mul(smoothstep(0.95, 0.25, rawDensity))

    // Night clouds dim deeply so city lights show cleanly while storm tops catch lightning flashes.
    const nightBase = vec3(0.0008, 0.0014, 0.003)
    const flashBoost = vec3(0.75, 0.85, 1.0).mul(u.lightningFlash).mul(cloudStorm.mul(0.85).add(0.15)).mul(1.9)
    const finalColor = mix(nightBase, dayColor, dayFactor).add(u.tint.mul(silver).mul(dayFactor)).add(flashBoost)

    // Fade gently if the camera passes directly through the cloud layer altitude on a sphere.
    const camAlt = distanceToLayerFade(u.planetCenter, u.planetRadius, u.altitude)
    const alpha = rawDensity.mul(u.opacity).mul(u.isSphere.greaterThan(0.5).select(camAlt, planeDistFade)).clamp(0, 1)

    m.colorNode = finalColor
    m.opacityNode = alpha
    return m
  }
}

function distanceToLayerFade(
  planetCenter: Node<'vec3'>,
  planetRadius: Node<'float'>,
  altitude: Node<'float'>
): Node<'float'> {
  const camAlt = length(cameraPosition.sub(planetCenter)).sub(planetRadius)
  const delta = camAlt.sub(altitude).abs()
  return smoothstep(40, 320, delta)
}
