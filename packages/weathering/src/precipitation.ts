import {
  BackSide,
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  Mesh,
  MeshBasicNodeMaterial,
  Sphere,
  Vector3,
  type Camera,
  type InstancedBufferAttribute,
  type InstancedBufferGeometry,
  type Node
} from 'three/webgpu'
import {
  abs,
  attribute,
  clamp,
  cos,
  float,
  floor,
  instancedBufferAttribute,
  length,
  max,
  mix,
  mx_noise_float,
  normalize,
  positionGeometry,
  sin,
  smoothstep,
  uniform,
  uv,
  varying,
  vec2,
  vec3
} from 'three/tsl'
import { hash01, seedOf } from 'threejs-biomes'
import { createWeatherSample, type Weather, type WeatherSample } from './weather.ts'
import { axisBillboard, createQuadInstances, sphereBillboard } from './particles.ts'
import { merge, resolve } from 'threejs-heightfield'
import { mod } from './util.ts'

/** Rain streaks. */
export interface RainLook {
  /** Fall speed, m/s (raindrops ≈ 6–9). */
  speed: number
  /** Streak width, metres. */
  width: number
  /** Motion-blur time: streak length = speed × shutter, seconds. */
  shutter: number
  /** Colour (`#rrggbb`). */
  color: string
  /** Opacity. */
  opacity: number
}

/** Snowflakes. */
export interface SnowLook {
  /** Fall speed, m/s (snow ≈ 1). */
  speed: number
  /** Flake size, metres. */
  size: number
  /** Side-to-side flutter, metres. */
  flutter: number
  /** Colour (`#rrggbb`). */
  color: string
  /** Opacity. */
  opacity: number
}

/** Splash rings where rain hits the ground (needs a ground height function). */
export interface SplashLook {
  /** Turn splashes on or off. */
  enabled: boolean
  /** Splashes alive at full rain. */
  count: number
  /** Radius around the camera with splashes, metres. */
  radius: number
  /** Ring size, metres. */
  size: number
  /** Life of one splash, seconds. */
  lifetime: number
  /** Opacity. */
  opacity: number
}

/** Every precipitation setting. Plain JSON. */
export interface PrecipitationOptions {
  /** Seed for particle placement. */
  seed: number | string
  /** Half-width of the particle box around the camera, metres. */
  radius: number
  /** Height of the particle box, metres. */
  height: number
  /** Raindrops at full rain. */
  maxRain: number
  /** Snowflakes at full snow. */
  maxSnow: number
  /** Precipitation rate (mm/h) that shows every particle. */
  heavyRate: number
  /** Rain look. */
  rain: RainLook
  /** Snow look. */
  snow: SnowLook
  /** Splash look. */
  splashes: SplashLook
  /**
   * Fixed conditions instead of the weather (demos, cutscenes): rate in mm/h, snow share 0…1 and wind
   * `[x, z]` m/s. `null` reads the weather at the camera.
   */
  override: PrecipitationOverride | null
}

/** Fixed precipitation conditions (see {@link PrecipitationOptions.override}). */
export interface PrecipitationOverride {
  /** Rate, mm/h. */
  precipitation: number
  /** Snow share 0 (rain) … 1 (snow). */
  snowFraction: number
  /** Wind `[x, z]`, m/s. */
  wind: [number, number]
}

/** Partial settings for {@link Precipitation}. */
export type PrecipitationInput = Partial<Omit<PrecipitationOptions, 'rain' | 'snow' | 'splashes'>> & {
  /** Rain look to change. */
  rain?: Partial<RainLook>
  /** Snow look to change. */
  snow?: Partial<SnowLook>
  /** Splash look to change. */
  splashes?: Partial<SplashLook>
}

/** Default precipitation: 24k drops / 16k flakes in an 80 × 30 × 80 m box. */
export const DEFAULT_PRECIPITATION: PrecipitationOptions = {
  seed: 1,
  radius: 40,
  height: 30,
  maxRain: 24_000,
  maxSnow: 16_000,
  heavyRate: 10,
  rain: { speed: 8.5, width: 0.012, shutter: 0.06, color: '#c9d3de', opacity: 0.32 },
  snow: { speed: 1.1, size: 0.035, flutter: 0.35, color: '#ffffff', opacity: 0.9 },
  splashes: { enabled: true, count: 700, radius: 16, size: 0.22, lifetime: 0.35, opacity: 0.45 },
  override: null
}

/** Construction options for {@link Precipitation}: settings plus the objects it works with. */
export interface PrecipitationConfig extends PrecipitationInput {
  /** Weather to read (rate, rain/snow, wind). */
  weather: Weather
  /** Camera the particles surround. */
  camera: Camera
  /** Ground height `(x, z) => y` in frame coordinates for splashes. Default: the weather's world. */
  ground?: ((x: number, z: number) => number) | null
  /** Spherical planet centre in planet-centred or render coordinates (enables radial gravity/splashes). */
  planetCenter?: [number, number, number]
}

/** Seconds after which the particle animation clock wraps (keeps float32 shader maths precise). */
const PERIOD = 600

/**
 * GPU rain streaks, snowflakes and splash rings around the camera, driven by a {@link Weather}:
 * density from the precipitation rate, rain/sleet/snow from the snow fraction, slant and drift from
 * the wind. All particles of a kind are one instanced draw call, positioned entirely in the vertex
 * shader (wrapped in a box that follows the camera, so they never run out); only splashes are placed
 * on the CPU (they need the ground height).
 *
 * @example
 * ```ts
 * const rain = new Precipitation({ weather, camera })
 * scene.add(rain.object)
 * // each frame: rain.update(time)
 * ```
 */
export class Precipitation {
  /** Add this to your scene. */
  readonly object = new Group()
  /** Resolved settings. */
  options!: PrecipitationOptions
  /** Weather read at the camera on the last update. */
  readonly sample: WeatherSample = createWeatherSample()
  /** Weather to read. */
  weather: Weather
  /** Camera the particles surround. */
  camera: Camera
  /** Ground height for splashes (frame coordinates). */
  ground: ((x: number, z: number) => number) | null
  /** Shader uniforms, for advanced tweaks. */
  readonly uniforms = {
    /** Camera position, render space. */ camera: uniform(new Vector3()),
    /** Camera frame position modulo the box, so particles stay put in the world. */ anchor: uniform(new Vector3()),
    /** Accumulated wind drift modulo the box. */ drift: uniform(new Vector3()),
    /** Animation clock (time modulo 600 s). */ cycle: uniform(0),
    /** Current wind velocity (x, 0, z), m/s. */ wind: uniform(new Vector3()),
    /** Box size (2 radius, height, 2 radius). */ box: uniform(new Vector3(80, 30, 80)),
    /** Rain fall speed. */ rainSpeed: uniform(8.5),
    /** Rain width. */ rainWidth: uniform(0.012),
    /** Rain shutter. */ shutter: uniform(0.06),
    /** Rain colour. */ rainColor: uniform(new Color()),
    /** Rain opacity. */ rainOpacity: uniform(0.3),
    /** Snow fall speed. */ snowSpeed: uniform(1),
    /** Flake size. */ snowSize: uniform(0.03),
    /** Flutter. */ flutter: uniform(0.3),
    /** Snow colour. */ snowColor: uniform(new Color()),
    /** Snow opacity. */ snowOpacity: uniform(0.9),
    /** Splash size. */ splashSize: uniform(0.2),
    /** Splash opacity. */ splashOpacity: uniform(0.4),
    /** Local radial up axis (world +Y on flat worlds). */ up: uniform(new Vector3(0, 1, 0)),
    /** Local tangent east axis. */ east: uniform(new Vector3(1, 0, 0)),
    /** Local tangent south axis. */ south: uniform(new Vector3(0, 0, 1)),
    /** Ambient scene light & flash tint factor. */ lightFactor: uniform(new Color('#ffffff')),
    /** Distant rain/spindrift curtain opacity scalar (0…1). */ curtainIntensity: uniform(0),
    /** Share of snow in curtains (0 = rain shafts, 1 = blowing spindrift). */ snowShare: uniform(0)
  }

  private origin: [number, number, number] = [0, 0, 0]
  private planetCenter: [number, number, number] | null = null
  private rainMesh: Mesh<InstancedBufferGeometry, MeshBasicNodeMaterial> | null = null
  private snowMesh: Mesh<InstancedBufferGeometry, MeshBasicNodeMaterial> | null = null
  private splashMesh: Mesh<InstancedBufferGeometry, MeshBasicNodeMaterial> | null = null
  private curtainMesh: Mesh<BufferGeometry, MeshBasicNodeMaterial> | null = null
  private layoutKey = ''
  private lastTime: number | null = null
  private driftX = 0
  private driftZ = 0
  private splashCycle = new Float64Array(0)
  private splashPos = new Float64Array(0)

  /** Creates precipitation; settings not given use {@link DEFAULT_PRECIPITATION}. */
  constructor({ weather, camera, ground, planetCenter, ...input }: PrecipitationConfig) {
    this.weather = weather
    this.camera = camera
    this.ground = ground !== undefined ? ground : weather.frame ? weather.frame.height : null
    if (planetCenter) this.planetCenter = [...planetCenter]
    this.object.name = 'Precipitation'
    this.reset(input)
  }

  /** Merges `input` into the settings. Counts rebuild the buffers; looks are live uniforms. */
  set(input: PrecipitationInput): this {
    this.options = merge(this.options ?? structuredClone(DEFAULT_PRECIPITATION), input)
    return this.apply()
  }

  /** Replaces all settings (anything not given goes back to defaults). */
  reset(input: PrecipitationInput = {}): this {
    this.options = resolve(DEFAULT_PRECIPITATION, input)
    return this.apply()
  }

  /** Sets the frame position at render-space zero (floating origin), `[x, y, z]`. */
  setOrigin(origin: readonly number[]): this {
    this.origin = [origin[0], origin[1] ?? 0, origin[2] ?? 0]
    return this
  }

  /** Overrides the planet centre (default: automatic when `weather.world` uses `'sphere'`). */
  setPlanet(center: readonly number[] | null): this {
    this.planetCenter = center ? [center[0], center[1] ?? 0, center[2] ?? 0] : null
    return this
  }

  /** Multiplies particle colour by scene light + lightning flash tint. */
  setLighting(color: Color | string, intensity = 1): this {
    if (typeof color === 'string') this.uniforms.lightFactor.value.set(color)
    else this.uniforms.lightFactor.value.copy(color)
    this.uniforms.lightFactor.value.multiplyScalar(Math.max(0.02, intensity))
    return this
  }

  private apply(): this {
    const o = this.options
    const u = this.uniforms
    u.box.value.set(o.radius * 2, o.height, o.radius * 2)
    u.rainSpeed.value = o.rain.speed
    u.rainWidth.value = o.rain.width
    u.shutter.value = o.rain.shutter
    u.rainColor.value.set(o.rain.color)
    u.rainOpacity.value = o.rain.opacity
    u.snowSpeed.value = o.snow.speed
    u.snowSize.value = o.snow.size
    u.flutter.value = o.snow.flutter
    u.snowColor.value.set(o.snow.color)
    u.snowOpacity.value = o.snow.opacity
    u.splashSize.value = o.splashes.size
    u.splashOpacity.value = o.splashes.opacity
    const key = JSON.stringify([o.seed, o.maxRain, o.maxSnow, o.splashes.count])
    if (key !== this.layoutKey) {
      this.layoutKey = key
      this.disposeMeshes()
      const seed = seedOf(o.seed)
      const rain = createQuadInstances(o.maxRain, seed, -0.5)
      const snow = createQuadInstances(o.maxSnow, seed + 1, -0.5)
      const splash = createQuadInstances(o.splashes.count, seed + 2, -0.5, true)
      this.rainMesh = new Mesh(rain, this.rainMaterial(rain))
      this.snowMesh = new Mesh(snow, this.snowMaterial(snow))
      this.splashMesh = new Mesh(splash, this.splashMaterial(splash))
      this.curtainMesh = new Mesh(createCurtainGeometry(), this.curtainMaterial())
      this.curtainMesh.frustumCulled = false
      this.curtainMesh.renderOrder = 9
      this.curtainMesh.visible = false
      this.object.add(this.curtainMesh)
      for (const m of [this.rainMesh, this.snowMesh, this.splashMesh]) {
        m.frustumCulled = false // always around the camera
        m.renderOrder = 10
        this.object.add(m)
      }
      this.splashCycle = new Float64Array(o.splashes.count).fill(NaN)
      this.splashPos = new Float64Array(o.splashes.count * 3)
    }
    return this
  }

  /**
   * Reads the weather at the camera at `time` seconds and animates the drops, flakes and splashes to
   * `animationTime` seconds (default `time`). Pass real seconds there when `time` is a sped-up clock (a
   * time-lapse sky): animated by it, drops jump seconds per frame and every splash respawns each frame.
   */
  update(time: number, animationTime = time): void {
    const o = this.options
    const u = this.uniforms
    const cam = this.camera.getWorldPosition(_v)
    const fx = cam.x + this.origin[0],
      fy = cam.y + this.origin[1],
      fz = cam.z + this.origin[2]
    const sphere = this.planetCenter !== null || this.weather.world?.options.surface === 'sphere'
    if (sphere) {
      const cx = this.planetCenter ? cam.x - this.planetCenter[0] : fx
      const cy = this.planetCenter ? cam.y - this.planetCenter[1] : fy
      const cz = this.planetCenter ? cam.z - this.planetCenter[2] : fz
      const len = Math.hypot(cx, cy, cz) || 1
      const ux = cx / len,
        uy = cy / len,
        uz = cz / len
      const el = Math.hypot(uz, -ux)
      const ex = el > 1e-4 ? uz / el : 1
      const ez = el > 1e-4 ? -ux / el : 0
      u.up.value.set(ux, uy, uz)
      u.east.value.set(ex, 0, ez)
      u.south.value.set(-ez * uy, ez * ux - ex * uz, ex * uy)
    } else {
      u.up.value.set(0, 1, 0)
      u.east.value.set(1, 0, 0)
      u.south.value.set(0, 0, 1)
    }
    const s = this.sample
    if (o.override) {
      s.precipitation = o.override.precipitation
      s.snowFraction = o.override.snowFraction
      s.windX = o.override.wind[0]
      s.windZ = o.override.wind[1]
    } else if (sphere) {
      this.weather.atPoint(fx, fy, fz, time, s)
    } else {
      this.weather.at(fx, fz, time, s)
    }

    // Wind drift is integrated (so gusts don't make particles jump) and kept inside the box.
    const dt = this.lastTime === null ? 0 : Math.max(-1, Math.min(1, animationTime - this.lastTime))
    this.lastTime = animationTime
    this.driftX = mod(this.driftX + s.windX * dt, o.radius * 2)
    this.driftZ = mod(this.driftZ + s.windZ * dt, o.radius * 2)
    u.drift.value.set(this.driftX, 0, this.driftZ)
    u.wind.value.set(s.windX, 0, s.windZ)
    u.camera.value.copy(cam)
    const R = this.weather.world?.options.radius ?? 60_000
    const planetLen = sphere
      ? this.planetCenter
        ? Math.hypot(cam.x - this.planetCenter[0], cam.y - this.planetCenter[1], cam.z - this.planetCenter[2])
        : Math.hypot(fx, fy, fz)
      : 0
    const radialAlt = sphere ? planetLen - R : fy
    u.anchor.value.set(
      mod(sphere ? Math.atan2(fx, fz) * R : fx, o.radius * 2),
      mod(radialAlt, o.height),
      mod(sphere ? Math.asin(Math.max(-1, Math.min(1, fy / (Math.hypot(fx, fy, fz) || 1)))) * R : fz, o.radius * 2)
    )
    u.cycle.value = mod(animationTime, PERIOD)

    // Fade precipitation out smoothly in orbital/exospheric space unless explicitly overridden.
    let spaceFade = 1
    if (sphere && !o.override && this.weather.world && radialAlt > 2400) {
      const t = Math.min(1, (radialAlt - 2400) / 1800)
      spaceFade = 1 - t * t * (3 - 2 * t)
    }
    const density = Math.min(1, Math.max(0, s.precipitation / o.heavyRate)) ** 0.7 * spaceFade
    this.rainMesh!.geometry.instanceCount = Math.round(o.maxRain * density * (1 - s.snowFraction))
    this.snowMesh!.geometry.instanceCount = Math.round(o.maxSnow * density * s.snowFraction)
    this.updateSplashes(animationTime, fx, fy, fz, sphere, density * (1 - s.snowFraction))

    const windFactor = 0.78 + 0.35 * Math.min(1, s.windSpeed / 18)
    const curtainNorm = density > 0.14 ? Math.min(1, ((density - 0.14) / 0.86) * windFactor) : 0
    const curtainIntensity = curtainNorm * curtainNorm * (3 - 2 * curtainNorm)
    u.curtainIntensity.value = curtainIntensity
    u.snowShare.value = s.snowFraction
    if (this.curtainMesh) this.curtainMesh.visible = curtainIntensity > 0.002
  }

  // Each slot replays a short splash with its own period; a new cycle puts it somewhere new.
  private updateSplashes(time: number, fx: number, fy: number, fz: number, sphere: boolean, amount: number) {
    const o = this.options.splashes
    const mesh = this.splashMesh!
    const hasSurface = sphere ? this.weather.world !== null : this.ground !== null
    const count = o.enabled && hasSurface ? Math.round(o.count * amount) : 0
    mesh.geometry.instanceCount = count
    if (!count) return
    const rand = (mesh.geometry.getAttribute('aRand') as InstancedBufferAttribute).array as Float32Array
    const data = mesh.geometry.getAttribute('aData') as InstancedBufferAttribute
    const out = data.array as Float32Array
    const seed = seedOf(this.options.seed)
    const u = this.uniforms
    const ux = u.up.value.x,
      uy = u.up.value.y,
      uz = u.up.value.z
    const ex = u.east.value.x,
      ez = u.east.value.z
    const sx = u.south.value.x,
      sy = u.south.value.y,
      sz = u.south.value.z
    const R = this.weather.world?.options.radius ?? 60_000
    for (let i = 0; i < count; i++) {
      const period = o.lifetime * (0.8 + 0.4 * rand[i * 4])
      const t = time + rand[i * 4 + 1] * period
      const cycle = Math.floor(t / period)
      if (this.splashCycle[i] !== cycle) {
        this.splashCycle[i] = cycle
        const a = hash01(i, cycle, seed, 1) * Math.PI * 2,
          r = Math.sqrt(hash01(i, cycle, seed, 2)) * o.radius
        const dx = Math.cos(a) * r
        const dz = Math.sin(a) * r
        if (sphere && this.weather.world) {
          const px = fx + ex * dx + sx * dz
          const py = fy + sy * dz
          const pz = fz + ez * dx + sz * dz
          const s = this.weather.world.sampleAt(px, py, pz)
          const rad = R + s.elevation
          const len = Math.hypot(px, py, pz) || 1
          this.splashPos[i * 3] = (px / len) * rad
          this.splashPos[i * 3 + 1] = (py / len) * rad
          this.splashPos[i * 3 + 2] = (pz / len) * rad
        } else {
          const x = fx + dx,
            z = fz + dz
          this.splashPos[i * 3] = x
          this.splashPos[i * 3 + 1] = this.ground!(x, z)
          this.splashPos[i * 3 + 2] = z
        }
      }
      out[i * 4] = this.splashPos[i * 3] - this.origin[0] + ux * 0.02
      out[i * 4 + 1] = this.splashPos[i * 3 + 1] - this.origin[1] + uy * 0.02
      out[i * 4 + 2] = this.splashPos[i * 3 + 2] - this.origin[2] + uz * 0.02
      out[i * 4 + 3] = t / period - cycle
    }
    data.clearUpdateRanges()
    data.addUpdateRange(0, count * 4)
    data.needsUpdate = true
  }

  // Box-wrapped particle position relative to the camera, oriented along the local radial tangent frame.
  private particle(rand: Node<'vec4'>, velocity: Node<'vec3'>, extra: Node<'vec3'> = vec3(0)) {
    const u = this.uniforms
    const p = rand.xyz
      .mul(u.box)
      .add(vec3(0, velocity.y, 0).mul(u.cycle))
      .add(u.drift)
      .sub(u.anchor)
    const rel = p
      .sub(u.box.mul(floor(p.div(u.box))))
      .sub(u.box.mul(0.5))
      .add(extra)
    const fade = varying(
      smoothstep(u.box.x.mul(0.5), u.box.x.mul(0.3), length(rel.xz)).mul(
        smoothstep(u.box.y.mul(0.5), u.box.y.mul(0.35), abs(rel.y))
      )
    )
    const relWorld = u.east.mul(rel.x).add(u.up.mul(rel.y)).add(u.south.mul(rel.z))
    return { center: u.camera.add(relWorld), fade }
  }

  private rainMaterial(geometry: InstancedBufferGeometry) {
    const m = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false })
    m.name = 'Rain'
    const u = this.uniforms
    const rand = instancedBufferAttribute(
      geometry.getAttribute('aRand') as InstancedBufferAttribute,
      'vec4'
    ) as Node<'vec4'>
    const speed = u.rainSpeed.mul(rand.w.mul(0.3).add(0.85))
    const localVel = vec3(u.wind.x, speed.negate(), u.wind.z)
    const worldVel = u.east.mul(u.wind.x).add(u.up.mul(speed.negate())).add(u.south.mul(u.wind.z))
    const { center, fade } = this.particle(rand, localVel)
    m.positionNode = axisBillboard(
      center,
      normalize(worldVel),
      positionGeometry,
      u.rainWidth,
      length(worldVel).mul(u.shutter)
    )
    const across = float(1).sub(abs(uv().x.mul(2).sub(1)))
    const lightVec = vec3(u.lightFactor.r, u.lightFactor.g, u.lightFactor.b)
    m.colorNode = vec3(u.rainColor.r, u.rainColor.g, u.rainColor.b).mul(lightVec)
    m.opacityNode = u.rainOpacity
      .mul(fade)
      .mul(across)
      .mul(smoothstep(0, 0.4, uv().y))
      .mul(smoothstep(1, 0.6, uv().y))
    return m
  }

  private snowMaterial(geometry: InstancedBufferGeometry) {
    const m = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false })
    m.name = 'Snow'
    const u = this.uniforms
    const rand = instancedBufferAttribute(
      geometry.getAttribute('aRand') as InstancedBufferAttribute,
      'vec4'
    ) as Node<'vec4'>
    const velocity = vec3(u.wind.x, u.snowSpeed.mul(rand.w.mul(0.6).add(0.7)).negate(), u.wind.z)
    const flutter = vec3(sin(u.cycle.mul(1.3).add(rand.x.mul(40))), 0, cos(u.cycle.mul(1.1).add(rand.z.mul(40)))).mul(
      u.flutter
    )
    const { center, fade } = this.particle(rand, velocity, flutter)
    m.positionNode = sphereBillboard(center, positionGeometry, u.snowSize.mul(rand.y.mul(0.8).add(0.6)))
    const rot = rand.x.mul(Math.PI * 2).add(u.cycle.mul(rand.w.sub(0.5).mul(2.4)))
    const vSeed = varying(rand.z)
    const vCos = varying(cos(rot))
    const vSin = varying(sin(rot))
    const c = uv().sub(0.5)
    const r = length(c)
    const rc = vec2(c.x.mul(vCos).sub(c.y.mul(vSin)), c.x.mul(vSin).add(c.y.mul(vCos)))
    // Subtle 6-fold crystalline modulation + non-negative noise edge erosion (never clips quad edges).
    const d0 = abs(rc.x)
    const d1 = abs(rc.x.mul(0.5).add(rc.y.mul(0.8660254)))
    const d2 = abs(rc.x.mul(0.5).sub(rc.y.mul(0.8660254)))
    const hex = max(d0, max(d1, d2))
    const valley = clamp(float(1).sub(hex.div(max(r, 1e-4))), 0, 0.2)
    const n1 = clamp(
      mx_noise_float(vec3(rc.mul(6.5), vSeed.mul(37)))
        .mul(0.5)
        .add(0.5),
      0,
      1
    )
    const n2 = clamp(
      mx_noise_float(vec3(rc.mul(14), vSeed.mul(53).add(7)))
        .mul(0.5)
        .add(0.5),
      0,
      1
    )
    const eroded = r.add(n1.mul(0.11)).add(n2.mul(0.05)).add(valley.mul(0.45))
    const lightVec = vec3(u.lightFactor.r, u.lightFactor.g, u.lightFactor.b)
    m.colorNode = vec3(u.snowColor.r, u.snowColor.g, u.snowColor.b).mul(lightVec)
    m.opacityNode = smoothstep(0.47, 0.13, eroded).mul(u.snowOpacity).mul(fade)
    return m
  }

  private curtainMaterial() {
    const m = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: BackSide })
    m.name = 'PrecipitationCurtains'
    const u = this.uniforms
    const layer = attribute<'vec3'>('aLayer', 'vec3')
    const corner = positionGeometry
    const rShell = u.box.x.mul(0.5).mul(layer.x)
    const hShell = max(u.box.y.mul(2.4), rShell.mul(1.35))
    const windTilt = vec3(u.wind.x, 0, u.wind.z).mul(corner.y.mul(-0.45))
    const localPos = vec3(corner.x.mul(rShell), corner.y.mul(hShell), corner.z.mul(rShell)).add(windTilt)
    m.positionNode = u.camera.add(u.east.mul(localPos.x)).add(u.up.mul(localPos.y)).add(u.south.mul(localPos.z))

    const vCyl = varying(vec3(corner.x, corner.y, corner.z))
    const vLayer = varying(layer)
    const cylDir = normalize(vec3(vCyl.x, 0, vCyl.z))
    const fallRate = mix(u.rainSpeed.mul(0.42), u.snowSpeed.mul(0.85), u.snowShare)
    const scrollY = u.cycle.mul(fallRate).div(max(u.box.y, 1))
    const windDrift = vec3(u.drift.x, 0, u.drift.z).mul(0.035)
    const yFreq = mix(float(1.6), float(5.5), u.snowShare)
    const xzFreq = float(4.2).add(vLayer.z.mul(1.3))
    const p1 = vec3(cylDir.x.mul(xzFreq), vCyl.y.mul(yFreq).add(scrollY), cylDir.z.mul(xzFreq))
      .add(windDrift)
      .add(vLayer.z.mul(17.3))
    const p2 = vec3(
      cylDir.x.mul(xzFreq.mul(2.7)),
      vCyl.y.mul(yFreq.mul(1.8)).add(scrollY.mul(1.45)),
      cylDir.z.mul(xzFreq.mul(2.7))
    )
      .sub(windDrift.mul(0.6))
      .add(vLayer.z.mul(31.7))
    const n1 = clamp(mx_noise_float(p1).mul(0.5).add(0.5), 0, 1)
    const n2 = clamp(mx_noise_float(p2).mul(0.5).add(0.5), 0, 1)
    const shaft = smoothstep(0.28, 0.82, n1.mul(0.68).add(n2.mul(0.32)))
    const vertFade = smoothstep(0, 0.28, uv().y).mul(smoothstep(1, 0.72, uv().y))
    const lightVec = vec3(u.lightFactor.r, u.lightFactor.g, u.lightFactor.b)
    const baseColor = mix(
      vec3(u.rainColor.r, u.rainColor.g, u.rainColor.b),
      vec3(u.snowColor.r, u.snowColor.g, u.snowColor.b),
      u.snowShare
    )
    m.colorNode = baseColor.mul(lightVec)
    m.opacityNode = shaft.mul(vLayer.y).mul(vertFade).mul(u.curtainIntensity)
    return m
  }

  private splashMaterial(geometry: InstancedBufferGeometry) {
    const m = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false })
    m.name = 'Splashes'
    const u = this.uniforms
    const data = instancedBufferAttribute(
      geometry.getAttribute('aData') as InstancedBufferAttribute,
      'vec4'
    ) as Node<'vec4'>
    const age = data.w
    const corner = positionGeometry
    const spreadSpan = u.splashSize.mul(age.mul(0.8).add(0.3))
    m.positionNode = data.xyz.add(u.east.mul(corner.x).add(u.south.mul(corner.y)).mul(spreadSpan))
    const d = length(uv().sub(0.5)).mul(2)
    const ring = smoothstep(0.55, 0.85, d).mul(smoothstep(1, 0.85, d))
    const lightVec = vec3(u.lightFactor.r, u.lightFactor.g, u.lightFactor.b)
    m.colorNode = vec3(u.rainColor.r, u.rainColor.g, u.rainColor.b).mul(lightVec)
    m.opacityNode = ring.mul(age.oneMinus()).mul(u.splashOpacity)
    return m
  }

  private disposeMeshes() {
    for (const m of [this.rainMesh, this.snowMesh, this.splashMesh, this.curtainMesh]) {
      if (!m) continue
      m.removeFromParent()
      m.geometry.dispose()
      m.material.dispose()
    }
    this.rainMesh = null
    this.snowMesh = null
    this.splashMesh = null
    this.curtainMesh = null
  }

  /** Removes everything from the scene and frees GPU resources. */
  dispose(): void {
    this.disposeMeshes()
    this.object.removeFromParent()
  }
}

const _v = new Vector3()

/**
 * Three concentric open-ended unit cylinder shells (scaled in the shader beyond `radius`) for
 * distant scrolling rain shafts and blowing snow spindrift.
 */
function createCurtainGeometry(): BufferGeometry {
  const layers: readonly [radiusScale: number, opacity: number, seed: number][] = [
    [1.18, 0.11, 0],
    [1.95, 0.145, 1],
    [3.05, 0.18, 2]
  ]
  const segs = 48
  const vertsPerLayer = (segs + 1) * 2
  const idxPerLayer = segs * 6
  const pos = new Float32Array(layers.length * vertsPerLayer * 3)
  const uvArr = new Float32Array(layers.length * vertsPerLayer * 2)
  const layerAttr = new Float32Array(layers.length * vertsPerLayer * 3)
  const indices = new Uint16Array(layers.length * idxPerLayer)

  for (let l = 0; l < layers.length; l++) {
    const [rScale, op, seed] = layers[l]
    const vBase = l * vertsPerLayer
    const iBase = l * idxPerLayer
    for (let i = 0; i <= segs; i++) {
      const u = i / segs
      const a = u * Math.PI * 2
      const cx = Math.cos(a)
      const cz = Math.sin(a)
      for (let row = 0; row < 2; row++) {
        const vi = vBase + i * 2 + row
        pos[vi * 3] = cx
        pos[vi * 3 + 1] = row - 0.5
        pos[vi * 3 + 2] = cz
        uvArr[vi * 2] = u
        uvArr[vi * 2 + 1] = row
        layerAttr[vi * 3] = rScale
        layerAttr[vi * 3 + 1] = op
        layerAttr[vi * 3 + 2] = seed
      }
      if (i < segs) {
        const a0 = vBase + i * 2
        const a1 = a0 + 1
        const b0 = a0 + 2
        const b1 = a0 + 3
        const k = iBase + i * 6
        indices[k] = a0
        indices[k + 1] = a1
        indices[k + 2] = b0
        indices[k + 3] = a1
        indices[k + 4] = b1
        indices[k + 5] = b0
      }
    }
  }

  const g = new BufferGeometry()
  g.setAttribute('position', new BufferAttribute(pos, 3))
  g.setAttribute('uv', new BufferAttribute(uvArr, 2))
  g.setAttribute('aLayer', new BufferAttribute(layerAttr, 3))
  g.setIndex(new BufferAttribute(indices, 1))
  g.boundingSphere = new Sphere(new Vector3(), 1e9)
  return g
}
