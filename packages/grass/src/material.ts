import {
  Color,
  DataTexture,
  DoubleSide,
  MeshPhysicalNodeMaterial,
  Vector2,
  Vector3,
  Vector4,
  type Node
} from 'three/webgpu'
import {
  Fn,
  Loop,
  abs,
  atan,
  attribute,
  clamp,
  color,
  cos,
  dot,
  faceDirection,
  float,
  fract,
  fwidth,
  hash,
  int,
  length,
  max,
  min,
  mix,
  modelWorldMatrix,
  mx_noise_float,
  normalize,
  positionGeometry,
  pow,
  select,
  sin,
  smoothstep,
  sqrt,
  step,
  texture,
  time,
  transformNormalToView,
  uniform,
  uniformArray,
  uv,
  varying,
  varyingProperty,
  vec2,
  vec3,
  vec4
} from 'three/tsl'
import { backlitSSSNode, contactAONode, specularAARoughnessNode } from 'threejs-sky'

/** Maximum number of simultaneous {@link Interactor}s. Extra ones are ignored. */
export const MAX_INTERACTORS = 16

/** Neutral grass map: full coverage (R=1), default height (G=0.5 → 1x). Bound when a field has no map. */
export const neutralGrassMap = new DataTexture(new Uint8Array([255, 128, 0, 255]), 1, 1)
neutralGrassMap.needsUpdate = true

/**
 * Creates the uniform set shared by a Grass field's materials. Grass calls this for you and drives the
 * values from `Grass.set()`; it is exported so the {@link GrassUniforms} type is documented in full.
 */
export function createGrassUniforms() {
  return {
    /** Blade colour at the root (from `baseColor`). */
    baseColor: uniform(new Color()),
    /** Blade colour at the tip (from `tipColor`). */
    tipColor: uniform(new Color()),
    /** Per-blade brightness variation, 0..1. */
    colorVariation: uniform(0),
    /** Field-scale light/dark and dry patches, 0..1. */
    patchiness: uniform(0),
    /** Back-lit glow strength. */
    translucency: uniform(0),
    /** Base surface roughness (0..1; modulated across veins and dry blades). */
    roughness: uniform(0.5),
    /** Blade height in metres. */
    bladeHeight: uniform(0),
    /** Blade base width in metres. */
    bladeWidth: uniform(0),
    /** Hard ceiling on blade height in metres. */
    maxBladeHeight: uniform(1e6),
    /** Radius around camera inside which blades shrink/fade smoothly (metres; 0 = off). */
    cameraClearance: uniform(0),
    /** World-space origin of the tangent frame (`frame.origin - origin`). */
    frameOrigin: uniform(new Vector3()),
    /** Unit east (+X) axis of the tangent frame in world space. */
    frameEast: uniform(new Vector3(1, 0, 0)),
    /** Unit up (+Y) axis of the tangent frame in world space. */
    frameUp: uniform(new Vector3(0, 1, 0)),
    /** Unit south (+Z = -north) axis of the tangent frame in world space. */
    frameSouth: uniform(new Vector3(0, 0, 1)),
    /** Natural droop, 0..1. */
    curvature: uniform(0),
    /** Resistance to wind and interaction (never below 0.05). */
    stiffness: uniform(1),
    /** Normalised XZ wind direction. */
    windDirection: uniform(new Vector2(1, 0)),
    /** How far blades bend in the wind. */
    windStrength: uniform(0),
    /** Gust noise frequency (1/metres). */
    windScale: uniform(0),
    /** Gust travel speed. */
    windSpeed: uniform(0),
    /** The four LOD distances (x, y, z, w = LOD 0..3). */
    lodDistances: uniform(new Vector4()),
    /** The four LOD density fractions (x, y, z, w = LOD 0..3). */
    lodDensities: uniform(new Vector4(1, 1, 1, 1)),
    /** Radius with grass; blades fade over its last 15%. */
    maxDistance: uniform(0),
    /** 1 tints grass by LOD, 0 = normal shading. */
    debugLods: uniform(0),
    /** Position LOD/fades are measured from. Set from the Grass camera on the CPU so shadow passes
     *  (which render from the light) see exactly the same blades as the main view. */
    viewPosition: uniform(new Vector3()),
    /** Direction *towards* the sun. Drives back-lit translucency. */
    sunDirection: uniform(new Vector3(0.4, 0.8, 0.3).normalize()),
    /** Sun colour × intensity. */
    sunColor: uniform(new Color(1, 1, 1)),
    /** minX, minZ, sizeX, sizeZ of the grass map in world space. */
    mapBounds: uniform(new Vector4(-1e6, -1e6, 2e6, 2e6)),
    /** Grass map texture (R = coverage, G = height); a neutral 1×1 texture when there is none. */
    map: texture(neutralGrassMap),
    /** Global multiplier on interactor push. */
    interactionStrength: uniform(1),
    /** xyz = world position, w = radius (0 = unused slot). */
    interactors: uniformArray(
      Array.from({ length: MAX_INTERACTORS }, () => new Vector4()),
      'vec4'
    ),
    /** Number of active entries in `interactors`. */
    interactorCount: uniform(0, 'int')
  }
}

/** Shader uniforms of a Grass field (`grass.uniforms`). Each entry is a TSL uniform/texture node. */
export type GrassUniforms = ReturnType<typeof createGrassUniforms>

/** TSL nodes returned by `grass.mapNode()`. */
export interface GrassMapSample {
  /** 0 = no grass, 1 = full coverage. 1 outside the map. */
  coverage: Node<'float'>
  /** Height multiplier, 0..2 (1 = preset height). 1 outside the map. */
  height: Node<'float'>
}

/**
 * Samples the grass map at a world XZ position. Outside the map: full coverage, 1x height.
 * Usable in any material — e.g. to show dirt on terrain where grass was erased.
 */
export function sampleGrassMap(u: GrassUniforms, worldXZ: Node<'vec2'>, vertexStage = false): GrassMapSample {
  const mapUv = worldXZ.sub(u.mapBounds.xy).div(u.mapBounds.zw)
  const inMap = step(0, mapUv.x).mul(step(mapUv.x, 1)).mul(step(0, mapUv.y)).mul(step(mapUv.y, 1))
  const s = vertexStage ? u.map.sample(mapUv).level(float(0)) : u.map.sample(mapUv)
  return { coverage: mix(float(1), s.r, inMap), height: mix(float(1), s.g.mul(2), inMap) }
}

/** Wind uniforms shared by grass and corn. */
export type WindUniforms = Pick<GrassUniforms, 'windDirection' | 'windScale' | 'windSpeed'>

/**
 * Wind at a world XZ position: `gust` (0..1) and a sideways `swirl` (XZ). Every vertex evaluates this, so it is
 * one noise call plus cheap trigonometry:
 * - gusts: domain-warped scrolling noise, shaped so calm troughs separate distinct gust fronts
 * - a travelling ripple along the wind direction
 * - sideways swirl, so fields don't sway in lockstep
 */
export function windGust(u: WindUniforms, xz: Node<'vec2'>) {
  const windUv0 = xz.mul(u.windScale).sub(u.windDirection.mul(time.mul(u.windSpeed)))
  const warp = vec2(sin(windUv0.y.mul(1.7).add(time.mul(0.23))), sin(windUv0.x.mul(1.3).sub(time.mul(0.31)))).mul(0.35)
  const gustNoise = mx_noise_float(windUv0.add(warp))
  const ripple = sin(dot(xz, u.windDirection).mul(u.windScale.mul(9)).sub(time.mul(u.windSpeed).mul(5)))
  const gust = clamp(smoothstep(-0.25, 0.7, gustNoise).mul(0.8).add(ripple.mul(0.2)).add(0.1), 0, 1)
  const across = vec2(u.windDirection.y.negate(), u.windDirection.x)
  const swirl = across.mul(
    sin(dot(xz, across).mul(u.windScale.mul(6)).add(time.mul(u.windSpeed).mul(1.7)).add(gustNoise.mul(3)))
      .mul(0.25)
      .mul(gust)
  )
  return { gust, swirl }
}

/**
 * Fraction (0..1) of full blade density at `dist` metres from the camera: the four LODs, piecewise-linear.
 * Continuous in distance, so thinning happens blade-by-blade instead of popping at tile boundaries.
 */
export function lodDensityNode(u: GrassUniforms, dist: Node<'float'>) {
  const d = u.lodDistances
  const k = u.lodDensities
  const seg = (a: any, b: any) =>
    dist
      .sub(a)
      .div(max(b.sub(a), 1e-3))
      .clamp(0, 1)
  return mix(mix(mix(k.x, k.y, seg(d.x, d.y)), k.z, seg(d.y, d.z)), k.w, seg(d.z, d.w))
}

const LOD_COLORS = [new Color('#ff4d4d'), new Color('#ffd23f'), new Color('#4dd96b'), new Color('#4da6ff')]

/**
 * One material, two shapes:
 *  - blades: tapered strips, yaw baked per instance
 *  - billboards: view-facing quads cut into a clump of strands in the fragment shader
 *
 * Instance attributes (filled by Grass tiles):
 *  aOffset = (x, y, z) local to tile, w = yaw
 *  aParams = heightScale, widthScale, rank (0..1, LOD thinning order), seed (0..1)
 *  aPatch  = field-scale brightness, dryness and flow-field noise (static, so baked on the CPU instead of per vertex)
 */
export function createGrassMaterial(u: GrassUniforms, type: 'blades' | 'billboards') {
  const billboard = type === 'billboards'
  const aOffset = attribute('aOffset', 'vec4')
  const aParams = attribute('aParams', 'vec4')
  const aPatch = attribute('aPatch', 'vec3')
  const aColorNode = Fn((builder: { geometry?: { hasAttribute(name: string): boolean } }) =>
    builder.geometry?.hasAttribute('aColor') ? attribute('aColor', 'vec3') : vec3(1, 1, 1)
  )() as Node<'vec3'>
  const seed = aParams.w
  const t = positionGeometry.y // 0 at root, 1 at tip

  const toFrameLocal = (p: Node<'vec3'>) => {
    const d = p.sub(u.frameOrigin)
    return vec3(dot(d, u.frameEast), dot(d, u.frameUp), dot(d, u.frameSouth))
  }
  const rootWorld = modelWorldMatrix.mul(vec4(aOffset.xyz, 1)).xyz
  const root = toFrameLocal(rootWorld)
  const viewLocal = toFrameLocal(u.viewPosition)
  const toView = viewLocal.xz.sub(root.xz)
  // 3D, so LOD, thinning and fade follow the camera's height too (common 105); the CPU tile stream matches.
  const dist = length(viewLocal.sub(root))

  const d = u.lodDistances
  const density = lodDensityNode(u, dist)
  const thin = float(1).sub(smoothstep(density.mul(0.75), density, aParams.z))
  // Cap lateral thickening so mid-far LOD blades/billboards never bloat into dark dots.
  const widthCompensation = min(density.max(0.05).sqrt().reciprocal(), float(billboard ? 2.4 : 2.8))
  const lodIndex = step(d.y, dist).add(step(d.z, dist)).add(step(d.w, dist))

  // Smoothly taper far LOD 2-3 blade contrast and gently settle height/width into the meadow terrain
  // without collapsing midground grass height.
  const farStart = d.x.max(8)
  const farEnd = max(d.z, farStart.add(10))
  const vertexFarness = smoothstep(farStart, farEnd, dist)
  const midStart = d.y
  const midEnd = max(d.w, midStart.add(10))
  const vertexFarLod = smoothstep(midStart, midEnd, dist)
  const farHeightStart = max(d.z, midStart.add(8))
  const farHeightEnd = max(midEnd, u.maxDistance.mul(0.95))
  const heightTaper = mix(float(1), float(0.72), smoothstep(farHeightStart, farHeightEnd, dist))
  const widthTaper = mix(float(1), float(0.78), smoothstep(farHeightStart, farHeightEnd, dist))

  // Grass map: R = coverage, G = height. Blades thin out *and* shorten towards map edges,
  // so painted borders look like grass growing out rather than a hard cut.
  const map = sampleGrassMap(u, root.xz, true)
  const covered = float(1).sub(smoothstep(map.coverage.sub(0.08), map.coverage, fract(seed.mul(13.37))))
  const edgeTaper = mix(float(0.3), float(1), smoothstep(0, 0.75, map.coverage))

  const distanceFade = float(1).sub(smoothstep(u.maxDistance.mul(0.76), u.maxDistance, dist))
  const clr = max(u.cameraClearance, 1e-4)
  const camDelta = viewLocal.sub(root)
  const camDist = length(vec3(camDelta.x, camDelta.y.mul(0.4), camDelta.z))
  const clearanceFade = select(u.cameraClearance.greaterThan(0), smoothstep(clr.mul(0.35), clr, camDist), float(1))
  const fade = thin.mul(covered).mul(distanceFade).mul(clearanceFade)

  const height = min(u.bladeHeight.mul(aParams.x).mul(map.height), u.maxBladeHeight)
    .mul(edgeTaper)
    .mul(heightTaper)
    .mul(fade)
  const width = billboard
    ? u.bladeHeight.mul(1.35).mul(aParams.y).mul(widthCompensation).mul(widthTaper).mul(fade)
    : u.bladeWidth.mul(aParams.y).mul(widthCompensation).mul(widthTaper).mul(fade)

  const yaw = billboard ? atan(toView.x, toView.y) : aOffset.w
  const facing = vec2(sin(yaw), cos(yaw))
  // Blades twist a little along their length, so each catches light differently from root to tip.
  const twistedYaw = billboard ? yaw : yaw.add(fract(seed.mul(3.7)).sub(0.5).mul(1.6).mul(t))
  const facingT = vec2(sin(twistedYaw), cos(twistedYaw))
  const sideT = vec2(cos(twistedYaw), sin(twistedYaw).negate())

  const { gust, swirl } = windGust(u, root.xz)

  const interaction = Fn(() => {
    const push = vec2(0).toVar()
    Loop({ start: int(0), end: u.interactorCount, type: 'int', condition: '<' }, ({ i }) => {
      const it = u.interactors.element(i) as any
      const radius = max(it.w, 1e-4)
      const itLocal = toFrameLocal(it.xyz)
      const delta = root.xz.sub(itLocal.xz)
      const falloff = float(1).sub(smoothstep(radius.mul(0.35), radius, length(delta)))
      const gate = step(1e-4, it.w).mul(float(1).sub(smoothstep(radius, radius.mul(2), abs(root.y.sub(itLocal.y)))))
      push.addAssign(normalize(delta.add(1e-5)).mul(falloff.mul(gate)))
    })
    return push.mul(u.interactionStrength)
  })

  // How far (0..0.97) and which way each blade's tip is bent; shared by position and normals.
  const r = fract(seed.mul(7.1))
  // Blades lie along a meandering flow field (brushed swirls), which the prevailing wind
  // pulls further downwind the stronger it blows.
  const flowAngle = aPatch.z.mul(1.6)
  const flowDir = vec2(
    u.windDirection.x.mul(cos(flowAngle)).sub(u.windDirection.y.mul(sin(flowAngle))),
    u.windDirection.x.mul(sin(flowAngle)).add(u.windDirection.y.mul(cos(flowAngle)))
  )
  const comb = clamp(u.windStrength.mul(0.6).add(0.35), 0, 0.85)
  const droopDir = normalize(mix(facing, flowDir, comb))
  const droop = droopDir.mul(u.curvature.mul(r.mul(r).mul(1.5).add(0.25))) // most blades stand, a few flop over
  const flutterRate = fract(seed.mul(13.1)).mul(2.5).add(2.5)
  const flutter = sin(time.mul(flutterRate).add(seed.mul(40))).mul(gust.mul(0.1).add(0.05))
  const wind = u.windDirection
    .mul(gust.add(0.15).add(flutter))
    .add(swirl)
    .add(facing.mul(flutter.mul(0.5)))
    .mul(u.windStrength)
  const bendVec = Fn(() => droop.add(wind.div(u.stiffness)).add(interaction().mul(2.2)))()

  // Wind, bending and the blade frame are computed once per vertex inside `position` and handed to
  // the fragment stage through these varyings. Deriving separate varyings from the same node graph
  // would make TSL re-evaluate the noise and interactor loop for each of them.
  const vWind = varyingProperty('vec4', 'vGrassWind') // bend direction xz, bend amount, gust
  const vFrame = varyingProperty('vec4', 'vGrassFrame') // facing xz, side xz (twisted)
  const vExtra = varyingProperty('vec4', 'vGrassExtra') // LOD index, farness, farLod, dryBlade

  const dryBlade = smoothstep(0.86, 0.9, fract(seed.mul(53.17))) // ~12% dry yellow-tan straw blades

  const position = Fn(() => {
    const bend = bendVec.toVar()
    const amount = min(length(bend), 0.97).toVar()
    const bendDir = bend.div(max(length(bend), 1e-4)).toVar()
    vWind.assign(vec4(bendDir, amount, gust))
    vFrame.assign(vec4(facingT, sideT))
    // 0 near, 1 far: per-blade detail fades so the distant field reads as a soft carpet, not noise.
    vExtra.assign(vec4(lodIndex, vertexFarness, vertexFarLod, dryBlade))

    // Bend the tip along `bendDir` while (approximately) preserving blade length.
    const offset = bendDir.mul(amount)
    // Folded blade: the midrib (uv.x = 0.5) sits slightly behind the edges for a shallow curved trough.
    const midrib = float(1).sub(abs(uv().x.mul(2).sub(1)))
    const fold = billboard ? vec2(0) : facingT.mul(midrib.mul(width).mul(-0.18))
    const xz = sideT
      .mul(positionGeometry.x.mul(width))
      .add(fold)
      .add(offset.mul(t.mul(t).mul(height)))
    const y = t.mul(height).mul(sqrt(float(1).sub(amount.mul(amount))))
    return aOffset.xyz.add(vec3(xz.x, y, xz.y))
  })

  // Static per-blade extras for the fragment stage: large-scale light/dark and dry patches.
  const patches = varying(vec2(aPatch.x, aPatch.y))
  const biomeTint = varying(aColorNode, 'vGrassColor')
  const farness = vExtra.y
  const farLod = vExtra.z
  const dryMask = vExtra.w.mul(float(1).sub(farness))

  // Gusts tilt normals downwind, so moving light/dark bands show the wind crossing the field.
  const windTilt = vec3(u.windDirection.x, 0, u.windDirection.y).mul(vWind.w.mul(u.windStrength).mul(0.85))
  const billboardNormal = Fn(() => {
    const side3 = vec3(vFrame.z, 0, vFrame.w)
    const uSigned = uv().x.mul(2).sub(1)
    const tuftCurve = mix(vec3(0, 1, 0).sub(side3.mul(uSigned.mul(0.28))), vec3(0, 1, 0), farness)
    return normalize(tuftCurve.add(windTilt))
  })
  const bladeNormal = Fn(() => {
    // The front face tilts up as the blade bends towards it.
    const facing3 = normalize(vec3(vFrame.x, dot(vFrame.xy, vWind.xy).mul(vWind.z).mul(t).mul(1.5), vFrame.y))
    const side3 = vec3(vFrame.z, 0, vFrame.w)
    // Soft curved cross-section across the blade width (smoothstep fold; no hard sign() crease).
    const uSigned = uv().x.mul(2).sub(1)
    const curve = mix(uSigned, smoothstep(-0.35, 0.35, uSigned).mul(2).sub(1), 0.38)
    const folded = normalize(facing3.sub(side3.mul(curve.mul(0.42)))).mul(faceDirection)
    // Ramp smoothly towards the upward meadow surface normal so distant blades never pepper.
    const upBias = mix(float(0.42), float(0.95), max(farness.mul(0.75), farLod))
    return normalize(mix(folded, vec3(0, 1, 0).add(windTilt), upBias))
  })

  const bladeVeins = (x: Node<'float'>) => {
    const veinFade = billboard
      ? float(0)
      : float(1)
          .sub(smoothstep(0.06, 0.24, fwidth(x)))
          .mul(float(1).sub(farness))
    const midribGlow = float(1).sub(smoothstep(0, 0.14, abs(x.sub(0.5))))
    const veins = cos(x.sub(0.5).mul(Math.PI * 14))
      .mul(0.5)
      .add(0.5)
    return { veinFade, midribGlow, veins }
  }

  const STRAND_COUNT = 9

  const albedo = Fn(() => {
    const x = uv().x
    const tipT = t.toVar()
    const coverage = float(1).toVar()
    const strandShade = float(1).toVar()
    const strandDry = dryMask.toVar()
    const strandAcross = x.mul(2).sub(1).toVar()

    if (billboard) {
      // Staggered curved multi-blade tuft silhouette with smooth fwidth / alpha-to-coverage edges.
      // Derivative footprint is hoisted outside the loop so fwidth runs once in uniform control flow.
      const px = max(fwidth(x).add(fwidth(t).mul(0.55)), 1e-4).toVar()
      const bestCov = float(0).toVar()
      const bestTip = t.toVar()
      const bestShade = float(1).toVar()
      const bestDry = float(0).toVar()
      const bestAcross = float(0).toVar()
      const baseHalfW = clamp(u.bladeWidth.div(max(u.bladeHeight, 0.05)).mul(0.34), 0.028, 0.058).toVar()

      Loop({ start: int(0), end: int(STRAND_COUNT), type: 'int', condition: '<' }, ({ i }) => {
        const fi = float(i)
        const slot = fract(fi.mul(5 / STRAND_COUNT)).add(0.5 / STRAND_COUNT)
        const isFront = step(4.5, fi)
        const rPos = hash(fi.mul(131).add(17).add(seed.mul(4093)))
        const rLean = hash(fi.mul(263).add(53).add(seed.mul(3571)))
        const rHeight = hash(fi.mul(389).add(97).add(seed.mul(2999)))
        const rDry = hash(fi.mul(503).add(149).add(seed.mul(2311)))

        const baseX = mix(float(0.24), float(0.76), slot).add(rPos.sub(0.5).mul(0.08))
        const fan = slot.sub(0.5).mul(0.44).add(rLean.sub(0.5).mul(0.22))
        const curveX = baseX.add(fan.mul(t.mul(0.42).add(t.mul(t).mul(0.58))))
        const centerArch = float(1).sub(abs(slot.sub(0.5)).mul(0.55))
        const bladeH = clamp(centerArch.mul(0.62).add(rHeight.mul(0.36)), 0.34, 0.98)
        const bt = clamp(t.div(bladeH), 0, 1)
        const taper = pow(max(float(1).sub(bt), 0.002), 0.72).mul(float(1).sub(smoothstep(0.92, 1, bt)))
        const halfW = baseHalfW.mul(taper).mul(float(0.72).add(min(float(1), bt.div(0.22)).mul(0.28)))

        const dx = halfW.sub(abs(x.sub(curveX)))
        const dy = bladeH.sub(t).mul(0.4)
        const sd = min(dx, dy)
        const cov = smoothstep(px.negate(), px, sd)
        const layerW = smoothstep(0.2, 0.8, cov)

        bestCov.assign(max(bestCov, cov))
        bestTip.assign(mix(bestTip, bt, layerW))
        bestShade.assign(mix(bestShade, mix(mix(float(0.78), float(1), isFront), float(1), farness), layerW))
        bestDry.assign(mix(bestDry, smoothstep(0.86, 0.9, rDry), layerW))
        bestAcross.assign(mix(bestAcross, clamp(x.sub(curveX).div(max(halfW, 1e-4)), -1, 1), layerW))
      })

      coverage.assign(bestCov)
      tipT.assign(bestTip)
      strandShade.assign(bestShade)
      strandDry.assign(bestDry.mul(float(1).sub(farness)))
      strandAcross.assign(bestAcross)
    } else {
      // Subpixel edge & tip anti-aliasing: softly feather lateral blade margins and sharp tips
      // over ~1 screen pixel so thin blades never stair-step.
      const edgeDist = float(0.5).sub(abs(x.sub(0.5)))
      const edgePx = max(fwidth(x).mul(0.85), 1e-4)
      const edgeCov = smoothstep(float(0), edgePx, edgeDist)
      const tipDist = float(1).sub(t)
      const tipPx = max(fwidth(t).mul(1.25), 0.015)
      const tipCov = smoothstep(float(0), tipPx, tipDist)
      const rawCov = edgeCov.mul(tipCov)
      coverage.assign(mix(rawCov, max(rawCov, float(0.28).mul(tipCov)), farness.mul(0.65)))
    }

    const variation = float(1).add(
      fract(seed.mul(91.7)).sub(0.5).mul(2).mul(u.colorVariation).mul(float(1).sub(farness))
    )
    const bladeGrad = mix(u.baseColor, u.tipColor, pow(tipT, 1.2)).mul(variation)
    const meadowAvg = mix(u.baseColor, u.tipColor, 0.55)
    let c: any = mix(bladeGrad, meadowAvg, max(farness.mul(0.55), farLod.mul(0.85)))

    // Longitudinal veins & subtle midrib highlight on close-up blades.
    const { veinFade, midribGlow, veins } = bladeVeins(x)
    const localMidrib = billboard ? float(1).sub(smoothstep(0, 0.38, abs(strandAcross))) : midribGlow
    c = c.mul(mix(float(1), mix(float(0.91), float(1.08), veins), veinFade.mul(0.85)))
    c = mix(
      c,
      c.mul(vec3(1.12, 1.15, 0.88)),
      localMidrib.mul(0.28).mul(billboard ? float(1).sub(farness).mul(0.5) : veinFade)
    )

    // Mix ~12% dry yellow-tan straw blades from seed (faded out cleanly with distance).
    const strawBase = mix(u.baseColor.rgb.mul(vec3(1.35, 1.05, 0.45)), vec3(0.2, 0.14, 0.045), 0.72)
    const strawTip = mix(u.tipColor.rgb.mul(vec3(1.25, 1.05, 0.45)), vec3(0.48, 0.36, 0.12), 0.72)
    const straw = mix(strawBase, strawTip, pow(tipT, 0.85)).mul(variation)
    c = mix(c, straw, strandDry).mul(biomeTint)

    // Field-scale variation: brighter/darker patches and sun-dried yellowish areas.
    c = c.mul(float(1).add(patches.x.mul(u.patchiness).mul(0.7)))
    c = mix(c, c.mul(vec3(1.3, 1.12, 0.55)), smoothstep(0.05, 0.55, patches.y).mul(u.patchiness))
    // Bent blades catch more sky light near the camera, fading gently in distant LODs.
    c = c.mul(
      float(1).add(
        vWind.w
          .mul(u.windStrength)
          .mul(0.4)
          .mul(tipT)
          .mul(mix(float(1), float(0.4), farLod))
      )
    )
    // Dense grass softly occludes its own base near the camera, lifted from crushed 0.34 -> 0.48 and ramping to 1.0 far away.
    const rootAO = mix(float(0.48), float(1), farness)
    c = c.mul(mix(rootAO, float(1), smoothstep(0, 0.75, tipT))).mul(strandShade)

    const i = vExtra.x
    const lodColor = mix(
      mix(mix(color(LOD_COLORS[0]), color(LOD_COLORS[1]), step(0.5, i)), color(LOD_COLORS[2]), step(1.5, i)),
      color(LOD_COLORS[3]),
      step(2.5, i)
    )
    return vec4(mix(c, lodColor.mul(mix(float(0.4), float(1), tipT)), u.debugLods), coverage)
  })

  // Longitudinal vein roughness (~0.35-0.65): smoother waxy ribs/midrib, rougher grooves and dry straw.
  const roughnessNode = Fn(() => {
    const { veinFade, midribGlow, veins } = bladeVeins(uv().x)
    const waxy = veins.mul(0.7).add(midribGlow.mul(0.3))
    const veinRough = mix(u.roughness.add(0.11), u.roughness.sub(0.11), waxy)
    const baseRough = mix(u.roughness.add(0.06), veinRough, veinFade)
    const withDry = mix(baseRough, float(0.64), dryMask.mul(0.85))
    const withSheath = withDry.add(
      float(1)
        .sub(smoothstep(0, 0.35, t))
        .mul(0.04)
    )
    return specularAARoughnessNode(clamp(withSheath, 0.35, 0.72), 0.38)
  })

  // Thin blades transmit warm chlorophyll sunlight + wrap diffuse when backlit or grazing.
  const translucency = Fn(() => {
    const bladeAlbedo = mix(u.baseColor.rgb, u.tipColor.rgb, t).mul(biomeTint)
    const chlorophyll = mix(vec3(1.4, 1.35, 0.45), vec3(1.22, 1.0, 0.48), dryMask)
    const tint = bladeAlbedo.mul(chlorophyll).mul(u.sunColor.rgb)
    const strength = u.translucency
      .mul(0.58)
      .mul(pow(t, 1.35))
      .mul(mix(float(1), float(0.28), farLod))
      .mul(float(1).sub(u.debugLods))
    return backlitSSSNode({
      sunDir: u.sunDirection,
      strength,
      power: 2.5,
      tint
    })
  })

  const specularIntensity = Fn(() => {
    const close = billboard ? float(0.08) : float(0.13)
    const far = billboard ? float(0.025) : float(0.035)
    return mix(close, far, farness).mul(mix(float(1), float(0.35), dryMask))
  })

  // Physical only for its specular-intensity knob: grass has waxy specular, toned down at grazing
  // angles and distance so wide blades and hills never blow out white.
  const material = new MeshPhysicalNodeMaterial({
    side: DoubleSide,
    roughness: 0.5,
    metalness: 0,
    alphaToCoverage: true,
    alphaTest: billboard ? 0.08 : 0.04
  })
  const bladeContactAO = contactAONode({
    heightNode: t,
    height: 0.35,
    strength: 0.12,
    creviceStrength: 0.08,
    floor: 0.82
  })
  material.positionNode = position()
  material.normalNode = transformNormalToView(billboard ? billboardNormal() : bladeNormal())
  material.colorNode = albedo()
  material.roughnessNode = roughnessNode()
  material.aoNode = mix(bladeContactAO, float(1), farness)
  material.emissiveNode = translucency()
  material.specularIntensityNode = specularIntensity()
  material.specularColorNode = mix(u.tipColor, vec3(0.88, 0.92, 0.72), 0.16)
  return material
}
