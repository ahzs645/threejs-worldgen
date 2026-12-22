import {
  AdditiveBlending,
  BackSide,
  Color,
  FrontSide,
  Group,
  Mesh,
  MeshBasicNodeMaterial,
  SphereGeometry,
  Vector3,
  type Camera,
  type PerspectiveCamera
} from 'three/webgpu'
import {
  Fn,
  If,
  Loop,
  cameraPosition,
  clamp,
  dot,
  exp,
  float,
  floor,
  fract,
  length,
  max,
  min,
  mix,
  normalize,
  positionWorld,
  pow,
  sin,
  smoothstep,
  sqrt,
  uniform,
  vec3
} from 'three/tsl'
import type { SurfaceKind } from 'threejs-biomes'
import { merge, resolve } from 'threejs-heightfield'
import type { Weather } from './weather.ts'

/** Atmospheric scattering & sky settings (plain JSON). */
export interface WeatherAtmosphereOptions {
  /** Turn atmospheric scattering on or off. */
  enabled: boolean
  /** Surface geometry (`'auto'` reads `weather.world.options.surface`, or `'sphere'` / `'plane'`). */
  surface: SurfaceKind | 'auto'
  /** Planet radius for spherical scattering, metres (reads `world.options.radius` when `'auto'`). */
  radius: number
  /** Top-of-atmosphere thickness above `radius`, metres (default `5200` on 60 km planets). */
  height: number
  /** Rayleigh scattering multiplier (blue sky + sunset redness). */
  rayleigh: number
  /** Mie aerosol haze multiplier (forward horizon glare + solar aureole). */
  mie: number
  /** Mie phase asymmetry (`0…0.95`, default `0.78`). */
  mieG: number
  /** Chappuis ozone absorption multiplier (deepens twilight zenith cobalt). */
  ozone: number
  /** Sun scattering intensity. */
  sunIntensity: number
  /** Strength of aerial perspective across the lit planetary disc (`0…2`). */
  aerialStrength: number
  /** Starfield intensity visible from space / dark night sky (`0…2`). */
  stars: number
  /** Deep space background colour (`#rrggbb`). */
  spaceColor: string
}

/** Partial settings for {@link WeatherAtmosphere}. */
export type WeatherAtmosphereInput = Partial<WeatherAtmosphereOptions>

/** Default physical atmosphere settings for Earth-scale and planet-scale scenes. */
export const DEFAULT_WEATHER_ATMOSPHERE: WeatherAtmosphereOptions = {
  enabled: true,
  surface: 'auto',
  radius: 60_000,
  height: 2200,
  rayleigh: 1,
  mie: 1,
  mieG: 0.78,
  ozone: 1,
  sunIntensity: 18,
  aerialStrength: 0.45,
  stars: 0.85,
  spaceColor: '#010207'
}

/** Construction config for {@link WeatherAtmosphere}. */
export interface WeatherAtmosphereConfig extends WeatherAtmosphereInput {
  /** Camera viewing the atmosphere. */
  camera: Camera
  /** Optional weather whose world provides surface/radius & lighting cues. */
  weather?: Weather | null
}

const PI = Math.PI
const PLANE_EARTH_RADIUS = 6_371_000
const _cam = new Vector3()

/**
 * Physically based Rayleigh + Mie + Ozone sky dome, orbital limb halo, starfield, and aerial
 * perspective veil that works uniformly on spherical planets and flat worlds alike.
 */
export class WeatherAtmosphere {
  /** Add this group to the scene. */
  readonly object = new Group()
  /** Resolved settings. */
  options!: WeatherAtmosphereOptions
  /** Viewing camera. */
  camera: Camera
  /** Associated weather system, if any. */
  weather: Weather | null

  /** Live TSL uniforms. */
  readonly uniforms = {
    planetCenter: uniform(new Vector3(0, 0, 0)),
    planetRadius: uniform(60_000),
    atmosphereHeight: uniform(5200),
    sunDirection: uniform(new Vector3(0.6, 0.55, 0.35).normalize()),
    rayleighScale: uniform(1),
    mieScale: uniform(1),
    mieG: uniform(0.78),
    ozoneScale: uniform(1),
    sunIntensity: uniform(18),
    aerialStrength: uniform(0.95),
    stars: uniform(0.85),
    lightningFlash: uniform(0),
    spaceColor: uniform(new Color('#010207')),
    isSphere: uniform(1)
  }

  private origin: [number, number, number] = [0, 0, 0]
  private surfaceKind: SurfaceKind = 'sphere'
  private starDome: Mesh<SphereGeometry, MeshBasicNodeMaterial>
  private skyDome: Mesh<SphereGeometry, MeshBasicNodeMaterial>
  private aerialVeil: Mesh<SphereGeometry, MeshBasicNodeMaterial>

  constructor({ camera, weather = null, ...input }: WeatherAtmosphereConfig) {
    this.camera = camera
    this.weather = weather
    this.options = resolve(DEFAULT_WEATHER_ATMOSPHERE, input)
    this.object.name = 'WeatherAtmosphere'

    const sphereGeo = new SphereGeometry(1, 128, 96)
    const starGeo = new SphereGeometry(1, 32, 24)

    this.starDome = new Mesh(starGeo, this.createStarMaterial())
    this.starDome.name = 'WeatherAtmosphereStars'
    this.starDome.frustumCulled = false
    this.starDome.renderOrder = -1

    this.skyDome = new Mesh(sphereGeo, this.createSkyMaterial())
    this.skyDome.name = 'WeatherAtmosphereLimb'
    this.skyDome.frustumCulled = false
    this.skyDome.renderOrder = 3

    this.aerialVeil = new Mesh(sphereGeo, this.createAerialMaterial())
    this.aerialVeil.name = 'WeatherAtmosphereAerial'
    this.aerialVeil.frustumCulled = false
    this.aerialVeil.renderOrder = 2

    this.object.add(this.starDome, this.aerialVeil, this.skyDome)
    this.apply()
  }

  /** Merges settings and updates geometry/uniforms immediately. */
  set(input: WeatherAtmosphereInput): this {
    this.options = merge(this.options, input)
    return this.apply()
  }

  /** Replaces all settings with defaults + `input`. */
  reset(input: WeatherAtmosphereInput = {}): this {
    this.options = resolve(DEFAULT_WEATHER_ATMOSPHERE, input)
    return this.apply()
  }

  /** Sets floating origin (`[x, y, z]`) so orbital shells stay centred on the planet. */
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

  /** Adds a transient blue-white sky scatter pulse during lightning strikes (`0…1+`). */
  setLightningFlash(flash: number): this {
    this.uniforms.lightningFlash.value = Math.max(0, flash)
    return this
  }

  /** Syncs dome positions to the active camera and floating origin each frame. */
  update(): void {
    if (!this.options.enabled) {
      this.object.visible = false
      return
    }
    this.object.visible = true
    this.syncPlacement()
  }

  /** Warm/white solar tint helper computed from solar elevation cosine `ndotl` for syncing scene lights. */
  sunTint(ndotl: number, out = new Color()): Color {
    const low = 1 - Math.min(1, Math.max(0, (ndotl + 0.05) / 0.35))
    return out.setRGB(1, 0.96 - 0.34 * low, 0.9 - 0.58 * low)
  }

  dispose(): void {
    this.skyDome.geometry.dispose()
    this.starDome.geometry.dispose()
    ;(this.starDome.material as MeshBasicNodeMaterial).dispose()
    ;(this.skyDome.material as MeshBasicNodeMaterial).dispose()
    ;(this.aerialVeil.material as MeshBasicNodeMaterial).dispose()
    this.object.removeFromParent()
  }

  private resolvedRadius(): number {
    if (this.surfaceKind === 'plane') return PLANE_EARTH_RADIUS
    return this.weather?.world?.options.surface === 'sphere' ? this.weather.world.options.radius : this.options.radius
  }

  private resolvedHeight(): number {
    if (this.surfaceKind === 'plane') return Math.max(36_000, this.options.height * 16)
    return Math.max(100, this.options.height)
  }

  private resolvedSurface(): SurfaceKind {
    if (this.options.surface !== 'auto') return this.options.surface
    return this.weather?.world?.options.surface === 'sphere' ? 'sphere' : 'plane'
  }

  private syncPlacement() {
    this.camera.getWorldPosition(_cam)
    const far = Math.max(2000, ((this.camera as PerspectiveCamera).far ?? 100_000) * 0.8)
    this.starDome.position.copy(_cam)
    this.starDome.scale.setScalar(far)

    const R = this.resolvedRadius()
    const H = this.resolvedHeight()
    this.uniforms.planetRadius.value = R
    this.uniforms.atmosphereHeight.value = H

    if (this.surfaceKind === 'sphere') {
      this.uniforms.planetCenter.value.set(-this.origin[0], -this.origin[1], -this.origin[2])
      this.skyDome.position.copy(this.uniforms.planetCenter.value)
      this.skyDome.scale.setScalar(R + H)
      this.aerialVeil.position.copy(this.uniforms.planetCenter.value)
      this.aerialVeil.scale.setScalar(R + H * 0.42)
      this.aerialVeil.visible = this.options.enabled
    } else {
      this.uniforms.planetCenter.value.set(_cam.x, -R - this.origin[1], _cam.z)
      this.skyDome.position.copy(_cam)
      this.skyDome.scale.setScalar(far * 0.92)
      this.aerialVeil.visible = false
    }
  }

  private apply(): this {
    const o = this.options
    const u = this.uniforms
    this.surfaceKind = this.resolvedSurface()
    u.isSphere.value = this.surfaceKind === 'sphere' ? 1 : 0
    u.rayleighScale.value = o.rayleigh
    u.mieScale.value = o.mie
    u.mieG.value = Math.min(0.96, Math.max(0, o.mieG))
    u.ozoneScale.value = o.ozone
    u.sunIntensity.value = o.sunIntensity
    u.aerialStrength.value = o.aerialStrength
    u.stars.value = o.stars
    u.spaceColor.value.set(o.spaceColor)

    this.object.visible = o.enabled
    this.syncPlacement()
    return this
  }

  private createStarMaterial(): MeshBasicNodeMaterial {
    const m = new MeshBasicNodeMaterial({
      side: BackSide,
      depthWrite: false,
      depthTest: true
    })
    m.name = 'WeatherAtmosphereStars'
    const u = this.uniforms

    m.colorNode = Fn(() => {
      const rd = normalize(positionWorld.sub(cameraPosition))
      const camVec = cameraPosition.sub(u.planetCenter)
      const camAlt = length(camVec).sub(u.planetRadius)
      const camUp = normalize(camVec)
      const camSun = dot(camUp, u.sunDirection)

      // Hide stars inside bright daytime atmosphere; reveal in dark space or night sky.
      const inSpace = smoothstep(u.atmosphereHeight.mul(0.4), u.atmosphereHeight.mul(1.2), camAlt)
      const nightSky = smoothstep(0.14, -0.1, camSun)
      const starVis = max(inSpace, nightSky).mul(u.stars)

      const cell = floor(rd.mul(220))
      const f = fract(rd.mul(220)).sub(0.5)
      const h1 = fract(sin(dot(cell, vec3(127.1, 311.7, 74.7))).mul(43758.5453))
      const h2 = fract(sin(dot(cell, vec3(269.5, 183.3, 246.1))).mul(43758.5453))
      const jitter = vec3(h1.sub(0.5), h2.sub(0.5), fract(h1.mul(17.3)).sub(0.5)).mul(0.55)
      const dist = length(f.sub(jitter))
      const pinpoint = smoothstep(0.19, 0.02, dist).mul(smoothstep(0.955, 0.998, h1))
      const starTint = mix(vec3(0.75, 0.85, 1.0), vec3(1.0, 0.86, 0.72), h2)
      const brightness = pow(h2, 2).mul(0.85).add(0.15)
      return vec3(u.spaceColor.r, u.spaceColor.g, u.spaceColor.b).add(
        starTint.mul(pinpoint).mul(brightness).mul(starVis)
      )
    })()

    return m
  }

  private createSkyMaterial(): MeshBasicNodeMaterial {
    const m = new MeshBasicNodeMaterial({
      side: BackSide,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: AdditiveBlending
    })
    m.name = 'WeatherAtmosphereSky'
    const u = this.uniforms

    m.colorNode = Fn(() => {
      const R = u.planetRadius
      const H = u.atmosphereHeight
      const Ra = R.add(H)
      const hr = H.mul(0.22)
      const hm = H.mul(0.075)
      const betaR = vec3(0.052, 0.122, 0.305).div(hr).mul(u.rayleighScale)
      const betaM = float(0.024).div(hm).mul(u.mieScale)
      const betaO = vec3(0.014, 0.048, 0.002).div(hr).mul(u.ozoneScale)

      const ro = cameraPosition.sub(u.planetCenter)
      const rd = normalize(positionWorld.sub(cameraPosition))
      const s = u.sunDirection

      // Closest approach ray-sphere intersection. Align `R_core` with `aerialVeil`'s `rSolid`
      // crossfade band around `R` so coarse horizon chords or seabed trenches smoothly blend into
      // `tFar` with zero inner double-rim seam.
      const b = dot(ro, rd)
      const closest = ro.sub(rd.mul(b))
      const p2 = dot(closest, closest)
      const hA2 = Ra.mul(Ra).sub(p2)
      const limbMargin = H.mul(0.06).min(R.mul(0.0025))
      const R_core = R.sub(limbMargin)
      const rCoreInner = R_core.sub(H.mul(0.12).min(R.mul(0.004)))
      const rCore2 = R_core.mul(R_core)
      const hG2 = rCore2.sub(p2)
      const groundT = b.negate().sub(sqrt(max(hG2, 0)))
      const hitsGround = hG2.greaterThan(0).and(groundT.greaterThan(0))

      const outColor = vec3(0).toVar()

      If(
        hA2.greaterThan(0).and(
          b
            .negate()
            .add(sqrt(max(hA2, 0)))
            .greaterThan(0)
        ),
        () => {
          const hA = sqrt(hA2)
          const t0 = max(b.negate().sub(hA), 0)
          const tFar = b.negate().add(hA)
          const coreWeight = hitsGround.select(smoothstep(rCoreInner.mul(rCoreInner), rCore2, p2).oneMinus(), float(0))
          const t1 = mix(tFar, groundT, coreWeight)
          const steps = 10
          const lightSteps = 4
          const ds = t1.sub(t0).div(steps)

          const odR = float(0).toVar()
          const odM = float(0).toVar()
          const odO = float(0).toVar()
          const sumR = vec3(0).toVar()
          const sumM = vec3(0).toVar()

          Loop(steps, ({ i }) => {
            const t = t0.add(ds.mul(float(i).add(0.5)))
            const pos = closest.add(rd.mul(t.add(b)))
            const h = max(length(pos).sub(R), 0)
            const dR = exp(h.div(hr).negate())
            const dM = exp(h.div(hm).negate())
            const dO = max(float(1).sub(h.sub(H.mul(0.38)).abs().div(H.mul(0.28))), 0)

            const stepR = dR.mul(ds)
            const stepM = dM.mul(ds)
            const stepO = dO.mul(ds)
            odR.addAssign(stepR.mul(0.5))
            odM.addAssign(stepM.mul(0.5))
            odO.addAssign(stepO.mul(0.5))

            // Sun light transmittance from scatter sample out of the atmosphere.
            const bl = dot(pos, s)
            const q2 = dot(pos, pos).sub(bl.mul(bl))
            const exitT = bl.negate().add(sqrt(max(Ra.mul(Ra).sub(q2), 0)))
            const sunSide = smoothstep(-0.28, 0.16, dot(normalize(pos), s))
            const lit = smoothstep(R.mul(R).mul(0.996), R.mul(R), q2).max(bl.greaterThan(0).select(1, 0)).mul(sunSide)
            const lds = exitT.div(lightSteps)
            const lR = float(0).toVar()
            const lM = float(0).toVar()
            const lO = float(0).toVar()
            Loop(lightSteps, ({ i: j }) => {
              const qp = pos.add(s.mul(lds.mul(float(j).add(0.5))))
              const qh = max(length(qp).sub(R), 0)
              lR.addAssign(exp(qh.div(hr).negate()).mul(lds))
              lM.addAssign(exp(qh.div(hm).negate()).mul(lds))
              lO.addAssign(max(float(1).sub(qh.sub(H.mul(0.38)).abs().div(H.mul(0.28))), 0).mul(lds))
            })

            const trans = exp(
              betaR
                .mul(odR.add(lR))
                .add(betaM.mul(1.12).mul(odM.add(lM)))
                .add(betaO.mul(odO.add(lO)))
                .negate()
            ).mul(lit)

            sumR.addAssign(trans.mul(stepR))
            sumM.addAssign(trans.mul(stepM))

            odR.addAssign(stepR.mul(0.5))
            odM.addAssign(stepM.mul(0.5))
            odO.addAssign(stepO.mul(0.5))
          })

          const mu = dot(rd, s)
          const phaseR = float(3 / (16 * PI)).mul(mu.mul(mu).add(1))
          const g = u.mieG
          const g2 = g.mul(g)
          const phaseM = float(3 / (8 * PI))
            .mul(float(1).sub(g2).mul(mu.mul(mu).add(1)))
            .div(g2.add(2).mul(max(g2.add(1).sub(g.mul(2).mul(mu)), 1e-5).pow(1.5)))

          const scattered = betaR.mul(sumR).mul(phaseR).add(sumM.mul(betaM).mul(phaseM)).mul(u.sunIntensity)

          // Sun aureole + solar disc attenuated cleanly by view optical depth.
          const viewT = exp(betaR.mul(odR).add(betaM.mul(1.12).mul(odM)).add(betaO.mul(odO)).negate())
          const sunAngle = dot(rd, s)
          const sunDisc = smoothstep(0.99985, 0.99996, sunAngle).mul(32)
          const sunGlow = pow(max(sunAngle, 0), 320).mul(1.4)
          const sunContrib = viewT.mul(sunDisc.add(sunGlow)).mul(float(1).sub(coreWeight))

          // Soft twilight airglow + lightning cloud-sky pulse.
          const flash = vec3(0.45, 0.62, 1.0).mul(u.lightningFlash).mul(0.35)
          outColor.assign(scattered.add(sunContrib).add(flash))
        }
      )

      // Sub-LSB triangular dithering eliminates smooth sky gradient banding.
      const dither = fract(sin(dot(rd, vec3(12.9898, 78.233, 45.164))).mul(43758.5453))
        .sub(0.5)
        .div(255)
      return max(outColor.add(dither), vec3(0))
    })()

    return m
  }

  private createAerialMaterial(): MeshBasicNodeMaterial {
    const m = new MeshBasicNodeMaterial({
      side: FrontSide,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: AdditiveBlending
    })
    m.name = 'WeatherAtmosphereAerial'
    const u = this.uniforms

    m.colorNode = Fn(() => {
      const R = u.planetRadius
      const H = u.atmosphereHeight
      const ro = cameraPosition.sub(u.planetCenter)
      const rd = normalize(positionWorld.sub(cameraPosition))
      const camAlt = length(ro).sub(R)

      // Fade out aerial shell below mid-cloud altitude so low-altitude horizon haze remains active until ground fog takes over.
      const altFade = smoothstep(H.mul(0.42), H.mul(1.05), camAlt)

      // Analytic solid-globe crossfade: keep `aerialVeil` full across the entire solid disc `<= R`
      // and taper smoothly to zero by `rSolid` just outside `R` where `skyDome` carries the outer limb.
      const b = dot(ro, rd)
      const closest = ro.sub(rd.mul(b))
      const limbMargin = H.mul(0.06).min(R.mul(0.0025))
      const rSolid = R.add(limbMargin)
      const rBand = rSolid.mul(rSolid).sub(R.mul(R))
      const hG2 = rSolid.mul(rSolid).sub(dot(closest, closest))
      const discMask = smoothstep(0, rBand, hG2)

      // Surface normal estimate at solid planet hit point.
      const hitT = b.negate().sub(sqrt(max(hG2, 0)))
      const surfPos = ro.add(rd.mul(hitT))
      const surfNormal = normalize(surfPos)

      const viewGrazing = float(1).sub(max(dot(surfNormal, rd.negate()), 0))
      const airmass = pow(viewGrazing, 2.2).mul(0.9).add(0.1)
      const ndotl = dot(surfNormal, u.sunDirection)
      const dayLit = smoothstep(-0.08, 0.28, ndotl)
      const terminator = smoothstep(-0.12, 0.0, ndotl).mul(smoothstep(0.02, 0.24, ndotl).oneMinus())

      const rayleighBlue = vec3(0.24, 0.56, 1.0)
      const sunsetAmber = vec3(1.0, 0.45, 0.16)
      const hazeColor = mix(rayleighBlue, sunsetAmber, terminator.mul(0.55))

      const mu = dot(rd, u.sunDirection)
      const forwardGlow = pow(max(mu, 0), 6).mul(0.35).mul(u.mieScale)

      const strength = airmass.mul(dayLit).mul(discMask).mul(altFade).mul(u.aerialStrength).mul(u.rayleighScale)
      return hazeColor.mul(strength.mul(0.46).add(forwardGlow.mul(strength))).mul(u.isSphere)
    })()

    return m
  }
}
