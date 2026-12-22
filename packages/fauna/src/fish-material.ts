import { Color, MeshPhysicalNodeMaterial, Vector2, Vector3, Vector4, type Node } from 'three/webgpu'
import {
  abs,
  atan,
  attribute,
  cos,
  dFdx,
  dFdy,
  dot,
  exp,
  float,
  floor,
  fract,
  fwidth,
  hash,
  hue,
  length,
  luminance,
  max,
  mix,
  normalGeometry,
  normalView,
  normalViewGeometry,
  normalWorld,
  normalize,
  positionGeometry,
  positionView,
  positionWorld,
  pow,
  select,
  sign,
  sin,
  smoothstep,
  sqrt,
  step,
  uniform,
  vec2,
  vec3
} from 'three/tsl'
import { DEFAULT_STATES, deformBeforeInstancing, type MaterialStates } from './common.ts'
import type { FishMeshData } from './fish-geometry.ts'
import type { FishSpecies } from './fish-species.ts'

/**
 * Creates the uniforms of one species' fish material. The fauna classes create and drive these; the
 * function is exported so {@link FishUniforms} is documented in full.
 */
export function createFishUniforms() {
  return {
    /** Back colour. */
    back: uniform(new Color()),
    /** Belly colour. */
    belly: uniform(new Color()),
    /** Fin colour. */
    fin: uniform(new Color()),
    /** Stripe colour. */
    stripeColor: uniform(new Color()),
    /** Spot colour. */
    spotColor: uniform(new Color()),
    /** Iris colour. */
    eyeColor: uniform(new Color()),
    /** x = countershade, y = shade line. */
    shade: uniform(new Vector2()),
    /** x = count, y = width, z = direction, w = wobble. */
    stripes: uniform(new Vector4()),
    /** x = region min, y = region max, z = edge darkness. */
    stripeRegion: uniform(new Vector3()),
    /** x = density, y = size, z = region min, w = region max. */
    spots: uniform(new Vector4()),
    /** x = eye z, y = eye y, z = radius (mesh units). */
    eye: uniform(new Vector3()),
    /** x = mouth line y, y = mouth length (in s), z = body depth. */
    mouth: uniform(new Vector3()),
    /** x = amplitude, y = wave number (rad per body length), z = fin flutter. */
    swim: uniform(new Vector3()),
    /** x = iridescence, y = metalness, z = roughness. */
    surface: uniform(new Vector3()),
    /** x = wetness, y = snow, z = burn, w = damage. */
    states: uniform(new Vector4()),
    /** x = scale s-frequency, y = scale arc-frequency, z = scale bump strength, w = gill position s. */
    scales: uniform(new Vector4(48, 22, 0.8, 0.22)),
    /** x = gill mode (0 operculum, 1 shark slits), y = fin translucency, z = scale warp, w = bodyLength. */
    detail: uniform(new Vector4(0, 0.4, 0.01, 0.82)),
    /** x = underwater caustic intensity (0 = off), y = caustic animation time. */
    caustics: uniform(new Vector2(0, 0))
  }
}

/** Uniforms of a fish material (one per species). */
export type FishUniforms = ReturnType<typeof createFishUniforms>

/** Copies a species' pattern and swim style (and the face positions from its mesh) into the uniforms. */
export function applyFishSpecies(u: FishUniforms, species: FishSpecies, mesh: FishMeshData): void {
  const p = species.pattern
  u.back.value.set(p.back)
  u.belly.value.set(p.belly)
  u.fin.value.set(p.fin)
  u.stripeColor.value.set(p.stripes.color)
  u.spotColor.value.set(p.spots.color)
  u.eyeColor.value.set(p.eye)
  u.shade.value.set(p.countershade, p.shadeLine)
  u.stripes.value.set(p.stripes.count, p.stripes.width, p.stripes.direction, p.stripes.wobble)
  u.stripeRegion.value.set(p.stripes.region[0], p.stripes.region[1], p.stripes.edge)
  u.spots.value.set(p.spots.density, Math.min(0.25, p.spots.size), p.spots.region[0], p.spots.region[1])
  u.eye.value.set(...mesh.eye)
  u.mouth.value.set(mesh.mouth[0], mesh.mouth[1], species.shape.depth)
  u.swim.value.set(species.swim.amplitude, (Math.PI * 2) / Math.max(0.2, species.swim.wavelength), species.swim.flutter)
  u.surface.value.set(p.iridescence, p.metalness, p.roughness)

  const isShark = species.shape.tail.asymmetry > 0.2 ? 1 : 0
  const gillS = Math.min(0.32, Math.max(0.15, species.shape.eye.position + species.shape.eye.size * 2.2))
  const baseScaleFreq = species.shape.depth >= 0.3 ? 34 : 46
  const freqS = isShark
    ? 92
    : Math.max(30, Math.min(76, baseScaleFreq + p.metalness * 18 + (species.length < 0.2 ? 10 : 0)))
  const freqV = freqS * Math.max(0.28, species.shape.depth * 1.15)
  const scaleBump = isShark ? 0.3 : p.roughness > 0.5 ? 0.45 : Math.max(0.55, 0.92 - p.metalness * 0.35)
  const finTranslucency = isShark ? 0.14 : 0.42
  u.scales.value.set(freqS, freqV, scaleBump, gillS)
  u.detail.value.set(isShark, finTranslucency, isShark ? 0.002 : 0.011, species.shape.bodyLength)
}

/** Copies material states into the uniforms. */
export function applyStates(u: { states: { value: Vector4 } }, s: MaterialStates = DEFAULT_STATES): void {
  u.states.value.set(s.wetness, s.snow, s.burn, s.damage)
}

const band = (x: Node<'float'>, lo: Node<'float'>, hi: Node<'float'>) =>
  smoothstep(lo.sub(0.05), lo.add(0.05), x).mul(float(1).sub(smoothstep(hi.sub(0.05), hi.add(0.05), x)))

/**
 * The fish material: swimming as vertex + normal animation, overlapping procedural scale bumps, wet
 * mucus clearcoat, operculum crease & lateral line, spherical corneal eye dome, scale-warped markings,
 * and translucent rayed fins, all in TSL (no textures).
 *
 * Geometry attribute `fauna` = (s, h, part, w) (see `buildFishMesh`). Per-instance attributes:
 * `faunaMotion` = (tail-beat phase, amplitude scale, turning bend, fin phase) and `faunaLook` =
 * (hue shift, brightness, pattern phase, random). Body wave: lateral offset
 * `A(s)·sin(k·s − phase)` with `A` growing toward the tail, plus `bend·s²` while turning; `normalLocal`
 * is sheared consistently via `dx/dz` derivatives before instancing so specular highlights ripple as
 * the fish swims.
 */
export function createFishMaterial(u: FishUniforms): MeshPhysicalNodeMaterial {
  const m = new MeshPhysicalNodeMaterial()
  const f = attribute('fauna', 'vec4')
  const motion = attribute('faunaMotion', 'vec4')
  const look = attribute('faunaLook', 'vec4')
  const s = f.x,
    h = f.y,
    part = f.z,
    w = f.w
  const p = positionGeometry
  const nGeom = normalGeometry

  // --- swimming (position + consistent dx/dz normal transform before instancing) ---
  const envelope = s.mul(0.15).add(s.mul(s).mul(0.85))
  const wavePhase = s.mul(u.swim.y).sub(motion.x)
  const waveAmp = u.swim.x.mul(motion.y)
  const wave = sin(wavePhase).mul(envelope).mul(waveAmp)
  const bend = motion.z.mul(s.mul(s))
  const dEnvelopeDs = s.mul(1.7).add(0.15)
  const dWaveDs = cos(wavePhase).mul(u.swim.y).mul(envelope).add(sin(wavePhase).mul(dEnvelopeDs)).mul(waveAmp)
  const dBendDs = motion.z.mul(s).mul(2)
  // s = 0.5 - z => ds/dz = -1, so dx/dz = -(dWave/ds + dBend/ds).
  const dxdz = dWaveDs.add(dBendDs).negate()
  const paired = step(2.5, part).mul(step(part, 3.5))
  const flutter = sin(motion.w).mul(u.swim.z).mul(w).mul(paired).mul(0.05)
  deformBeforeInstancing(
    m,
    vec3(
      p.x
        .add(wave)
        .add(bend)
        .add(flutter.mul(sign(p.x))),
      p.y.add(flutter.mul(0.6)),
      p.z
    ),
    normalize(vec3(nGeom.x, nGeom.y, nGeom.z.sub(dxdz.mul(nGeom.x))))
  )

  // --- part masks & surface coordinates ---
  const isFin = step(0.5, part)
  const isBody = float(1).sub(isFin)
  const isTail = step(0.5, part).mul(step(part, 1.5))
  const isMedian = step(1.5, part).mul(step(part, 2.5))
  const isPaired = paired
  const bodyEnd = u.detail.w
  const gillS = u.scales.w
  const gillCurveS = gillS.add(h.mul(h).mul(0.042))
  const behindGill = smoothstep(gillCurveS.sub(0.015), gillCurveS.add(0.035), s)
  const beforeTail = float(1).sub(smoothstep(bodyEnd.sub(0.055), bodyEnd.add(0.015), s))
  const scaleZone = isBody.mul(behindGill).mul(beforeTail)

  // Cross-sectional arc around flank avoids stretching scales across dorsal/ventral curvature.
  const arc = atan(p.y, abs(p.x).add(1e-4)).div(Math.PI)
  const sc = vec2(s.mul(u.scales.x).add(100), arc.mul(u.scales.y).add(100))
  const cellA = floor(sc)
  const localA = fract(sc).sub(0.5)
  const scB = sc.add(0.5)
  const cellB = floor(scB)
  const localB = fract(scB).sub(0.5)

  // Staggered imbricated scales: each cell's coverage reaches 0 before ±0.5 so cell transitions are seamless.
  const dA = length(vec2(localA.x.mul(1.06), localA.y.mul(0.94)))
  const dB = length(vec2(localB.x.mul(1.06), localB.y.mul(0.94)))
  const covA = float(1).sub(smoothstep(0.4, 0.52, dA))
  const covB = float(1).sub(smoothstep(0.4, 0.52, dB))
  const domeA = sqrt(max(float(1).sub(pow(dA.div(0.52), 2)), 0))
    .mul(0.65)
    .add(smoothstep(-0.35, 0.42, localA.x).mul(0.35))
  const domeB = sqrt(max(float(1).sub(pow(dB.div(0.52), 2)), 0))
    .mul(0.65)
    .add(smoothstep(-0.35, 0.42, localB.x).mul(0.35))
  const aFront = step(cellA.x.add(0.5), cellB.x)
  const scaleHeight = mix(
    mix(domeA.mul(covA), domeB.mul(covB), covB),
    mix(domeB.mul(covB), domeA.mul(covA), covA),
    aFront
  )
  const cellIdA = cellA.x.add(cellA.y.mul(131))
  const cellIdB = cellB.x.add(cellB.y.mul(131)).add(7919)
  const activeCell = mix(mix(cellIdA, cellIdB, step(0.5, covB)), mix(cellIdB, cellIdA, step(0.5, covA)), aFront)
  const scaleRand = hash(activeCell)
  const scaleRand2 = hash(activeCell.add(37))
  const scalePx = max(fwidth(sc.x), fwidth(sc.y))
  const scaleAA = float(1).sub(smoothstep(0.18, 0.75, scalePx))
  const scaleAO = float(1).sub(float(1).sub(scaleHeight).mul(0.14).mul(scaleZone).mul(scaleAA))

  // --- operculum crease / shark gill slits, lateral line & mouth cleft ---
  const dGill = s.sub(gillCurveS)
  const operMask = band(h, float(-0.78), float(0.52)).mul(isBody).mul(float(1).sub(u.detail.x))
  const operPlate = smoothstep(-0.03, -0.006, dGill).mul(float(1).sub(smoothstep(-0.005, 0.004, dGill)))
  const gillCrease = exp(pow(dGill.div(0.0045), 2).negate()).mul(operMask)
  const slitPhase = s.sub(gillS).mul(68).add(h.mul(1.1))
  const sharkSlits = exp(pow(abs(fract(slitPhase).sub(0.5)).mul(4.5), 2).negate())
    .mul(band(s, gillS.sub(0.005), gillS.add(0.065)))
    .mul(band(h, float(-0.35), float(0.22)))
    .mul(isBody)
    .mul(u.detail.x)
  const operBump = operPlate.mul(0.45).mul(operMask).sub(gillCrease.mul(0.95)).sub(sharkSlits.mul(0.75))
  const gillShadow = max(gillCrease, sharkSlits)

  const latH = float(0.08).add(sin(s.div(max(bodyEnd, 0.2)).mul(Math.PI)).mul(0.1))
  const latZone = isBody
    .mul(behindGill)
    .mul(float(1).sub(smoothstep(bodyEnd.sub(0.08), bodyEnd, s)))
    .mul(float(1).sub(u.detail.x))
  const latGroove = exp(pow(abs(h.sub(latH)).div(0.018), 2).negate()).mul(latZone)

  const mouthMask = float(1)
    .sub(smoothstep(0.003, 0.009, abs(p.y.sub(u.mouth.x))))
    .mul(float(1).sub(smoothstep(u.mouth.y.sub(0.012), u.mouth.y.add(0.004), s)))
    .mul(isBody)

  // --- fin rays ---
  const tailPivotZ = float(0.5).sub(bodyEnd)
  const tailAngle = atan(p.y, max(tailPivotZ.sub(p.z), 0.02))
  const medianRayCoord = s.mul(68).sub(w.mul(4.5))
  const pairedRayCoord = s.mul(78).add(w.mul(2.5))
  const rayCoord = isTail.mul(tailAngle.mul(44)).add(isMedian.mul(medianRayCoord)).add(isPaired.mul(pairedRayCoord))
  const finRay = pow(max(cos(rayCoord).mul(0.5).add(0.5), 1e-4), 2.2)
  const rayFilter = float(1).sub(smoothstep(0.25, 1.2, fwidth(rayCoord)))
  const rayFade = smoothstep(0.02, 0.2, w).mul(float(1).sub(w.mul(0.22)))
  const rayBump = finRay.mul(rayFilter).mul(rayFade).mul(isFin)

  // --- scale-warped colour & markings ---
  const sMark = s.add(scaleRand.sub(0.5).mul(u.detail.z).mul(scaleZone))
  const hMark = h.add(scaleRand2.sub(0.5).mul(u.detail.z.mul(2.2)).mul(scaleZone))

  const shaded = mix(u.belly, u.back, smoothstep(u.shade.y.sub(0.3), u.shade.y.add(0.3), hMark))
  let col: Node<'vec3'> = mix(u.back, shaded, u.shade.x)

  // Stripes: bars across (direction 0) or lines along (1) the body, optionally wavy.
  const st = u.stripes
  const coord = mix(sMark, hMark.mul(0.5), st.z)
    .add(st.w.mul(sin(mix(hMark, sMark, st.z).mul(9))))
    .add(look.z.mul(0.04))
  const wave01 = cos(coord.mul(st.x).mul(Math.PI * 2))
    .mul(0.5)
    .add(0.5)
  const thr = float(1).sub(st.y)
  const stripe = smoothstep(thr.sub(0.04), thr.add(0.04), wave01)
  const onStripes = step(0.5, st.x).mul(band(hMark, u.stripeRegion.x, u.stripeRegion.y))
  const edge = smoothstep(thr.sub(0.3), thr.sub(0.04), wave01).sub(stripe).max(0).mul(u.stripeRegion.z)
  col = mix(col, u.stripeColor, stripe.mul(onStripes).mul(isBody))
  col = col.mul(float(1).sub(edge.mul(onStripes).mul(isBody).mul(0.9)))

  // Spots: one jittered spot per cell (cell coordinates kept positive for the integer hash).
  const sp = u.spots
  const q = vec2(sMark, hMark.mul(u.mouth.z).mul(0.5)).mul(sp.x).add(look.z.mul(7)).add(100)
  const cell = floor(q)
  const seed = cell.x.add(cell.y.mul(157))
  const jitter = vec2(hash(seed), hash(seed.add(31)))
    .mul(0.5)
    .add(0.25)
  const d = length(fract(q).sub(jitter))
  const spot = float(1)
    .sub(smoothstep(sp.y.mul(0.75), sp.y, d))
    .mul(step(hash(seed.add(71)), 0.8))
    .mul(step(0.5, sp.x))
    .mul(band(hMark, sp.z, sp.w))
  col = mix(col, u.spotColor, spot.mul(isBody))

  // Fins: pigmented bony rays + lighter translucent inter-ray membrane toward the margin.
  const membraneGlow = u.fin.mul(1.32).add(vec3(0.06, 0.16, 0.19))
  const finWeb = mix(u.fin.mul(0.74), membraneGlow, float(1).sub(finRay.mul(0.75)).mul(u.detail.y))
  const finCol = mix(col, finWeb, smoothstep(0, 0.35, w).mul(0.88))
  col = mix(col, finCol, isFin)

  // Scale micro-shading, operculum crease, lateral line & mouth line.
  col = col.mul(float(1).add(scaleRand.sub(0.5).mul(0.07).mul(scaleZone).mul(scaleAA)))
  col = col.mul(scaleAO)
  col = col.mul(float(1).sub(gillShadow.mul(0.52)))
  col = col.mul(float(1).sub(latGroove.mul(0.14)))
  col = col.mul(float(1).sub(mouthMask.mul(0.75)))

  // Eye (orbital ring, fibrous iris, jet-black pupil).
  const eVec = vec2(p.z.sub(u.eye.x), p.y.sub(u.eye.y))
  const eNorm = eVec.div(max(u.eye.z, 1e-4))
  const eRad2 = dot(eNorm, eNorm)
  const eRad = sqrt(max(eRad2, 1e-6))
  const eyeMask = float(1)
    .sub(smoothstep(0.92, 1.02, eRad))
    .mul(isBody)
  const eyeRing = smoothstep(0.82, 0.92, eRad)
    .mul(float(1).sub(smoothstep(0.98, 1.08, eRad)))
    .mul(isBody)
  const safeEx = select(abs(eNorm.x).lessThan(1e-4), float(1e-4), eNorm.x)
  const irisFibers = sin(atan(eNorm.y, safeEx).mul(22)).mul(0.07).add(1)
  const iris = float(1)
    .sub(smoothstep(0.84, 0.96, eRad))
    .mul(isBody)
  const pupil = float(1)
    .sub(smoothstep(0.44, 0.54, eRad))
    .mul(isBody)
  col = col.mul(float(1).sub(eyeRing.mul(0.55)))
  col = mix(col, u.eyeColor.mul(irisFibers), iris)
  col = mix(col, vec3(0.008, 0.009, 0.012), pupil)

  // Per-fish variety, optional underwater dorsal caustics, then weathering states.
  col = hue(col, look.x).mul(look.y)
  const caustT = u.caustics.y
  const cUv1 = positionWorld.xz.mul(1.8).add(vec2(caustT.mul(0.32), caustT.mul(0.21)))
  const cUv2 = positionWorld.xz.mul(2.5).sub(vec2(caustT.mul(0.24), caustT.mul(-0.29)))
  const cW1 = sin(cUv1.x.mul(2.1).add(cos(cUv1.y.mul(1.9).add(caustT)))).add(
    cos(cUv1.y.mul(2.3).add(sin(cUv1.x.mul(1.7).sub(caustT.mul(0.8)))))
  )
  const cW2 = sin(cUv2.x.mul(2.7).sub(sin(cUv2.y.mul(2.4).add(caustT.mul(1.1))))).add(
    cos(cUv2.y.mul(2.5).add(cos(cUv2.x.mul(2.2).add(caustT.mul(0.7)))))
  )
  const cRidge1 = float(1).sub(abs(cW1).mul(0.5).clamp(0, 1))
  const cRidge2 = float(1).sub(abs(cW2).mul(0.5).clamp(0, 1))
  const fishCaustic = pow(max(cRidge1.mul(cRidge2), 1e-4), 3.0)
    .mul(smoothstep(-0.1, 0.75, normalWorld.y))
    .mul(u.caustics.x)
  col = col.add(col.mul(vec3(0.42, 0.85, 0.92)).mul(fishCaustic))

  col = mix(col, vec3(0.03, 0.025, 0.02), u.states.z.mul(0.9))
  col = mix(col, vec3(luminance(col)), u.states.w.mul(0.6)).mul(float(1).sub(u.states.w.mul(0.3)))

  // --- procedural normals: scale bumps, operculum, lateral line, fin rays & spherical cornea dome ---
  const sx = dFdx(positionView)
  const sy = dFdy(positionView)
  const nBase = normalView
  const r1 = sy.cross(nBase)
  const r2Cross = nBase.cross(sx)
  const det = sx.dot(r1)
  const detSign = sign(det)

  const gradZ = r1
    .mul(dFdx(p.z))
    .add(r2Cross.mul(dFdy(p.z)))
    .mul(detSign)
  const gradY = r1
    .mul(dFdx(p.y))
    .add(r2Cross.mul(dFdy(p.y)))
    .mul(detSign)
  const tZ = gradZ.div(max(length(gradZ), 1e-6))
  const tY = gradY.div(max(length(gradY), 1e-6))
  const corneaLift = sqrt(max(float(1).sub(eRad2.mul(0.72)), 0.2))
  const corneaViewNormal = normalize(
    nBase
      .mul(corneaLift)
      .add(tZ.mul(eNorm.x.mul(0.82)))
      .add(tY.mul(eNorm.y.mul(0.82)))
  )

  const scaleBumpH = scaleHeight.mul(scaleZone).mul(scaleAA).mul(u.scales.z)
  const bumpH: Node<'float'> = scaleBumpH
    .add(operBump.mul(0.09))
    .sub(latGroove.mul(0.045))
    .sub(mouthMask.mul(0.06))
    .add(rayBump.mul(0.05))
  const objScale = length(fwidth(positionView)).div(max(length(fwidth(positionGeometry)), 1e-6))
  const dh = vec2(dFdx(bumpH), dFdy(bumpH)).mul(objScale).mul(0.012)
  const grad = detSign.mul(dh.x.mul(r1).add(dh.y.mul(r2Cross)))
  const bumpedViewNormal = normalize(max(abs(det), 1e-12).mul(nBase).sub(grad))
  const finalNormal = normalize(mix(bumpedViewNormal, corneaViewNormal, eyeMask))

  // --- physical wet mucus clearcoat, cornea gloss, sheen & iridescence ---
  const weatherDull = float(1)
    .sub(u.states.z.mul(0.75))
    .mul(float(1).sub(u.states.w.mul(0.5)))
  const baseRoughness = mix(u.surface.z, float(0.42), isFin)
    .mul(float(1).sub(u.states.x.mul(0.3)))
    .add(float(1).sub(scaleAA).mul(scaleZone).mul(0.06))
    .add(u.states.z.mul(0.4))
    .add(u.states.w.mul(0.25))
  const coatStrength = mix(mix(float(0.88), float(0.45), isFin).mul(weatherDull), float(1), eyeMask)
  const coatRough = mix(
    mix(mix(float(0.08), float(0.2), u.surface.z), float(0.18), isFin)
      .add(u.states.z.mul(0.35))
      .add(u.states.w.mul(0.25)),
    float(0.04),
    eyeMask
  )

  m.colorNode = col
  m.normalNode = finalNormal
  m.roughnessNode = mix(baseRoughness.clamp(0.05, 1), float(0.04), eyeMask)
  m.metalnessNode = u.surface.y
    .mul(isBody)
    .mul(float(1).sub(eyeMask))
    .mul(float(1).sub(gillShadow.mul(0.8)))
  m.clearcoatNode = coatStrength
  m.clearcoatRoughnessNode = coatRough.clamp(0.04, 1)
  m.clearcoatNormalNode = normalize(mix(normalViewGeometry, finalNormal, mix(float(0.28), float(1), eyeMask)))
  m.iorNode = float(1.42)
  m.iridescenceNode = u.surface.x
    .mul(smoothstep(-0.8, 0.4, h))
    .mul(isBody)
    .mul(float(1).sub(eyeMask))
    .mul(mix(float(1), float(0.75).add(scaleRand.mul(0.45)), scaleZone.mul(scaleAA)))
  m.iridescenceIORNode = float(1.38)
  m.iridescenceThicknessNode = mix(float(220), float(480), scaleRand)
  m.sheenNode = mix(
    vec3(0),
    mix(u.fin, vec3(0.45, 0.82, 0.88), 0.45),
    isFin.mul(u.detail.y).mul(smoothstep(0.1, 0.8, w))
  )
  m.sheenRoughnessNode = float(0.35)
  m.emissiveNode = mix(
    vec3(0),
    membraneGlow
      .mul(0.12)
      .mul(float(1).sub(finRay.mul(0.55)))
      .mul(smoothstep(0.18, 0.92, w)),
    isFin.mul(u.detail.y)
  )
  return m
}
