import { Color, DataTexture, MeshStandardNodeMaterial, RGBAFormat, UnsignedByteType, Vector4 } from 'three/webgpu'
import {
  abs,
  attribute,
  clamp,
  dot,
  float,
  floor,
  fract,
  fwidth,
  hash,
  int,
  ivec2,
  length,
  max,
  min,
  mix,
  mx_noise_float,
  normalLocal,
  normalViewGeometry,
  positionLocal,
  positionViewDirection,
  sin,
  smoothstep,
  step,
  textureLoad,
  transformNormalToView,
  uniform,
  uniformArray,
  uv,
  vec2,
  vec3,
  vec4
} from 'three/tsl'
import { applyContactAO, glassFresnelColorNode, specularAARoughnessNode, worldMicroReliefNode } from 'threejs-sky'
import { BUILDING_STYLES } from './buildings.ts'
import type { FacadeOptions, Weather, WeatherOptions } from './options.ts'

import { bond, bump, eq, type N } from './shader-utils.ts'

/**
 * Creates the uniforms shared by a city's facade, roof and road materials. `City` drives them from
 * its options; read or tweak them directly for custom effects.
 */
export function createCityUniforms() {
  return {
    /** 0 = day, 1 = night: lit windows glow. */
    night: uniform(0),
    /** Lit window colour. */
    windowLight: uniform(new Color('#ffd59a')),
    /** Lit window brightness. */
    lightIntensity: uniform(2),
    /** Window glass colour. */
    glass: uniform(new Color('#33465a')),
    /** Window frame colour. */
    frame: uniform(new Color('#e8e4dc')),
    /** Per building style: bay width, window width, window height, sill. */
    windowA: uniformArray(
      BUILDING_STYLES.map(() => new Vector4(3, 1.4, 1.6, 0.9)),
      'vec4'
    ),
    /** Per building style: frame width, lit share, floor height, unused. */
    windowB: uniformArray(
      BUILDING_STYLES.map(() => new Vector4(0.1, 0.3, 3, 0)),
      'vec4'
    ),
    /** Pattern size multiplier (bricks, planks, tiles). */
    patternScale: uniform(1),
    // Fair weather until set (`new Vector4()` is (0, 0, 0, 1): fully damaged).
    /** Wall weather: wetness, snow, burn, damage. */
    wallWeather: uniform(new Vector4(0, 0, 0, 0)),
    /** Roof weather: wetness, snow, burn, damage. */
    roofWeather: uniform(new Vector4(0, 0, 0, 0)),
    /** Road weather: wetness, snow, burn, damage. */
    roadWeather: uniform(new Vector4(0, 0, 0, 0))
  }
}

/** Shader uniforms of a city (`city.uniforms`). */
export type CityUniforms = ReturnType<typeof createCityUniforms>

/** Copies facade and weather options into the uniforms. */
export function applyFacadeUniforms(
  u: CityUniforms,
  f: FacadeOptions,
  floorHeight: Record<string, number>,
  weather: WeatherOptions
): void {
  u.night.value = f.night
  u.windowLight.value.set(f.windowLight)
  u.lightIntensity.value = f.lightIntensity
  u.glass.value.set(f.glass)
  u.frame.value.set(f.frame)
  u.patternScale.value = f.patternScale
  BUILDING_STYLES.forEach((s, i) => {
    const w = f.windows[s]
    ;(u.windowA.array[i] as Vector4).set(w.bayWidth, w.windowWidth, w.windowHeight, w.sill)
    ;(u.windowB.array[i] as Vector4).set(w.frame, w.lit, floorHeight[s], 0)
  })
  const v = (w: Weather) => new Vector4(w.wetness, w.snow, w.burn, w.damage)
  u.wallWeather.value.copy(v(weather.walls))
  u.roofWeather.value.copy(v(weather.roofs))
  u.roadWeather.value.copy(v(weather.roads))
}

/**
 * Per-building weather overrides: one RGBA texel per building (wetness, snow, burn, damage as
 * 0..255). The shaders take the larger of this and the global material weather.
 */
export class BuildingWeather {
  /** The data texture (bind it into custom materials if you like). */
  readonly texture: DataTexture
  /** Texels per row. */
  readonly width: number

  /** Room for `count` buildings. */
  constructor(count: number) {
    this.width = Math.max(1, Math.ceil(Math.sqrt(Math.max(1, count))))
    const h = Math.max(1, Math.ceil(Math.max(1, count) / this.width))
    this.texture = new DataTexture(new Uint8Array(this.width * h * 4), this.width, h, RGBAFormat, UnsignedByteType)
    this.texture.needsUpdate = true
  }

  /** Sets one building's weather (unspecified fields keep their value). */
  set(id: number, w: Partial<Weather>): void {
    const d = this.texture.image.data as Uint8Array
    const k = id * 4
    if (k + 3 >= d.length) return
    const b = (x: number) => Math.round(Math.min(1, Math.max(0, x)) * 255)
    if (w.wetness !== undefined) d[k] = b(w.wetness)
    if (w.snow !== undefined) d[k + 1] = b(w.snow)
    if (w.burn !== undefined) d[k + 2] = b(w.burn)
    if (w.damage !== undefined) d[k + 3] = b(w.damage)
    this.texture.needsUpdate = true
  }

  /** Reads one building's weather. */
  get(id: number): Weather {
    const d = this.texture.image.data as Uint8Array
    const k = id * 4
    return {
      wetness: (d[k] ?? 0) / 255,
      snow: (d[k + 1] ?? 0) / 255,
      burn: (d[k + 2] ?? 0) / 255,
      damage: (d[k + 3] ?? 0) / 255
    }
  }

  /** Clears every override. */
  clear(): void {
    ;(this.texture.image.data as Uint8Array).fill(0)
    this.texture.needsUpdate = true
  }

  /** Frees the texture. */
  dispose(): void {
    this.texture.dispose()
  }
}

/** Per-building weather: max(global, the building's texel). */
function buildingWeather(global: N, w: BuildingWeather): N {
  const id = int(max(floor(attribute('bid', 'float').add(0.5)), 0))
  const size = int(w.width)
  return max(global, textureLoad(w.texture, ivec2(id.mod(size), id.div(size))))
}

/** A shaded surface as TSL nodes (input and output of {@link weatherSurface}). */
export interface SurfaceShading {
  /** Albedo (vec3). */
  color: N
  /** Roughness (float). */
  roughness: N
  /** Metalness (float). */
  metalness: N
  /** Emission (vec3). */
  emissive: N
}

/**
 * Applies weather to a surface: wet darkening and gloss, snow on upward faces, char and embers,
 * cracks and holes. `p` is a position in metres (object space), `up` how much the surface faces up.
 */
export function weatherSurface(s: SurfaceShading, w: N, p: N, up: N, porosity: N = float(1)): SurfaceShading {
  const wet = w.x,
    snow = w.y,
    burn = w.z,
    damage = w.w
  let color = s.color.mul(float(1).sub(wet.mul(0.45).mul(porosity)))
  let roughness = s.roughness.mul(float(1).sub(wet.mul(0.7)))
  let metalness = s.metalness
  let emissive = s.emissive
  // Damage: thin cracks plus missing patches showing a dark interior.
  const n1 = mx_noise_float(p.mul(0.9))
  const crack = float(1)
    .sub(smoothstep(0, max(damage.mul(0.04), 1e-4), abs(n1)))
    .mul(step(0.01, damage))
  const hole = smoothstep(
    float(1).sub(damage.mul(0.5)),
    float(1.02).sub(damage.mul(0.5)),
    mx_noise_float(p.mul(0.23)).mul(0.5).add(0.5)
  ).mul(step(0.01, damage))
  color = mix(color, color.mul(0.35), crack.mul(0.8))
  color = mix(color, vec3(0.02), hole)
  roughness = mix(roughness, float(1), hole)
  emissive = emissive.mul(float(1).sub(hole))
  // Burn: soot patches spreading with `burn`, embers glowing in the worst of it.
  const soot = mx_noise_float(p.mul(0.35).add(17.3)).mul(0.5).add(0.5)
  const char = smoothstep(float(1).sub(burn), float(1.15).sub(burn), soot.add(burn.mul(0.25)))
  color = mix(color, vec3(0.025, 0.022, 0.02), char)
  roughness = mix(roughness, float(1), char)
  metalness = mix(metalness, float(0), char)
  emissive = emissive.mul(float(1).sub(char)).add(
    vec3(1, 0.32, 0.06).mul(
      smoothstep(0.8, 1, burn)
        .mul(smoothstep(0.92, 1, soot))
        .mul(3)
    )
  )
  // Snow settles on upward faces, thinning with noise near its edge.
  const lie = smoothstep(0.35, 0.8, up.add(mx_noise_float(p.mul(0.5)).mul(0.15))).mul(smoothstep(0, 0.3, snow))
  const cover = clamp(lie.mul(snow.mul(1.6)), 0, 1)
  color = mix(color, vec3(0.92, 0.94, 0.97), cover)
  roughness = mix(roughness, float(0.75), cover)
  metalness = mix(metalness, float(0), cover)
  emissive = emissive.mul(float(1).sub(cover.mul(0.6)))
  return { color, roughness: clamp(roughness, 0.02, 1), metalness, emissive }
}

/**
 * Wall material: per-style window grids (lit cells hashed per window, glowing with `night`), frames
 * and mullions, shopfronts, and a procedural pattern per wall material (plaster, brick, wood planks,
 * stone, concrete panels, glass spandrels, adobe, corrugated metal), with weather.
 *
 * Geometry attributes: `uv` (metres along the wall, metres above the ground floor), `tint` (wall
 * colour), `facade` (style code (+8 = shops), per-wall seed, wall length (0 = no windows), material),
 * `bid` (building id).
 */
export function createFacadeMaterial(u: CityUniforms, weather: BuildingWeather): MeshStandardNodeMaterial {
  const f = attribute('facade', 'vec4') as N
  const tint = attribute('tint', 'vec3') as N
  const wuv = uv() as N
  // Style flags in facade.x: +8 = shops, +16 = church nave, +32 = church tower.
  const isChurchTower = step(31.5, f.x)
  const f1 = f.x.sub(isChurchTower.mul(32))
  const churchNave = step(15.5, f1)
  const isChurch = max(isChurchTower, churchNave)
  const f2 = f1.sub(churchNave.mul(16))
  const shops = step(7.5, f2)
  const style = int(clamp(floor(f2.sub(shops.mul(8)).add(0.5)), 0, BUILDING_STYLES.length - 1))
  const A = (u.windowA as N).element(style),
    B = (u.windowB as N).element(style)
  const len = f.z,
    bayW = mix(A.x, float(3.4), isChurch),
    fh = mix(max(B.z, 1), mix(float(12.0), float(4.6), isChurchTower), isChurch)
  const nBays = floor(len.div(bayW))
  const lu = wuv.x.sub(len.sub(nBays.mul(bayW)).mul(0.5))
  const bayIdx = floor(lu.div(bayW))
  const fu = lu.sub(bayIdx.mul(bayW)).sub(bayW.mul(0.5))
  const v = wuv.y
  const floorIdx = floor(v.div(fh))
  const fv = v.sub(floorIdx.mul(fh))
  const shop = shops.mul(float(1).sub(step(0.5, floorIdx))).mul(float(1).sub(isChurch))
  const ww = mix(mix(A.y, bayW.mul(0.86), shop), float(1.05), isChurch),
    wh = mix(mix(A.z, fh.mul(0.72), shop), mix(float(4.6), float(2.6), isChurchTower), isChurch),
    sill = mix(mix(A.w, float(0.25), shop), mix(float(1.6), float(1.1), isChurchTower), isChurch)
  const inside = step(0, lu)
    .mul(step(lu, nBays.mul(bayW)))
    .mul(step(0, v))
    .mul(step(0.5, nBays))
  const dx = abs(fu).sub(ww.mul(0.5)),
    dy = abs(fv.sub(sill.add(wh.mul(0.5)))).sub(wh.mul(0.5))
  // Continuous anisotropic pixel footprints prevent vertical window stippling on grazing street walls.
  const aax = max(fwidth(wuv.x), 0.003)
  const aay = max(fwidth(v), 0.003)
  const winX = float(1).sub(smoothstep(aax.negate(), aax, dx))
  const winY = float(1).sub(smoothstep(aay.negate(), aay, dy))
  const rectWin = winX.mul(winY)
  // Pointed Gothic lancet arch SDF for church windows.
  const hw = ww.mul(0.5)
  const archY = sill.add(wh).sub(hw.mul(Math.SQRT2))
  const archDx = abs(fu).add(hw.mul(0.5)),
    archDy = fv.sub(archY),
    archR = max(hw.mul(1.5), 0.01)
  const dArch = length(vec2(archDx, archDy)).sub(archR)
  const dRect = max(abs(fu).sub(hw), sill.sub(fv))
  const dLancet = mix(dRect, dArch, step(archY, fv))
  const aaLancet = max(
    0.003,
    mix(
      mix(aay, aax, step(sill.sub(fv), abs(fu).sub(hw))),
      length(vec2(archDx.div(archR).mul(aax), archDy.div(archR).mul(aay))),
      step(archY, fv)
    )
  )
  const lancetWin = float(1).sub(smoothstep(aaLancet.negate(), aaLancet, dLancet))
  const rawWin = mix(rectWin, lancetWin, isChurch).mul(inside)

  const frameW = B.x
  const innerX = float(1).sub(smoothstep(aax.negate(), aax, dx.add(frameW)))
  const innerY = float(1).sub(smoothstep(aay.negate(), aay, dy.add(frameW)))
  const lancetInner = float(1).sub(smoothstep(aaLancet.negate(), aaLancet, dLancet.add(frameW)))
  const frameFadeX = float(1).sub(smoothstep(frameW.mul(0.5), frameW.mul(3.5), aax))
  const frameFadeY = float(1).sub(smoothstep(frameW.mul(0.5), frameW.mul(3.5), aay))
  const rectRing = max(winX.sub(innerX).mul(winY).mul(frameFadeX), winY.sub(innerY).mul(winX).mul(frameFadeY))
  const lancetRing = lancetWin.sub(lancetInner).max(0).mul(min(frameFadeX, frameFadeY))
  const ring = mix(rectRing, lancetRing, isChurch).mul(inside)
  const mullion = float(1)
    .sub(smoothstep(frameW.mul(0.5).sub(aax), frameW.mul(0.5).add(aax), abs(fu)))
    .mul(step(0.95, ww))
    .mul(frameFadeX)
    .mul(rawWin)
  const rawFrame = max(ring, mullion).min(rawWin)

  // Area-weighted sub-pixel bay prefiltering above aax / bayW > 0.35 (and vertically above aay / fh > 0.35).
  const px = smoothstep(0.35, 0.9, aax.div(bayW))
  const py = smoothstep(0.35, 0.9, aay.div(fh))
  const archArea = mix(float(1), float(0.85), isChurch)
  const fillX = clamp(ww.div(bayW), 0, 1).mul(archArea)
  const fillY = clamp(wh.div(fh), 0, 1)
  const glassFillX = clamp(ww.sub(frameW.mul(2)).div(bayW), 0, 1).mul(archArea)
  const glassFillY = clamp(wh.sub(frameW.mul(2)).div(fh), 0, 1)
  const winYFilter = mix(winY, fillY, py)
  const avgWin = mix(winX, fillX, px).mul(winYFilter).mul(inside)
  const win = mix(rawWin, avgWin, max(px, py))
  const avgGlass = mix(innerX, glassFillX, px)
    .mul(mix(innerY, glassFillY, py))
    .mul(inside)
  const frame = rawFrame.mul(float(1).sub(max(px, py)))
  const rawGlass = rawWin.sub(rawFrame).max(0)
  const glassMask = mix(rawGlass, avgGlass, max(px, py)).sub(frame).max(0)

  const wallHash = floor(f.y.mul(1024))
  const h1 = hash(bayIdx.add(500).add(floorIdx.mul(613)).add(wallHash.mul(997)))
  const h2 = hash(h1.mul(65536).add(77))
  const litShare = clamp(B.y.add(shop.mul(0.45)), 0, 1)
  const lit = mix(step(h1, litShare), litShare, max(px, py))
  const glassVar = mix(h2, float(0.5), max(px, py))

  // Wall material patterns.
  const mat = f.w
  const s = u.patternScale
  const p = positionLocal as N
  const microFade = float(1).sub(smoothstep(0.04, 0.16, max(aax, aay)))
  const wallRelief = worldMicroReliefNode({
    macroScale: 0.35,
    grainScale: 7.5,
    albedoContrast: 0.14,
    roughnessContrast: 0.11,
    fadeStart: 16,
    fadeEnd: 120
  })
  const reliefMask = float(1).sub(eq(mat, 5).mul(0.75))
  const courseBand = float(1)
    .sub(smoothstep(float(0.06).sub(aay), float(0.06).add(aay), abs(fv.sub(0.08))))
    .mul(step(0.5, floorIdx))
    .mul(float(1).sub(isChurch))
    .mul(float(1).sub(py))
  const brick = bond(wuv.x, v, s.mul(0.24), s.mul(0.075), s.mul(0.008))
  const brickMid = bond(wuv.x, v, s.mul(0.52), s.mul(0.18), s.mul(0.018))
  const brickMix = max(brick.fade, brickMid.fade.mul(0.85))
  const brickCell = mix(brickMid.cell, brick.cell, brick.fade)
  const brickJoint = max(brick.joint, brickMid.joint.mul(float(1).sub(brick.fade)).mul(0.85))
  const stone = bond(wuv.x, v, s.mul(0.9), s.mul(0.45), s.mul(0.02))
  const plankW = s.mul(0.2)
  const plankRow = floor(v.div(plankW))
  const plankAa = aay.div(plankW).add(1e-4)
  const plank = smoothstep(float(0.42).sub(plankAa), float(0.42).add(plankAa), abs(fract(v.div(plankW)).sub(0.5))).mul(
    float(1).sub(smoothstep(0.1, 0.4, aay.div(plankW)))
  )
  // Concrete panels: continuous fwidth fadeout eliminates black confetti on grazing walls.
  const distPU = abs(fract(wuv.x.div(3)).sub(0.5)).mul(3)
  const distPV = abs(fract(v.div(fh)).sub(0.5)).mul(fh)
  const panelU = float(1)
    .sub(smoothstep(float(0.032).sub(aax), float(0.032).add(aax), float(1.5).sub(distPU)))
    .mul(float(1).sub(smoothstep(0.06, 0.22, fwidth(wuv.x))))
  const panelV = float(1)
    .sub(smoothstep(float(0.032).sub(aay), float(0.032).add(aay), fh.mul(0.5).sub(distPV)))
    .mul(float(1).sub(smoothstep(0.06, 0.22, fwidth(v))))
  const panel = max(panelU, panelV)
  const panelCell = hash(
    floor(wuv.x.div(3))
      .add(16384)
      .add(floor(v.div(fh)).add(16384).mul(131))
  )
  const corrFade = float(1).sub(smoothstep(0.03, 0.08, aax))
  const corrWave = sin(wuv.x.mul(Math.PI * 2).div(s.mul(0.15))).mul(corrFade)
  const corrugation = corrWave.mul(0.06)
  const stain = mx_noise_float(p.mul(0.15)).mul(0.06)
  let factor: N = (wallRelief.albedoMod as N).sub(1).mul(reliefMask).add(1).add(stain).sub(courseBand.mul(0.08))
  factor = factor.add(eq(mat, 1).mul(brickCell.sub(0.5).mul(0.26).mul(brickMix).sub(brickJoint.mul(0.24))))
  factor = factor.add(eq(mat, 2).mul(hash(plankRow.add(16384)).sub(0.5).mul(0.16).sub(plank.mul(0.35))))
  factor = factor.add(eq(mat, 3).mul(stone.cell.sub(0.5).mul(0.28).mul(stone.fade).sub(stone.joint.mul(0.3))))
  factor = factor.add(
    eq(mat, 4).mul(
      panelCell
        .sub(0.5)
        .mul(0.12)
        .mul(float(1).sub(max(px, py)))
        .sub(panel.mul(0.28))
    )
  )
  factor = factor.add(
    eq(mat, 6).mul(
      float(1)
        .sub(smoothstep(0, 0.7, v))
        .mul(-0.15)
        .add(mx_noise_float(p.mul(0.4)).mul(0.06))
    )
  )
  factor = factor.add(eq(mat, 7).mul(corrugation))
  const wallRough = clamp(
    mix(float(0.9), float(0.28), eq(mat, 5))
      .sub(eq(mat, 7).mul(0.42))
      .add((wallRelief.roughnessMod as N).mul(reliefMask))
      .add(eq(mat, 1).mul(brickJoint.mul(0.08)))
      .add(eq(mat, 3).mul(stone.joint.mul(0.08))),
    0.08,
    0.98
  )
  const wallMetal = eq(mat, 5).mul(0.35).add(eq(mat, 7).mul(0.45))

  // Recessed window shadows, view-dependent interior room parallax/gradient, and Fresnel sky reflection.
  const nLocal = normalLocal as N
  const horizLen = length(vec2(nLocal.x, nLocal.z))
  const wallT = horizLen.greaterThan(1e-4).select(vec3(nLocal.z.negate(), 0, nLocal.x).div(horizLen), vec3(1, 0, 0))
  const Tv = transformNormalToView(wallT).normalize()
  const Bv = transformNormalToView(vec3(0, 1, 0)).normalize()
  const Nv = normalViewGeometry as N
  const V = positionViewDirection as N
  const vn = max(dot(Nv, V), 0.12)
  const paneU = clamp(fu.div(max(ww, 0.1)), -0.5, 0.5)
  const paneV = clamp(fv.sub(sill).div(max(wh, 0.1)), 0, 1)
  const roomU = paneU.sub(dot(Tv, V).div(vn).mul(0.42))
  const roomV = paneV.sub(dot(Bv, V).div(vn).mul(0.42))
  const roomDetailFade = float(1).sub(max(px, py))
  const inBackU = float(1).sub(smoothstep(0.32, 0.42, abs(roomU)))
  const isCeiling = smoothstep(0.72, 0.86, roomV)
  const isFloor = float(1).sub(smoothstep(0.16, 0.3, roomV))
  const warmRoom = mix(vec3(0.16, 0.19, 0.23), vec3(0.42, 0.35, 0.25), step(0.45, h1))
  const backWall = warmRoom.mul(mix(float(0.65), float(1.15), inBackU))
  const roomBox = mix(
    mix(backWall, vec3(0.52, 0.5, 0.46), isCeiling.mul(0.75)),
    vec3(0.05, 0.06, 0.08),
    isFloor.mul(0.8)
  )
  const blindDrop = h2.mul(0.42).add(0.48)
  const blinds = smoothstep(blindDrop.sub(0.05), blindDrop.add(0.05), paneV).mul(step(0.35, h2)).mul(float(1).sub(shop))
  const drapes = smoothstep(0.28, 0.48, abs(paneU)).mul(step(0.4, h1)).mul(float(1).sub(shop)).mul(0.45)
  const lintelShadow = mix(float(0.38), float(1), smoothstep(0, 0.3, float(1).sub(paneV)))
  const jambShadow = mix(float(0.56), float(1), smoothstep(0, 0.18, float(0.5).sub(abs(paneU))))
  const revealAO = mix(float(1), lintelShadow.mul(jambShadow), roomDetailFade)
  const physGlass = glassFresnelColorNode({
    interiorColor: '#0b1520',
    skyReflectColor: '#8cb0d4',
    f0: 0.055,
    reflectStrength: 1.12
  }) as N
  const dayReflect = mix(float(1), float(0.28), u.night)
  const interiorCol = mix(roomBox, vec3(0.66, 0.62, 0.55), blinds.mul(0.75)).mul(float(1).sub(drapes))
  const churchTint = mix(vec3(0.16, 0.24, 0.42), vec3(0.48, 0.26, 0.18), h2)
  const glazingTint = mix(mix(u.glass, u.glass.mul(1.45), glassVar.mul(0.55)), churchTint, isChurch.mul(0.75))
  const paneSky = mix(float(0.86), float(1.16), smoothstep(0.25, 0.92, paneV))
  const physicalPane = mix(physGlass.mul(paneSky).mul(dayReflect), glazingTint, 0.34).mul(glassVar.mul(0.26).add(0.87))
  const glass = mix(interiorCol, physicalPane, mix(float(0.58), float(0.76), isChurch)).mul(revealAO)

  // Subtle wall-base splash darkening in albedo; physical base & crevice AO comes from applyContactAO below.
  const baseSplash = mix(float(0.76), float(1), smoothstep(0.15, 2.0, v))
  const rawWallTint = tint.mul(factor).mul(baseSplash)
  const wallTint = mix(rawWallTint, physGlass.mul(dayReflect).mul(tint.add(0.45)), eq(mat, 5).mul(0.5))
  let color: N = mix(wallTint, glass, glassMask)
  color = mix(
    color,
    u.frame.mul(mix(float(1), tint.mul(0.8), eq(mat, 5))).mul(mix(float(0.72), float(1), smoothstep(0.2, 1.8, v))),
    frame
  )
  const roughness = mix(mix(wallRough, float(0.06), glassMask), float(0.42), frame)
  const metalness = mix(wallMetal, float(0.08), glassMask)
  const roomGlowMod = mix(
    float(1),
    mix(float(0.65), float(1.25), clamp(roomV, 0, 1)).mul(float(1).sub(blinds.mul(0.35))),
    roomDetailFade
  )
  const nightTone = mix(u.windowLight, mix(vec3(1.0, 0.78, 0.42), vec3(0.95, 0.55, 0.35), h2), isChurch.mul(0.7))
  const glow = nightTone
    .mul(u.lightIntensity)
    .mul(u.night)
    .mul(lit)
    .mul(glassMask)
    .mul(glassVar.mul(0.8).add(0.4))
    .mul(roomGlowMod)
  const w = buildingWeather(u.wallWeather, weather)
  const ws = weatherSurface(
    { color, roughness, metalness, emissive: glow },
    w,
    p,
    nLocal.y,
    mix(float(1), float(0.3), glassMask)
  )

  // Screen-space procedural bump relief across masonry, planks, panels, corrugation, and window recesses.
  const stoneRoughRelief = mx_noise_float(p.mul(3.5)).mul(0.008).mul(stone.fade)
  let matBump: N = (wallRelief.bumpHeight as N).sub(0.5).mul(0.024).mul(reliefMask).add(courseBand.mul(0.022))
  matBump = matBump.add(eq(mat, 1).mul(brickJoint.mul(-0.028).add(brickCell.sub(0.5).mul(0.012).mul(brickMix))))
  matBump = matBump.add(eq(mat, 2).mul(plank.mul(-0.024)))
  matBump = matBump.add(
    eq(mat, 3).mul(
      stone.joint.mul(-0.032).add(stoneRoughRelief.mul(1.8)).add(stone.cell.sub(0.5).mul(0.014).mul(stone.fade))
    )
  )
  matBump = matBump.add(eq(mat, 4).mul(panel.mul(-0.032)))
  matBump = matBump.add(eq(mat, 6).mul(mx_noise_float(p.mul(2.5)).mul(0.008).mul(microFade)))
  matBump = matBump.add(eq(mat, 7).mul(corrWave.mul(0.02)))
  const winRecess = win
    .mul(-0.065)
    .add(frame.mul(0.03))
    .mul(float(1).sub(max(px, py)))
  const bumpHeight = matBump.mul(float(1).sub(win)).add(winRecess)

  const m = new MeshStandardNodeMaterial()
  m.colorNode = vec4(ws.color, 1)
  m.roughnessNode = specularAARoughnessNode(ws.roughness, 0.42)
  m.metalnessNode = ws.metalness
  m.emissiveNode = ws.emissive
  m.normalNode = bump(bumpHeight)
  applyContactAO(m, {
    heightNode: v,
    baseY: 0.15,
    height: 2.2,
    strength: 0.42,
    creviceStrength: 0.22,
    floor: 0.42
  })
  return m
}

/**
 * Roof and detail material: tiles, slates, shingles, standing-seam metal, thatch and concrete
 * patterns for roof surfaces (by `facade.w`), fixed colours for rooftop plant, glazing, chimneys,
 * metal, wood and railings (by `facade.x`, see `ROOF_PARTS`), with weather (snow settles here).
 * Pass `weather: null` for instanced details (global roof weather only). `shade` (float node) scales
 * the colour before weather, e.g. a per-instance shade: unlike a BatchedMesh instance colour, which
 * three.js multiplies in after `colorNode`, it leaves snow and ash untinted.
 */
export function createRoofMaterial(
  u: CityUniforms,
  weather: BuildingWeather | null,
  shade: N = float(1)
): MeshStandardNodeMaterial {
  const f = attribute('facade', 'vec4') as N
  const tint = attribute('tint', 'vec3') as N
  const ruv = uv() as N
  const p = positionLocal as N
  const part = f.x,
    mat = f.w
  const s = u.patternScale
  const roofMicroFade = float(1).sub(smoothstep(0.03, 0.1, max(fwidth(ruv.x), fwidth(ruv.y))))
  const tile = bond(ruv.x, ruv.y, s.mul(0.25), s.mul(0.32), s.mul(0.01))
  const tileShade = sin(fract(ruv.x.div(s.mul(0.25))).mul(Math.PI))
    .mul(0.18)
    .mul(tile.fade)
  const slate = bond(ruv.x, ruv.y, s.mul(0.35), s.mul(0.25), s.mul(0.012))
  const shingle = bond(
    ruv.x,
    ruv.y,
    s.mul(0.3).mul(hash(floor(ruv.y.div(s.mul(0.2))).add(16384)).add(0.6)),
    s.mul(0.2),
    s.mul(0.01)
  )
  const seamW = s.mul(0.5)
  const seamAa = fwidth(ruv.x).div(seamW).add(1e-4)
  const seam = smoothstep(float(0.47).sub(seamAa), float(0.47).add(seamAa), abs(fract(ruv.x.div(seamW)).sub(0.5))).mul(
    float(1).sub(smoothstep(0.1, 0.4, fwidth(ruv.x).div(seamW)))
  )
  const fibres = mx_noise_float(vec3(ruv.x.mul(9), ruv.y.mul(0.6), 3.1))
    .mul(0.18)
    .mul(roofMicroFade)
  const gravel = mx_noise_float(p.mul(3))
    .mul(0.05)
    .add(mx_noise_float(p.mul(0.2)).mul(0.08))
    .mul(roofMicroFade)
  let factor: N = float(1)
  factor = factor.add(eq(mat, 0).mul(tile.cell.sub(0.5).mul(0.18).add(tileShade).sub(tile.joint.mul(0.3))))
  factor = factor.add(eq(mat, 1).mul(slate.cell.sub(0.5).mul(0.16).sub(slate.joint.mul(0.35))))
  factor = factor.add(eq(mat, 2).mul(shingle.cell.sub(0.5).mul(0.2).sub(shingle.joint.mul(0.3))))
  factor = factor.add(eq(mat, 3).mul(seam.mul(0.25)))
  factor = factor.add(eq(mat, 4).mul(fibres))
  factor = factor.add(eq(mat, 5).mul(gravel))
  const roofRelief = worldMicroReliefNode({
    macroScale: 0.42,
    grainScale: 8.5,
    albedoContrast: 0.12,
    roughnessContrast: 0.1,
    fadeStart: 18,
    fadeEnd: 135
  })
  const roofReliefMask = float(1).sub(eq(part, 2).mul(0.85))
  const roofRough = mix(float(0.8), float(0.35), eq(mat, 3))
  const roofMetal = eq(mat, 3).mul(0.5)

  const isRoof = eq(part, 0)
  let color: N = tint.mul(factor).mul(isRoof)
  color = color.add(eq(part, 1).mul(vec3(0.6, 0.6, 0.58).mul(float(1).add(gravel))))
  const roofGlass = glassFresnelColorNode({
    interiorColor: '#0c1824',
    skyReflectColor: '#92b6d8',
    f0: 0.06,
    reflectStrength: 1.15
  }) as N
  const skylightCol = mix(roofGlass.mul(mix(float(1), float(0.3), u.night)), u.glass, 0.35)
  color = color.add(eq(part, 2).mul(skylightCol))
  const chimney = bond(p.x.add(p.z), p.y, float(0.24), float(0.075), float(0.008))
  color = color.add(eq(part, 3).mul(vec3(0.42, 0.2, 0.15).mul(float(1).sub(chimney.joint.mul(0.3)))))
  color = color.add(eq(part, 4).mul(vec3(0.55, 0.57, 0.58)))
  color = color.add(eq(part, 5).mul(vec3(0.24, 0.17, 0.11)))
  color = color.add(eq(part, 6).mul(vec3(0.12, 0.13, 0.14)))
  const paver = bond(p.x, p.z, s.mul(0.95), s.mul(0.6), s.mul(0.03))
  const paverCol = vec3(0.27, 0.28, 0.3).mul(
    float(1).add(paver.cell.sub(0.5).mul(0.24).mul(paver.fade)).sub(paver.joint.mul(0.45)).add(gravel.mul(0.7))
  )
  color = color.add(eq(part, 7).mul(paverCol))
  color = color.mul(mix(float(1), roofRelief.albedoMod as N, roofReliefMask.mul(0.85)))
  const baseRoughness = isRoof
    .mul(roofRough)
    .add(eq(part, 2).mul(0.07))
    .add(eq(part, 4).mul(0.4))
    .add(eq(part, 6).mul(0.35))
    .add(eq(part, 7).mul(0.85))
    .add(eq(part, 1).add(eq(part, 3)).add(eq(part, 5)).mul(0.9))
  const roughness = clamp(baseRoughness.add((roofRelief.roughnessMod as N).mul(roofReliefMask)), 0.05, 0.98)
  const metalness = isRoof.mul(roofMetal).add(eq(part, 2).mul(0.06)).add(eq(part, 4).mul(0.6)).add(eq(part, 6).mul(0.5))
  const glow = u.windowLight.mul(u.lightIntensity).mul(u.night).mul(eq(part, 2)).mul(0.5)
  const w = weather ? buildingWeather(u.roofWeather, weather) : u.roofWeather
  const ws = weatherSurface(
    { color: color.mul(shade), roughness, metalness, emissive: glow },
    w,
    p,
    (normalLocal as N).y
  )

  // Screen-space bump relief for roof tiles, slates, shingles, standing seams, thatch, concrete, chimneys, and pavers.
  let roofMatBump: N = float(0)
  roofMatBump = roofMatBump.add(eq(mat, 0).mul(tileShade.mul(0.025).sub(tile.joint.mul(0.018))))
  roofMatBump = roofMatBump.add(
    eq(mat, 1).mul(
      slate.joint.mul(-0.016).add(
        fract(ruv.y.div(s.mul(0.25)))
          .mul(0.012)
          .mul(slate.fade)
      )
    )
  )
  roofMatBump = roofMatBump.add(
    eq(mat, 2).mul(
      shingle.joint.mul(-0.014).add(
        fract(ruv.y.div(s.mul(0.2)))
          .mul(0.01)
          .mul(shingle.fade)
      )
    )
  )
  roofMatBump = roofMatBump.add(eq(mat, 3).mul(seam.mul(0.02)))
  roofMatBump = roofMatBump.add(eq(mat, 4).mul(fibres.mul(0.025)))
  roofMatBump = roofMatBump.add(eq(mat, 5).mul(gravel.mul(0.015)))
  const roofBump = isRoof
    .mul(roofMatBump)
    .add(eq(part, 1).mul(gravel.mul(0.012)))
    .add(eq(part, 3).mul(chimney.joint.mul(-0.014)))
    .add(eq(part, 7).mul(paver.joint.mul(-0.024).add(gravel.mul(0.012))))
    .add((roofRelief.bumpHeight as N).sub(0.5).mul(0.016).mul(roofReliefMask))

  const m = new MeshStandardNodeMaterial()
  m.colorNode = vec4(ws.color, 1)
  m.roughnessNode = specularAARoughnessNode(ws.roughness, 0.46)
  m.metalnessNode = ws.metalness
  m.emissiveNode = ws.emissive
  m.normalNode = bump(roofBump)
  if (weather === null) {
    // Instanced rooftop/balcony details share unit local Y in [0, 1]: ground base and darken undersides.
    applyContactAO(m, {
      space: 'local',
      baseY: 0,
      height: 0.38,
      strength: 0.42,
      creviceStrength: 0.3,
      floor: 0.4
    })
  } else {
    // Merged roofs span terrain elevation; apply ground-contact AO on vertical plaza apron skirts
    // and crevice/overhang AO across eave soffits, belfry louvers, and recessed trim.
    const apronSkirt = eq(part, 7).mul(float(1).sub(step(0.5, (normalLocal as N).y)))
    applyContactAO(m, {
      heightNode: mix(float(10), ruv.y, apronSkirt),
      baseY: 0.45,
      height: 0.45,
      strength: 0.35,
      creviceStrength: 0.32,
      floor: 0.45
    })
  }
  return m
}
