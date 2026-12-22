import {
  ClampToEdgeWrapping,
  Color,
  DataTexture,
  DoubleSide,
  LinearFilter,
  LinearMipmapLinearFilter,
  MeshPhysicalNodeMaterial,
  RGBAFormat,
  Vector2,
  Vector3,
  Vector4,
  type Node
} from 'three/webgpu'
import {
  Fn,
  Loop,
  abs,
  attribute,
  cameraPosition,
  clamp,
  color,
  cos,
  dFdx,
  dFdy,
  dot,
  exp,
  faceDirection,
  float,
  floor,
  fract,
  fwidth,
  int,
  length,
  max,
  min,
  mix,
  modelWorldMatrix,
  mx_noise_float,
  normalGeometry,
  normalize,
  positionGeometry,
  positionView,
  positionWorld,
  pow,
  select,
  sin,
  smoothstep,
  step,
  texture,
  time,
  transformNormalToView,
  uniform,
  uniformArray,
  uv,
  varyingProperty,
  vec2,
  vec3,
  vec4
} from 'three/tsl'
import { backlitSSSNode, contactAONode, specularAARoughnessNode } from 'threejs-sky'
import { MAX_INTERACTORS, windGust } from './material.ts'
import { hash2, mulberry32, valueNoise } from './random.ts'

/** Height (metres) the corn geometry is modelled at; instances scale from it. */
export const CORN_MODEL_HEIGHT = 2.4

/** Nothing flattened: R = 0, direction +X. */
const standingMap = new DataTexture(new Uint8Array([0, 255, 128, 255]), 1, 1)
standingMap.needsUpdate = true

let tasselTexture: DataTexture | null = null
let cornLeafTexture: DataTexture | null = null

/**
 * Deterministic procedural panicle tassel texture (`256 × 256` RGBA): central rachis stem, 32 pairs of
 * overlapping spikelet glumes, and hanging anther filaments. RGB stays warm spikelet-tan in transparent
 * texels so mipmaps never bleed dark halos around alpha-tested edges.
 */
export function getTasselTexture(): DataTexture {
  if (tasselTexture) return tasselTexture
  const size = 256
  const data = new Uint8Array(size * size * 4)
  const rand = mulberry32(0x7a55e1)

  interface Spikelet {
    u0: number
    v0: number
    du: number
    dv: number
    rad: number
    anther: boolean
    antherDroop: number
    tone: number
  }
  const spikelets: Spikelet[] = []
  const count = 34
  for (let k = 0; k < count; k++) {
    const t = (k + 0.5) / count
    const vBase = 0.05 + t * 0.9
    const env = 0.42 + 0.58 * Math.sin(Math.PI * (0.08 + 0.86 * t))
    for (const side of [-1, 1]) {
      const rw = 0.048 * (1 - 0.65 * vBase)
      const v0 = vBase + (side > 0 ? 0.008 : -0.006) + (rand() - 0.5) * 0.012
      const len = (0.24 + rand() * 0.14) * env
      const ang = 0.6 + rand() * 0.35
      spikelets.push({
        u0: 0.5 + side * rw * 0.35,
        v0,
        du: side * Math.sin(ang) * len,
        dv: Math.cos(ang) * len * 0.36,
        rad: (0.026 + rand() * 0.01) * (0.75 + 0.25 * env),
        anther: rand() > 0.32,
        antherDroop: 0.032 + rand() * 0.024,
        tone: 0.88 + rand() * 0.24
      })
    }
  }

  const aa = 1.6 / size
  const clamp01 = (x: number) => Math.max(0, Math.min(1, x))
  const smooth = (a: number, b: number, x: number) => {
    const t = clamp01((x - a) / (b - a))
    return t * t * (3 - 2 * t)
  }

  for (let iy = 0; iy < size; iy++) {
    const v = (iy + 0.5) / size
    const stemCenter = 0.5 + 0.012 * Math.sin(v * 14)
    const stemHalf = 0.048 * (1 - 0.65 * v)
    for (let ix = 0; ix < size; ix++) {
      const u = (ix + 0.5) / size
      let cov = smooth(stemHalf + aa, stemHalf - aa, Math.abs(u - stemCenter))
      let rShade = 0.72 + 0.16 * (1 - Math.min(1, Math.abs(u - stemCenter) / Math.max(1e-4, stemHalf)))
      let gShade = rShade * 0.94
      let bShade = rShade * 0.72

      for (const sp of spikelets) {
        if (Math.abs(v - sp.v0) > 0.11) continue
        const len2 = sp.du * sp.du + sp.dv * sp.dv
        const proj = ((u - sp.u0) * sp.du + (v - sp.v0) * sp.dv) / (len2 || 1)
        if (proj >= -0.25 && proj <= 1.25) {
          const p = clamp01(proj)
          const cx = sp.u0 + sp.du * p
          const cy = sp.v0 + sp.dv * p
          const w = sp.rad * Math.sin(Math.PI * (0.12 + 0.84 * p)) ** 0.7
          const d = Math.hypot(u - cx, (v - cy) * 1.45) - w
          const c = smooth(aa, -aa, d)
          if (c > cov) {
            const crest = 1 - clamp01((d + w) / Math.max(1e-4, w))
            const glume = (0.76 + 0.28 * Math.sin(p * Math.PI) + 0.12 * crest) * sp.tone
            rShade = glume
            gShade = glume * 0.92
            bShade = glume * 0.68
            cov = c
          }
        }
        // Feathery dangling stamen anthers below outer spikelet tips.
        if (sp.anther) {
          const au = sp.u0 + sp.du * 0.88
          const av = sp.v0 + sp.dv * 0.78
          const ax = au + Math.sign(sp.du) * 0.028 * clamp01((av - v) / sp.antherDroop)
          const ay = av - sp.antherDroop * 0.5
          if (v <= av + 0.01 && v >= av - sp.antherDroop - 0.01) {
            const distA = Math.hypot(u - ax, (v - ay) * 0.38) - 0.012
            const cA = smooth(aa, -aa, distA)
            if (cA > cov * 0.85) {
              const pollen = 0.96 * sp.tone
              rShade = pollen
              gShade = pollen * 0.96
              bShade = pollen * 0.72
              cov = Math.max(cov, cA)
            }
          }
        }
      }

      // Dilate warm tone into alpha=0 background to prevent dark mipmap borders.
      const idx = (iy * size + ix) * 4
      const cr = cov > 0.02 ? rShade : 0.78
      const cg = cov > 0.02 ? gShade : 0.72
      const cb = cov > 0.02 ? bShade : 0.52
      data[idx] = Math.round(clamp01(cr) * 255)
      data[idx + 1] = Math.round(clamp01(cg) * 255)
      data[idx + 2] = Math.round(clamp01(cb) * 255)
      data[idx + 3] = Math.round(clamp01(cov) * 255)
    }
  }

  const tex = new DataTexture(data, size, size, RGBAFormat)
  tex.wrapS = ClampToEdgeWrapping
  tex.wrapT = ClampToEdgeWrapping
  tex.minFilter = LinearMipmapLinearFilter
  tex.magFilter = LinearFilter
  tex.generateMipmaps = true
  tex.anisotropy = 4
  tex.needsUpdate = true
  tasselTexture = tex
  return tex
}

/**
 * Deterministic procedural corn leaf texture (`512 × 256` RGBA):
 * - R: parallel vascular vein + midrib relief height for screen-space normal perturbation
 * - G: longitudinal chlorophyll/vein albedo modulation
 * - B: cuticle wax vs fibrous vein roughness modulation
 * - A: frayed tip fiber-split mask along parallel veins (`v > 0.78`)
 */
export function getCornLeafTexture(): DataTexture {
  if (cornLeafTexture) return cornLeafTexture
  const width = 512
  const height = 256
  const data = new Uint8Array(width * height * 4)
  const clamp01 = (x: number) => Math.max(0, Math.min(1, x))
  const smooth = (a: number, b: number, x: number) => {
    const t = clamp01((x - a) / (b - a))
    return t * t * (3 - 2 * t)
  }

  for (let iy = 0; iy < height; iy++) {
    const v = (iy + 0.5) / height
    for (let ix = 0; ix < width; ix++) {
      const u = (ix + 0.5) / width
      const du = u - 0.5
      const r = Math.abs(du) * 2
      const wobble = 0.0018 * Math.sin(v * 19 + du * 12) + 0.0008 * valueNoise(du * 18, v * 6)
      const duw = Math.abs(du) + wobble

      const veinMask = smooth(0.055, 0.14, r)
      const primary = (0.5 + 0.5 * Math.cos(duw * 28 * Math.PI * 2)) ** 2.2
      const secondary = (0.5 + 0.5 * Math.cos(duw * 84 * Math.PI * 2)) ** 2.0
      const midrib = Math.exp(-((r / 0.05) ** 2))
      const midribGroove = Math.exp(-(((r - 0.068) / 0.022) ** 2)) * 0.18
      const fiber = valueNoise(du * 96, v * 12)

      const relief = clamp01(
        0.36 + 0.36 * primary * veinMask + 0.07 * secondary * veinMask + 0.44 * midrib - midribGroove + fiber * 0.07
      )
      const chroma = clamp01(0.74 + 0.15 * primary * veinMask + 0.2 * midrib + fiber * 0.06)
      const roughMod = clamp01(0.32 + 0.34 * primary * veinMask + 0.18 * midrib + Math.abs(fiber) * 0.14)

      // Tip fraying along parallel vascular fibers near the tip (v >= 0.78).
      const strip = Math.floor(Math.abs(du) * 28)
      const stripNoise = hash2(strip, 41) / 4294967296
      const tipLimit = Math.max(0.81, 0.97 - stripNoise * 0.15 - smooth(0.55, 1.0, r) * 0.07 + midrib * 0.06)
      const fray = v < 0.78 ? 1 : smooth(tipLimit + 0.025, tipLimit - 0.025, v)

      const idx = (iy * width + ix) * 4
      data[idx] = Math.round(relief * 255)
      data[idx + 1] = Math.round(chroma * 255)
      data[idx + 2] = Math.round(roughMod * 255)
      data[idx + 3] = Math.round(fray * 255)
    }
  }

  const tex = new DataTexture(data, width, height, RGBAFormat)
  tex.wrapS = ClampToEdgeWrapping
  tex.wrapT = ClampToEdgeWrapping
  tex.minFilter = LinearMipmapLinearFilter
  tex.magFilter = LinearFilter
  tex.generateMipmaps = true
  tex.anisotropy = 4
  tex.needsUpdate = true
  cornLeafTexture = tex
  return tex
}

/** Screen-space derivative bump mapping (Mikkelsen 2010) around a given view-space normal, guarded for degenerate faces. */
function perturbNormal(baseViewNormal: Node<'vec3'>, height: Node<'float'>, strength: Node<'float'>) {
  const sx = dFdx(positionView)
  const sy = dFdy(positionView)
  const r1 = sy.cross(baseViewNormal)
  const r2 = baseViewNormal.cross(sx)
  const det = sx.dot(r1)
  const dh = vec2(dFdx(height), dFdy(height)).mul(strength)
  const grad = det.sign().mul(dh.x.mul(r1).add(dh.y.mul(r2)))
  const perturbed = det.abs().mul(baseViewNormal).sub(grad)
  return normalize(select(dot(perturbed, perturbed).greaterThan(1e-20), perturbed, baseViewNormal))
}

/**
 * Creates the uniform set shared by a Corn field's stalk and canopy materials. Corn calls this for you and drives
 * the values from `Corn.set()`; it is exported so the {@link CornUniforms} type is documented in full.
 */
export function createCornUniforms() {
  return {
    /** Mature stalk height in metres, tassel included. */
    height: uniform(2.4),
    /** 0..1 random height spread per plant. */
    heightVariation: uniform(0.1),
    /** Growth stage: 0 seedling … ~0.65 full height … 0.8 mature … 1 dry. */
    growth: uniform(0.8),
    /** 1 = harvested: stubble only. */
    harvested: uniform(0),
    /** Stubble height in metres after harvest. */
    stubbleHeight: uniform(0.3),
    /** Mature leaf colour. */
    leafColor: uniform(new Color()),
    /** Young leaf colour (seedlings). */
    youngColor: uniform(new Color()),
    /** Dry leaf, husk and stubble colour. */
    dryColor: uniform(new Color()),
    /** Tassel colour. */
    tasselColor: uniform(new Color()),
    /** Bare soil colour between young rows and under the canopy. */
    soilColor: uniform(new Color()),
    /** Per-plant brightness variation, 0..1. */
    colorVariation: uniform(0),
    /** Field-scale brightness and dryness variation, 0..1. */
    patchiness: uniform(0),
    /** Back-lit glow of the leaves. */
    translucency: uniform(0),
    /** Resistance to wind and interaction (never below 0.05). */
    stiffness: uniform(1),
    /** Normalised XZ wind direction. */
    windDirection: uniform(new Vector2(1, 0)),
    /** How far stalks bend in the wind. */
    windStrength: uniform(0),
    /** Gust noise frequency (1/metres). */
    windScale: uniform(0),
    /** Gust travel speed. */
    windSpeed: uniform(0),
    /** The four LOD distances (x, y, z, w = LOD 0..3); stalks end at w. */
    lodDistances: uniform(new Vector4()),
    /** The four LOD density fractions. */
    lodDensities: uniform(new Vector4(1, 1, 1, 1)),
    /** Position LOD is measured from (the Corn camera), so shadow passes see the same plants. */
    viewPosition: uniform(new Vector3()),
    /** Direction *towards* the sun. */
    sunDirection: uniform(new Vector3(0.4, 0.8, 0.3).normalize()),
    /** Sun colour × intensity. */
    sunColor: uniform(new Color(1, 1, 1)),
    /** Global multiplier on interactor push (and flattening). */
    interactionStrength: uniform(1),
    /** xyz = world position, w = radius (0 = unused slot). */
    interactors: uniformArray(
      Array.from({ length: MAX_INTERACTORS }, () => new Vector4()),
      'vec4'
    ),
    /** Number of active entries in `interactors`. */
    interactorCount: uniform(0, 'int'),
    /** Where corn was flattened (see `FlattenMap`). */
    flatten: texture(standingMap),
    /** minX, minZ, sizeX, sizeZ of the flatten map in world space. */
    flattenBounds: uniform(new Vector4(-1e6, -1e6, 2e6, 2e6)),
    /** 1 tints corn by level of detail. */
    debugLods: uniform(0)
  }
}

/** Shader uniforms of a Corn field (`corn.uniforms`). Each entry is a TSL uniform/texture node. */
export type CornUniforms = ReturnType<typeof createCornUniforms>

/** Piecewise-linear density over the four LOD distances (same curve as grass). */
function lodDensity(u: CornUniforms, dist: Node<'float'>) {
  const d = u.lodDistances
  const k = u.lodDensities
  const seg = (a: any, b: any) =>
    dist
      .sub(a)
      .div(max(b.sub(a), 1e-3))
      .clamp(0, 1)
  return mix(mix(mix(k.x, k.y, seg(d.x, d.y)), k.z, seg(d.y, d.z)), k.w, seg(d.z, d.w))
}

/** Flattened amount (x) and fall direction (yz) at a world XZ position; vertex stage. */
function sampleFlatten(u: CornUniforms, xz: Node<'vec2'>) {
  const p = xz.sub(u.flattenBounds.xy).div(u.flattenBounds.zw)
  const inside = step(0, p.x).mul(step(p.x, 1)).mul(step(0, p.y)).mul(step(p.y, 1))
  const s = u.flatten.sample(p).level(float(0))
  return {
    amount: s.r.mul(inside).mul(clamp(u.interactionStrength, 0, 1)),
    dir: normalize(s.gb.mul(2).sub(1).add(vec2(1e-4, 0)))
  }
}

/** Growth-derived shape and colour factors shared by stalks and canopy. */
function growthState(u: CornUniforms) {
  const g = u.growth
  return {
    g,
    /** 0 seedling … 1 full height. */
    grow: smoothstep(0, 0.62, g),
    /** Whole-plant drying after maturity. */
    dry: smoothstep(0.8, 0.98, g),
    /** Rows closed over (canopy cover). */
    closure: smoothstep(0.3, 0.68, g),
    /** Tassels out. */
    tassel: smoothstep(0.45, 0.56, g),
    /** Leaf colour before drying. */
    green: mix(u.youngColor, u.leafColor, smoothstep(0.15, 0.55, g))
  }
}

/** Field-scale variation at a world XZ position: x = brightness (−1..1), y = dryness (0..1). Very low frequency
 *  (soil and moisture differences across a field), never thresholded. */
function fieldVariation(u: CornUniforms, xz: Node<'vec2'>) {
  const bright = mx_noise_float(xz.mul(0.011))
    .add(mx_noise_float(xz.mul(0.037).add(7.3)).mul(0.5))
    .add(mx_noise_float(xz.mul(0.11).add(3.1)).mul(0.25))
  const dryness = smoothstep(0.05, 0.75, mx_noise_float(xz.mul(0.006).add(vec2(31.7, -12.3))))
  return vec2(bright.mul(u.patchiness), dryness.mul(u.patchiness))
}

/** Rotates a point in the plane spanned by up and `dir` (unit XZ) by `angle`, about the origin. */
function bendPoint(p: any, dir: any, angle: any) {
  const along = dot(p.xz, dir)
  const perp = p.xz.sub(dir.mul(along))
  const c = cos(angle)
  const s = sin(angle)
  const xz = perp.add(dir.mul(along.mul(c).add(p.y.mul(s))))
  return vec3(xz.x, p.y.mul(c).sub(along.mul(s)), xz.y)
}

const rotateYaw = (p: any, yaw: any) => {
  const c = cos(yaw)
  const s = sin(yaw)
  return vec3(p.x.mul(c).sub(p.z.mul(s)), p.y, p.x.mul(s).add(p.z.mul(c)))
}

const LOD_COLORS = [new Color('#ff4d4d'), new Color('#ffd23f'), new Color('#4dd96b'), new Color('#4da6ff')]

/**
 * The material of corn plants (stalk, leaves, tassel, ears) in a Corn chunk. Instance attributes:
 *  aOffset = (x, y, z) local to the chunk, w = yaw
 *  aPlant  = seed (0..1), rank (0..1, LOD thinning order)
 * Vertex attributes of the plant model: position, normal, uv (x across a leaf, y along it), aPart = (part, node
 * height 0..1) with part 0 stalk, 1 leaf, 2 tassel, 3 first ear, 4 second ear, 5 silk.
 * `detail` (0..2) only tints the LOD debug view.
 */
export function createCornMaterial(u: CornUniforms, detail: number) {
  const aOffset = attribute('aOffset', 'vec4')
  const aPlant = attribute('aPlant', 'vec2')
  const aPart = attribute('aPart', 'vec2')
  const seed = aPlant.x
  const part = aPart.x
  const node = aPart.y
  const is = (k: number) => float(1).sub(step(0.5, abs(part.sub(k))))
  const isLeaf = is(1)
  const isStalk = is(0)
  const isTassel = is(2)
  const isEar = is(3).add(is(4))
  const isSilk = is(5)
  const st = growthState(u)

  const root = modelWorldMatrix.mul(vec4(aOffset.xyz, 1)).xyz
  const dist = length(u.viewPosition.sub(root))
  const density = lodDensity(u, dist)
  const thin = float(1).sub(smoothstep(density.mul(0.8), density, aPlant.y))
  const fade = float(1).sub(smoothstep(u.lodDistances.w.mul(0.55), u.lodDistances.w, dist))
  const visible = thin.mul(fade)
  // Fewer plants far away: spread the survivors a little wider, so the rows don't look thinned.
  const spread = clamp(pow(density.max(0.05), -0.4), 1, 2)

  const plantHeight = u.height
    .mul(float(1).add(fract(seed.mul(7.31)).mul(2).sub(1).mul(u.heightVariation)))
    .mul(mix(0.06, 1, st.grow))
  const vScale = plantHeight.div(CORN_MODEL_HEIGHT)
  const hScale = pow(vScale, 0.7).mul(spread) // seedlings are leafier than a shrunk adult
  const harvested = u.harvested
  const secondEar = step(0.55, fract(seed.mul(3.3)))
  const earOut = smoothstep(0.5, 0.62, st.g)
  const partVisible = isStalk
    .add(isLeaf.mul(float(1).sub(harvested)))
    .add(
      isTassel
        .mul(st.tassel)
        .mul(float(1).sub(harvested))
        .mul(float(1).sub(smoothstep(14, 24, dist)))
    )
    .add(is(3).add(isSilk).mul(earOut).mul(float(1).sub(harvested)))
    .add(is(4).mul(earOut).mul(secondEar).mul(float(1).sub(harvested)))
  // Lower leaves dry first once the plant matures; everything dries towards harvest.
  const leafDry = clamp(st.dry.add(smoothstep(0, 0.2, st.g.sub(0.62).mul(1.4).sub(node))), 0, 1)

  const { gust, swirl } = windGust(u, root.xz)
  const flat = sampleFlatten(u, root.xz)
  // Fallen stalks splay a little around the fall direction.
  const spin = fract(seed.mul(5.7)).sub(0.5).mul(0.9)
  const fallDir = vec2(
    flat.dir.x.mul(cos(spin)).sub(flat.dir.y.mul(sin(spin))),
    flat.dir.x.mul(sin(spin)).add(flat.dir.y.mul(cos(spin)))
  )
  const fallAngle = flat.amount.mul(fract(seed.mul(2.9)).mul(0.22).add(1.3))

  const interaction = Fn(() => {
    const push = vec2(0).toVar()
    Loop({ start: int(0), end: u.interactorCount, type: 'int', condition: '<' }, ({ i }) => {
      const it = u.interactors.element(i) as any
      const radius = max(it.w, 1e-4)
      const delta = root.xz.sub(it.xz)
      // Neighbours of the flattened strip are pushed aside, out to almost twice the radius.
      const falloff = float(1).sub(smoothstep(radius.mul(0.6), radius.mul(1.8), length(delta)))
      const gate = step(1e-4, it.w).mul(
        float(1).sub(smoothstep(radius.add(plantHeight), radius.mul(2).add(plantHeight), abs(root.y.sub(it.y))))
      )
      push.addAssign(normalize(delta.add(1e-5)).mul(falloff.mul(gate)))
    })
    return push.mul(u.interactionStrength).mul(0.7)
  })

  const vNormal = varyingProperty('vec3', 'vCornNormal')
  const vInfo = varyingProperty('vec4', 'vCornInfo') // height fraction, leaf dryness, flattened, farness
  const vField = varyingProperty('vec3', 'vCornField') // field brightness, field dryness, per-plant variation

  const position = Fn(() => {
    const flutterRate = fract(seed.mul(13.1)).mul(2).add(2)
    const flutter = sin(time.mul(flutterRate).add(seed.mul(40))).mul(gust.mul(0.1).add(0.05))
    const wind = u.windDirection
      .mul(gust.add(0.15).add(flutter))
      .add(swirl)
      .mul(u.windStrength)
      .mul(0.3)
      .div(u.stiffness)
    // Static seeded lean breaks vertical uniformity even in calm air.
    const leanAngle = fract(seed.mul(23.71)).mul(6.283185)
    const leanMag = fract(seed.mul(41.17)).pow(1.4).mul(0.14)
    const staticLean = vec2(cos(leanAngle), sin(leanAngle)).mul(leanMag)
    const bend = fallDir
      .mul(fallAngle)
      .add(staticLean.add(wind).add(interaction().div(u.stiffness)).mul(float(1).sub(flat.amount)))
      .toVar()
    const amount = min(length(bend), 1.5).toVar()
    const bendDir = bend.div(max(length(bend), 1e-4)).toVar()

    const base = positionGeometry.mul(vec3(hScale, vScale, hScale)).toVar()
    // Sheaths (uv.y <= 0.08) stay clasped to the stalk; blades bend, droop and flutter outward.
    const bladeS = smoothstep(0.08, 1.0, uv().y)
    const seedLeafDroop = fract(seed.mul(19.3).add(node.mul(7.1)))
      .sub(0.5)
      .mul(0.16)
    const droop = isLeaf.mul(leafDry.mul(0.35).add(seedLeafDroop)).mul(bladeS).mul(length(base.xz))
    const leafFlutter = isLeaf.mul(
      sin(time.mul(flutterRate.add(1.3)).add(seed.mul(40)).add(node.mul(11)))
        .mul(0.03)
        .mul(bladeS)
        .mul(vScale)
        .mul(gust.mul(u.windStrength).add(0.1))
    )
    const grownY = base.y.sub(droop).add(leafFlutter)
    // Harvest: cut every stalk at stubble height (a little uneven); leaves, tassels and ears are gone.
    const stub = u.stubbleHeight.mul(fract(seed.mul(5.1)).mul(0.5).add(0.75))
    const y = mix(grownY, min(grownY, stub), harvested).toVar()
    const p = vec3(base.x, y, base.z)
    const t = clamp(y.div(max(plantHeight, 1e-3)), 0, 1)
    // Wind curves the stalk (more bend higher up); flattened stalks fall over rigidly from the base.
    const angle = amount.mul(mix(t, float(1), flat.amount))
    const bent = bendPoint(rotateYaw(p, aOffset.w), bendDir, angle).toVar()
    const lying = vec3(bent.x, max(bent.y, flat.amount.mul(0.04).add(0.01).mul(step(0.001, y))), bent.z)
    const n = bendPoint(rotateYaw(normalGeometry, aOffset.w), bendDir, angle)

    vNormal.assign(n)
    vInfo.assign(vec4(t, leafDry, flat.amount, smoothstep(15, 70, dist)))
    vField.assign(vec3(fieldVariation(u, root.xz), fract(seed.mul(91.7)).sub(0.5).mul(2)))
    return aOffset.xyz.add(lying.mul(partVisible).mul(visible))
  })

  // Pure fragment-stage texture samples and view-angle helpers shared across color, normal, roughness and SSS.
  const leafTex = texture(getCornLeafTexture(), uv())
  const tasselTex = texture(getTasselTexture(), uv())
  const viewDir = normalize(cameraPosition.sub(positionWorld))
  const worldN = normalize(vNormal).mul(faceDirection)
  const ndotv = abs(dot(worldN, viewDir))
  const uvFootprint = max(fwidth(uv().x), fwidth(uv().y).mul(0.5))
  const veinNyquistFade = float(1).sub(smoothstep(0.015, 0.065, uvFootprint))
  const grazingFade = smoothstep(0.12, 0.48, ndotv)
  const bumpAtten = float(1).sub(vInfo.w).mul(veinNyquistFade).mul(grazingFade)
  const bladeMask = smoothstep(0.06, 0.12, uv().y)
  const underside = step(dot(normalize(vNormal), viewDir), 0)
    .mul(isLeaf)
    .mul(bladeMask)
  const tipOffset = fract(seed.mul(31.7).add(node.mul(13.3))).mul(0.14)
  const dryTip = smoothstep(
    float(0.74).sub(tipOffset),
    float(0.96).sub(tipOffset.mul(0.4)),
    uv().y.add(leafTex.g.sub(0.5).mul(0.12))
  ).mul(st.grow)

  const albedo = Fn(() => {
    const t = vInfo.x
    const dryLeaf = vInfo.y
    const farness = vInfo.w
    const s = uv().y
    const green = st.green
    const leaf = mix(green, u.dryColor, dryLeaf).toVar()
    // Parallel leaf-vein albedo modulation, pale collar auricle band, midrib, and dry tip weathering.
    const veinTone = mix(float(0.86), float(1.14), leafTex.g)
    leaf.mulAssign(mix(float(1), veinTone, float(1).sub(farness.mul(0.85)).mul(veinNyquistFade.mul(0.7).add(0.3))))
    const collar = exp(pow(s.sub(0.082).div(0.022), 2).negate())
    leaf.assign(mix(leaf, leaf.mul(vec3(1.18, 1.22, 0.85)), collar.mul(0.45).mul(float(1).sub(farness))))
    const midrib = float(1)
      .sub(smoothstep(0.02, 0.09, abs(uv().x.sub(0.5))))
      .mul(float(1).sub(smoothstep(0.76, 0.96, s)))
    leaf.assign(mix(leaf, leaf.mul(vec3(1.28, 1.28, 1.0)), midrib.mul(0.55).mul(float(1).sub(farness))))
    const dryEdge = dryTip.mul(float(1).sub(dryTip)).mul(4)
    leaf.mulAssign(float(1).sub(dryEdge.mul(0.24)))
    leaf.assign(mix(leaf, u.dryColor.mul(0.95), dryTip.mul(0.78)))

    // Stalk internodes + nodal ring highlights + smooth peduncle color bridge into the tassel.
    const nodeBand = smoothstep(0.6, 1.0, node)
    const nodeGroove = smoothstep(0.18, 0.4, node).mul(float(1).sub(smoothstep(0.55, 0.85, node)))
    const stalkGreen = green.mul(vec3(1.02, 1.1, 0.78)).mul(mix(float(1), float(0.84), nodeGroove))
    const stalkNodes = mix(stalkGreen, stalkGreen.mul(vec3(1.18, 1.16, 0.76)), nodeBand.mul(0.6))
    const peduncleMix = smoothstep(0.84, 1.0, s).mul(st.tassel).mul(float(1).sub(st.dry))
    const peduncleTone = mix(green.mul(vec3(1.1, 1.14, 0.7)), u.tasselColor.mul(0.92), smoothstep(0.91, 1.0, s))
    const stalk = mix(mix(stalkNodes, peduncleTone, peduncleMix), u.dryColor.mul(0.85), max(st.dry, u.harvested))

    // Feathery spikelet panicle shading blended smoothly from the upper peduncle at its base.
    const spikelet = mix(u.tasselColor, u.dryColor.mul(0.82), st.dry.mul(0.55)).mul(tasselTex.rgb.mul(1.22))
    const tasselBase = float(1).sub(smoothstep(0.0, 0.18, s))
    const tasselJoin = mix(u.tasselColor.mul(0.92), green.mul(vec3(1.1, 1.14, 0.72)), 0.25)
    const tassel = mix(mix(spikelet, tasselJoin, tasselBase.mul(float(1).sub(st.dry))), green, farness.mul(0.7))

    const huskRib = sin(uv().x.mul(36)).mul(0.08).add(1)
    const husk = mix(green.mul(vec3(1.15, 1.2, 0.9)), u.dryColor.mul(1.05), smoothstep(0.84, 0.97, st.g)).mul(huskRib)
    const silk = mix(vec3(0.62, 0.6, 0.3), vec3(0.32, 0.19, 0.1), smoothstep(0.58, 0.72, st.g))
    const c = leaf
      .mul(isLeaf)
      .add(stalk.mul(isStalk))
      .add(tassel.mul(isTassel))
      .add(husk.mul(isEar))
      .add(silk.mul(isSilk))
      .toVar()
    // Per-plant and field-scale variation.
    c.mulAssign(float(1).add(vField.z.mul(u.colorVariation).mul(float(1).sub(farness.mul(0.6)))))
    c.mulAssign(float(1).add(vField.x.mul(0.16)))
    c.assign(mix(c, c.mul(vec3(1.18, 1.08, 0.7)), vField.y.mul(0.3)))
    // Leaf undersides (facing away from the leaf normal) are paler and greyer when caught by wind.
    c.assign(mix(c, c.mul(vec3(1.2, 1.28, 1.3)).add(0.012), underside.mul(0.55)))
    // Far away the thin tassels are gone; their tan haze tints the top leaves instead.
    c.assign(
      mix(
        c,
        u.tasselColor.mul(0.75),
        isLeaf
          .mul(smoothstep(0.75, 1, t))
          .mul(farness)
          .mul(st.tassel)
          .mul(float(1).sub(st.dry))
          .mul(0.25)
      )
    )
    // Crushed corn: darker, browner, broken.
    c.assign(mix(c, c.mul(vec3(0.62, 0.55, 0.42)).add(u.dryColor.mul(0.12)), vInfo.z.mul(0.75)))
    // A closed canopy is softly shaded inside, lifting smoothly toward the upper crown.
    const occlusion = st.closure.mul(float(1).sub(u.harvested)).mul(float(1).sub(vInfo.z.mul(0.3)))
    c.mulAssign(mix(float(1), mix(float(0.32), float(1), smoothstep(0.05, 0.65, t)), occlusion))
    const lodColor = color(LOD_COLORS[detail])
    const frayShift = fract(seed.mul(47.3).add(node.mul(17.9))).mul(0.08)
    const leafAlpha = clamp(leafTex.a.sub(frayShift.mul(smoothstep(0.8, 0.96, s))), 0, 1)
    const alpha = detail === 0 ? mix(mix(float(1), leafAlpha, isLeaf), tasselTex.a, isTassel) : float(1)
    return vec4(mix(c, lodColor.mul(mix(float(0.4), float(1), t)), u.debugLods), alpha)
  })

  const translucency = Fn(() => {
    const leafBase = mix(st.green, u.dryColor, vInfo.y)
    // Warm yellow-green subsurface glow, strongest in thin inter-vein lamina and damped along the thick midrib.
    const warmSSS = leafBase.rgb.mul(vec3(1.18, 1.32, 0.38)).mul(u.sunColor.rgb)
    const midribMask = float(1).sub(smoothstep(0.02, 0.09, abs(uv().x.sub(0.5))))
    const lamina = float(1)
      .sub(midribMask.mul(0.55))
      .mul(mix(float(0.85), float(1.15), leafTex.g))
    const partGlow = isLeaf.mul(lamina).add(isTassel.mul(0.3)).add(isSilk.mul(0.35))
    const strength = u.translucency
      .mul(0.55)
      .mul(partGlow)
      .mul(mix(float(0.3), float(1), vInfo.x))
      .mul(float(1).sub(u.debugLods))
    return backlitSSSNode({
      sunDir: u.sunDirection,
      strength,
      power: 3.2,
      tint: warmSSS
    })
  })

  const roughness = Fn(() => {
    const farness = vInfo.w
    const upperCuticle = float(0.35).add(leafTex.b.sub(0.5).mul(0.1))
    const underMatte = float(0.75).add(leafTex.b.sub(0.5).mul(0.08))
    const leafRough = mix(mix(upperCuticle, underMatte, underside), float(0.86), max(vInfo.y, dryTip.mul(0.7)))
    const stalkRough = mix(float(0.46), float(0.78), max(st.dry, node.mul(0.45)))
    const partRough = leafRough
      .mul(isLeaf)
      .add(stalkRough.mul(isStalk))
      .add(float(0.82).mul(isTassel))
      .add(float(0.74).mul(isEar))
      .add(float(0.55).mul(isSilk))
    return specularAARoughnessNode(clamp(mix(partRough, float(0.68), farness), 0.28, 0.95), 0.42)
  })

  const baseViewN = transformNormalToView(normalize(vNormal).mul(faceDirection))
  const huskRibHeight = sin(uv().x.mul(36)).mul(0.5).add(0.5).mul(isEar)
  const reliefHeight = leafTex.r.mul(isLeaf).add(huskRibHeight.mul(0.35))

  const material = new MeshPhysicalNodeMaterial({ side: DoubleSide, roughness: 0.5, metalness: 0 })
  if (detail === 0) material.alphaTest = 0.42
  const stalkContactAO = contactAONode({
    heightNode: vInfo.x,
    height: 0.45,
    strength: 0.24,
    creviceStrength: 0.12,
    floor: 0.66
  })
  material.positionNode = position()
  material.normalNode = perturbNormal(baseViewN, reliefHeight, float(0.14).mul(bumpAtten))
  material.colorNode = albedo()
  material.roughnessNode = roughness()
  material.aoNode = mix(stalkContactAO, float(1), vInfo.w)
  material.emissiveNode = translucency()
  // Waxy upper leaf cuticles glint up close; undersides stay matte and far glints fade to prevent sparkle.
  material.specularIntensityNode = mix(
    mix(float(0.24), float(0.04), underside).mul(float(1).sub(vInfo.y.mul(0.65))),
    float(0.04),
    vInfo.w
  )
  material.specularColorNode = mix(st.green, vec3(1), 0.22)
  return material
}

/**
 * The material of a Corn field's canopy: one surface per field that stands in for the plants where levels of
 * detail have thinned or dropped them. Near the camera it lies on the ground as soil; with distance it rises to
 * the top of the leaves as the plants thin out, so a field reads the same from 2 m and from 2 km. Rows are drawn
 * with filtered stripes and normal-perturbed row ridges + leaf streaks that fade cleanly below a pixel (no moiré).
 * Vertex attributes: position (world, on the ground), normal, aCanopy = (across-row coordinate in rows, metres
 * along the outline for walls, wall flag, wall height 0..1).
 */
export function createCanopyMaterial(u: CornUniforms) {
  const aCanopy = attribute('aCanopy', 'vec4')
  const aField = attribute('aField', 'vec3')
  const st = growthState(u)
  const wall = aCanopy.z
  const ground = modelWorldMatrix.mul(vec4(positionGeometry, 1)).xyz
  const dist = length(u.viewPosition.sub(ground))
  const density = lodDensity(u, dist)
  // The canopy rises as plants start thinning (so the upper leaves of the survivors poke out of it) and is the
  // whole field past the last plant LOD, where plants sink into it as they fade.
  const lift = max(
    smoothstep(u.lodDistances.x, u.lodDistances.y, dist)
      .mul(0.88)
      .mul(float(1).sub(density.mul(0.14))),
    smoothstep(u.lodDistances.w.mul(0.55), u.lodDistances.w.mul(0.92), dist)
  )
  const top = mix(u.height.mul(0.84).mul(mix(0.06, 1, st.grow)), float(0.04), u.harvested)
  // Ragged field edge: plants along the outline stand at uneven heights (wall tops and outline vertices).
  const ragged = mx_noise_float(ground.xz.mul(1.3))
    .mul(0.14)
    .add(mx_noise_float(ground.xz.mul(4.1)).mul(0.06))
    .add(0.97)

  const vCanopy = varyingProperty('vec4', 'vCanopy') // lift, flattened, rows, along
  const vFall = varyingProperty('vec2', 'vCanopyFall')
  const vField = varyingProperty('vec2', 'vCanopyField')
  const vCanopyNormal = varyingProperty('vec3', 'vCanopyNormal')

  const position = Fn(() => {
    const flat = sampleFlatten(u, ground.xz)
    const flatTop = mix(top, min(top, 0.25), flat.amount)
    // Outline vertices of the top (aCanopy.w = 1) and wall tops get the ragged height.
    const edgeTop = mix(float(1), ragged, aCanopy.w)
    // Kept a little above the terrain, more with distance, so the two never z-fight; keep wall bottoms flush.
    const zBias = mix(dist.mul(0.0005).add(0.03), dist.mul(0.0005).add(aCanopy.w.mul(0.02).add(0.008)), wall)
    const h = mix(flatTop.mul(edgeTop), top.mul(edgeTop).mul(aCanopy.w), wall).mul(lift).add(zBias)
    vCanopy.assign(vec4(lift, flat.amount, aCanopy.x, aCanopy.y))
    vFall.assign(flat.dir)
    vField.assign(fieldVariation(u, ground.xz))
    vCanopyNormal.assign(normalGeometry)
    return positionGeometry.add(vec3(0, h, 0))
  })

  // Shared fragment pattern nodes for both albedo and normal/roughness shading (anti-aliased by fwidth).
  const lifted = vCanopy.x
  const flat = vCanopy.y
  const rows = vCanopy.z
  const along = vCanopy.w
  const xz = positionWorld.xz
  const leaf1 = vec2(along.mul(3.2), rows.mul(0.8))
  const leaf2 = vec2(along.mul(7.1), rows.mul(1.9)).add(13.1)
  const leafMacro = vec2(along.mul(0.55), rows.mul(0.28)).add(27.4)
  const fade1 = float(1).sub(smoothstep(0.2, 0.7, length(fwidth(leaf1))))
  const fade2 = float(1).sub(smoothstep(0.2, 0.7, length(fwidth(leaf2))))
  const fadeMacro = float(1).sub(smoothstep(0.2, 0.7, length(fwidth(leafMacro))))
  const streaks = mx_noise_float(leaf1).mul(0.3).mul(fade1).add(mx_noise_float(leaf2).mul(0.2).mul(fade2))
  const macroClumps = mx_noise_float(leafMacro).mul(0.32).mul(fadeMacro)

  const rowFootprint = fwidth(rows)
  const rowFade = float(1).sub(smoothstep(0.12, 0.45, rowFootprint))
  const hgt = lifted.mul(top).mul(aCanopy.w)
  const cols = vec2(along.mul(5.5), hgt.mul(0.6))
  const leaves = vec2(along.mul(2.2), hgt.mul(2.4)).add(5.7)
  const colFade = float(1).sub(smoothstep(0.2, 0.7, length(fwidth(cols))))
  const leafFade = float(1).sub(smoothstep(0.2, 0.7, length(fwidth(leaves))))
  const wallTex = float(1)
    .add(mx_noise_float(cols).mul(0.35).mul(colFade))
    .add(mx_noise_float(leaves).mul(0.3).mul(leafFade))

  const across = vec2(vFall.y.negate(), vFall.x)
  const stalkCoord = vec2(dot(xz, across).mul(9), dot(xz, vFall).mul(0.8))
  const stalkFade = float(1).sub(smoothstep(0.25, 0.7, length(fwidth(stalkCoord))))
  const tangle = mx_noise_float(stalkCoord).mul(0.5).add(0.5)

  const albedo = Fn(() => {
    const viewDir = normalize(cameraPosition.sub(positionWorld))
    const oblique = float(1).sub(abs(viewDir.y))
    // How much we look along the rows (down the furrows) rather than across them.
    const alongRows = abs(dot(normalize(viewDir.xz.add(vec2(1e-5, 0))), aField.xy)).mul(oblique)
    const green = st.green
    const noHarvest = float(1).sub(u.harvested)
    const soil = mix(u.soilColor, u.soilColor.mul(0.55), st.closure.mul(noHarvest)).toVar()
    soil.assign(mix(soil, mix(u.soilColor, u.dryColor, 0.55), u.harvested.mul(0.6)))

    // Foliage from above: leaf streaks lying across the rows, subtle dry leaf-tip warmth, and tassel haze.
    const foliage = mix(green, u.dryColor, st.dry).mul(float(1).add(streaks)).toVar()
    foliage.assign(mix(foliage, u.dryColor.mul(0.95), st.grow.mul(float(1).sub(st.dry)).mul(0.09)))
    const haze = st.tassel
      .mul(float(1).sub(st.dry))
      .mul(oblique.mul(0.1).add(0.11))
      .mul(smoothstep(0.55, 1, lifted))
    foliage.assign(mix(foliage, u.tasselColor.mul(0.78), haze))

    // Rows: plants cover `cover` of each row spacing from above, the rest is soil (young or harvested fields) or
    // shade between rows. Anti-aliased by the pixel footprint; averaged once rows get too thin. Looking down the
    // rows shows more of the shaded furrows, so each field's shade depends on its row direction and the view.
    const q = abs(fract(rows).sub(0.5))
    const cover = mix(mix(float(0.12), float(1.05), smoothstep(0.08, 0.62, st.g)), float(0.14), u.harvested)
    const e = max(rowFootprint, 0.02)
    const sharp = float(1).sub(smoothstep(cover.mul(0.5).sub(e), cover.mul(0.5).add(e), q))
    const rowMask = mix(sharp, clamp(cover, 0, 1), smoothstep(0.2, 0.55, rowFootprint))
    const ridge = cos(fract(rows).sub(0.5).mul(6.2832)).mul(rowFade).mul(0.06).mul(st.closure)
    const plants = mix(foliage, mix(u.dryColor, green, 0.15).mul(0.8), u.harvested)
    const fromAbove = mix(soil, plants.mul(float(1).add(ridge)), rowMask).mul(
      float(1).sub(alongRows.mul(alongRows).mul(0.11))
    )
    // Planter passes (12 rows wide): each pass a slightly different shade, with a faint overlap line between
    // passes; both read more strongly looking along the rows. Faded out once a pass shrinks below a pixel.
    const passes = rows.div(12)
    const pass = floor(passes)
    const passFade = float(1).sub(smoothstep(0.25, 0.6, fwidth(passes)))
    const blend = smoothstep(0, 0.08, fract(passes))
    const shadeOf = (k: any) => fract(sin(k.mul(12.9898).add(aField.z.mul(78.233))).mul(43758.5453)).sub(0.5)
    const passShade = mix(shadeOf(pass.sub(1)), shadeOf(pass), blend).mul(0.12)
    const overlap = float(1)
      .sub(smoothstep(0.01, 0.04, min(fract(passes), float(1).sub(fract(passes)))))
      .mul(-0.07)
    const passTint = float(1).add(passShade.add(overlap).mul(alongRows.mul(0.6).add(0.4)).mul(passFade))
    // Per-field shade (variety, planting date).
    const fieldShade = float(1).add(aField.z.mul(0.08))
    const lit = fromAbove.mul(passTint).mul(fieldShade)
    // Near the camera the canopy is the soil the real plants stand on; lifted, it matches the upper 3D corn
    // crown luminance cleanly across the 60–100 m LOD handover.
    const c = mix(soil, lit.mul(mix(float(0.78), float(0.94), lifted)), smoothstep(0.03, 0.2, lifted)).toVar()

    // Softened perimeter foliage skirt: transitions smoothly from soil/base shadow into sunlit upper leaves
    // and tassel haze without dark noise troughs or curb lines.
    const wallFoliage = mix(green, u.dryColor, st.dry)
    const wallBaseTone = mix(mix(soil, wallFoliage.mul(0.68), 0.55), mix(u.soilColor, u.dryColor, 0.5), u.harvested)
    const wallTopTone = mix(wallFoliage.mul(0.95), mix(u.dryColor, green, 0.15).mul(0.84), u.harvested)
    const wallCrownHaze = st.tassel
      .mul(float(1).sub(st.dry))
      .mul(smoothstep(0.65, 1, aCanopy.w))
      .mul(0.14)
    const wallColor = mix(
      wallBaseTone,
      mix(wallTopTone, u.tasselColor.mul(0.78), wallCrownHaze),
      smoothstep(0, 0.85, aCanopy.w)
    )
    const wallMod = clamp(wallTex, 0.78, 1.22)
    const side = mix(soil, wallColor.mul(wallMod), smoothstep(0.06, 0.28, lifted))
    c.assign(mix(c, side, wall))

    // Flattened corn: crushed, browner stalks lying along the direction of travel, soil showing between them,
    // darker towards the standing edge.
    const stalkCover = mix(float(0.6), smoothstep(0.3, 0.6, tangle), stalkFade)
    const crushed = mix(u.soilColor.mul(0.8), mix(green.mul(0.5), u.dryColor.mul(0.55), 0.55), stalkCover)
    c.assign(
      mix(
        c,
        crushed,
        flat
          .mul(smoothstep(0.3, 1, lifted))
          .mul(noHarvest)
          .mul(float(1).sub(wall))
      )
    )
    c.mulAssign(float(1).sub(flat.mul(float(1).sub(flat)).mul(4).mul(0.35).mul(lifted)))
    c.mulAssign(float(1).add(vField.x.mul(0.16)))
    c.assign(mix(c, c.mul(vec3(1.18, 1.08, 0.7)), vField.y.mul(0.3)))
    const debug = mix(color(LOD_COLORS[0]), color(LOD_COLORS[3]), lifted)
    return vec4(mix(c, debug, u.debugLods), 1)
  })

  const normal = Fn(() => {
    // Analytical row-ridge slope perpendicular to row direction so row ridges light cleanly under raking sun.
    const across3 = vec3(aField.y.negate(), float(0), aField.x)
    const activeCanopy = smoothstep(0.04, 0.35, lifted)
    const rowSlope = sin(rows.mul(6.283185))
      .mul(rowFade)
      .mul(st.closure)
      .mul(float(1).sub(u.harvested))
      .mul(float(1).sub(wall))
      .mul(float(1).sub(flat))
      .mul(activeCanopy)
    const ridgedWorld = normalize(normalize(vCanopyNormal).sub(across3.mul(rowSlope.mul(0.55))))
    const baseViewN = transformNormalToView(ridgedWorld.mul(faceDirection))
    // Leaf-streak + macro canopy clump derivative bump (attenuated at grazing angles and below a pixel).
    const topRelief = mix(streaks.add(macroClumps.mul(0.8)), tangle.mul(stalkFade).mul(0.65), flat)
    const bumpHeight = mix(topRelief, wallTex.mul(0.5), wall)
    const viewDir = normalize(cameraPosition.sub(positionWorld))
    const grazingAtten = smoothstep(0.06, 0.28, abs(dot(ridgedWorld, viewDir)))
    const bumpStrength = mix(float(0.02), mix(mix(float(0.24), float(0.12), flat), float(0.1), wall), activeCanopy).mul(
      grazingAtten
    )
    return perturbNormal(baseViewN, bumpHeight, bumpStrength)
  })

  const ridgeCrest = cos(rows.mul(6.283185)).negate().mul(0.5).add(0.5).mul(rowFade)
  const canopyRough = mix(
    float(0.88),
    mix(float(0.74), float(0.68), ridgeCrest),
    st.closure.mul(float(1).sub(st.dry)).mul(smoothstep(0.05, 0.4, lifted))
  )

  const canopyTranslucency = Fn(() => {
    const leafBase = mix(st.green, u.dryColor, st.dry)
    const warmSSS = leafBase.rgb.mul(vec3(1.18, 1.32, 0.38)).mul(u.sunColor.rgb)
    const activeFoliage = smoothstep(0.15, 0.75, lifted)
      .mul(float(1).sub(u.harvested))
      .mul(float(1).sub(flat.mul(0.8)))
      .mul(st.closure.mul(0.7).add(0.3))
    const wallFactor = mix(float(1), smoothstep(0.25, 0.95, aCanopy.w).mul(0.75), wall)
    const canopyLamina = float(0.86).add(streaks.mul(0.22))
    const strength = u.translucency
      .mul(0.5)
      .mul(activeFoliage)
      .mul(wallFactor)
      .mul(canopyLamina)
      .mul(float(1).sub(u.debugLods))
    return backlitSSSNode({
      sunDir: u.sunDirection,
      strength,
      power: 3.2,
      tint: warmSSS
    })
  })

  const material = new MeshPhysicalNodeMaterial({
    side: DoubleSide,
    roughness: 0.8,
    metalness: 0
  })
  const wallContactAO = contactAONode({
    heightNode: mix(float(1), aCanopy.w, wall),
    height: 0.55,
    strength: 0.24,
    creviceStrength: 0.1,
    floor: 0.68
  })
  material.positionNode = position()
  material.colorNode = albedo()
  material.normalNode = normal()
  material.roughnessNode = specularAARoughnessNode(clamp(canopyRough.sub(streaks.mul(0.05)), 0.52, 0.95), 0.42)
  material.aoNode = mix(float(1), wallContactAO, smoothstep(0.08, 0.35, lifted))
  material.emissiveNode = canopyTranslucency()
  material.specularIntensityNode = mix(float(0.04), float(0.06), ridgeCrest.mul(smoothstep(0.1, 0.5, lifted)))
  material.specularColorNode = mix(st.green, vec3(1), 0.22)
  return material
}
