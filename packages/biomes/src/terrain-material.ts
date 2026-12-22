import {
  Color,
  DataArrayTexture,
  DataTexture,
  LinearFilter,
  MeshPhysicalNodeMaterial,
  type MeshStandardNodeMaterial,
  RGBAFormat,
  RGFormat,
  Vector2,
  Vector3,
  Vector4,
  type Node
} from 'three/webgpu'
import {
  Fn,
  If,
  abs,
  asin,
  atan,
  attribute,
  cameraPosition,
  cameraViewMatrix,
  clamp,
  dFdx,
  dFdy,
  distance,
  dot,
  float,
  floor,
  fract,
  int,
  log2,
  max,
  min,
  mix,
  modelWorldMatrix,
  mx_cell_noise_float,
  mx_noise_float,
  mx_worley_noise_float_2d,
  normalGeometry,
  normalView,
  normalWorldGeometry,
  normalize,
  positionGeometry,
  positionLocal,
  positionView,
  positionWorld,
  pow,
  round,
  select,
  sin,
  smoothstep,
  sqrt,
  step,
  texture,
  time,
  uniform,
  varying,
  vec2,
  vec3,
  vec4
} from 'three/tsl'
import { voxelDelta, voxelFaceAxis, voxelNormalView } from 'threejs-heightfield'
import { CURVATURE_NORMAL_SCALE } from './chunk.ts'
import {
  BUMP_OVERSAMPLE,
  DETAIL_PERIOD,
  detailCycles,
  voxelOffset,
  FAR_DETAIL_OCTAVES,
  FORMATION_BEDS,
  HILL_BREAK_OCTAVES,
  HILL_BREAK_WAVELENGTH,
  MID_DETAIL_BAND,
  OCTAVE_FULL,
  OCTAVE_ZERO
} from './detail.ts'
import { SEA_BANDS } from './seabed.ts'
import { getTerrainDetailTextures } from './terrain-detail-textures.ts'

/** How the terrain is coloured. */
export type TerrainDebug = 'none' | 'biomes' | 'lod' | 'splat'

/** Look of the terrain surface. All values are live through the returned uniforms. */
export interface TerrainMaterialOptions {
  /** Debug view: `biomes` (biome map colours), `lod` (tint by quadtree level), `splat` (rock/snow/sand/wet). */
  debug: TerrainDebug
  /** Strength of the procedural colour variation and micro bumps (0 = flat vertex colours). */
  detail: number
  /** Scale multiplier of the detail noise (higher = finer). */
  detailScale: number
  /** Distance over which detail fades out, metres. */
  detailDistance: number
  /** Bump strength of the micro relief. */
  bump: number
  /** Overall brightness multiplier of the ground colour. */
  brightness: number
  /** Saturation multiplier of the ground colour (1 = as generated). */
  saturation: number
  /** Draw as wireframe. */
  wireframe: boolean
  /** 0 = smooth (default) … 1 = Minecraft-like blocks: the surface snaps to the voxel grid, its normals to the axes. */
  voxel: number
  /** Edge of a voxel, metres. */
  voxelSize: number
}

/** Default terrain look. */
export const DEFAULT_TERRAIN_MATERIAL: TerrainMaterialOptions = {
  debug: 'none',
  detail: 1,
  detailScale: 1,
  detailDistance: 220,
  bump: 1,
  brightness: 1,
  saturation: 1,
  wireframe: false,
  voxel: 0,
  voxelSize: 1
}

/**
 * Creates the uniforms behind a terrain material. Exported so the {@link TerrainUniforms} type is
 * documented in full; `WorldTerrain` creates and updates them for you.
 */
const blankPlanetTex = new DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, RGBAFormat)
blankPlanetTex.minFilter = LinearFilter
blankPlanetTex.magFilter = LinearFilter
blankPlanetTex.needsUpdate = true
// Canopy clipmap before `WorldTerrain` attaches one: three layers, all unknown (no canopy).
const blankCanopyTex = new DataArrayTexture(new Uint8Array(2 * 3), 1, 1, 3)
blankCanopyTex.format = RGFormat
blankCanopyTex.needsUpdate = true

export function createTerrainUniforms(o: TerrainMaterialOptions = DEFAULT_TERRAIN_MATERIAL) {
  return {
    /** Detail strength. */
    detail: uniform(o.detail),
    /** Detail noise scale. */
    detailScale: uniform(o.detailScale),
    /** Detail fade distance, metres. */
    detailDistance: uniform(o.detailDistance),
    /** Bump strength. */
    bump: uniform(o.bump),
    /** Brightness multiplier. */
    brightness: uniform(o.brightness),
    /** Saturation multiplier. */
    saturation: uniform(o.saturation),
    /** Voxel style, 0 (smooth) … 1 (blocks). */
    voxel: uniform(o.voxel),
    /** Voxel edge, metres. */
    voxelSize: uniform(o.voxelSize),
    /** Slope (rise/run) where bare rock takes over (synced from the world's `ground.rockSlope`). */
    rockSlope: uniform(0.85),
    /** Temperature (°C) below which snow settles (synced from `ground.snowTemperature`). */
    snowTemperature: uniform(-3),
    /** Height band around sea level that is sand, metres (synced from `ground.sandBand`). */
    sandBand: uniform(1.2),
    /** Rock colour (linear). */
    rockColor: uniform(new Color('#7a756e')),
    /** Snow colour (linear). */
    snowColor: uniform(new Color('#f2f5f8')),
    /** Sand colour (linear). */
    sandColor: uniform(new Color('#d8c393')),
    /** Mud colour (linear). */
    mudColor: uniform(new Color('#3f3a2c')),
    /** Turquoise of shallow shelves below the waterline (linear). */
    shelfColor: uniform(new Color('#2f9e93')),
    /** Blue-green of the mid depths (linear). */
    slopeColor: uniform(new Color('#1a6b74')),
    /** Dark blue of the deep ocean (linear). */
    abyssColor: uniform(new Color('#0b3247')),
    /** Planet centre in render space (`-origin`). */
    planetCenter: uniform(new Vector3(0, 0, 0)),
    /** Planet radius, metres. */
    planetRadius: uniform(60_000),
    /** Unit direction to the sun in world space. */
    sunDirection: uniform(new Vector3(0.6, 0.55, 0.35).normalize()),
    /** Sun light colour (linear). */
    sunColor: uniform(new Color('#fff5e4')),
    /** 1 = blend baked equirectangular day/roughness planet maps from orbit. */
    usePlanetMaps: uniform(0),
    /** Baked equirectangular day/albedo map. */
    albedoMap: texture(blankPlanetTex),
    /** Baked equirectangular PBR mask (`R = water`, `G = roughness`, `B = elev`, `A = snow`). */
    surfaceMaskMap: texture(blankPlanetTex),
    /** Width of `albedoMap` / `surfaceMaskMap` for seam-free explicit mip selection. */
    planetMapWidth: uniform(1024),
    /** 1 = enable emissive night-side city lights. */
    useNightLights: uniform(0),
    /** Baked equirectangular city night-lights map. */
    nightLightsMap: texture(blankPlanetTex),
    /** Width of `nightLightsMap`. */
    nightLightsWidth: uniform(2048),
    /** Emissive strength of night-side city lights. */
    nightLightsIntensity: uniform(2.4),
    /** Tint of night-side city lights (linear). */
    nightLightsColor: uniform(new Color('#ffbd72')),
    /** 1 = cast cloud shadows onto sunlit planet terrain and dim night lights under cloud decks. */
    useClouds: uniform(0),
    /** Baked equirectangular cloud map (`R = density`). */
    cloudMap: texture(blankPlanetTex),
    /** Width of `cloudMap`. */
    cloudMapWidth: uniform(1024),
    /** Strength of cloud shadows cast onto sunlit ground (`0..1`). */
    cloudShadowStrength: uniform(0.62),
    /** Cloud layer altitude above planet radius, metres (used for sun-angle shadow parallax). */
    cloudAltitude: uniform(1800),
    /** Cloud longitudinal drift offset, radians. */
    cloudOffset: uniform(0),
    /** Cover clipmap of the distant canopy, one layer per level (see `CanopyCover`); `WorldTerrain` sets it. */
    canopyCover: texture(blankCanopyTex),
    /** Lattice points per side of each canopy clipmap level. */
    canopySize: uniform(1),
    /** Canopy level 0 (finest): 1/spacing (1/m), camera lattice x and z, reach in lattice cells. */
    canopyLevel0: uniform(new Vector4()),
    /** Canopy level 1: as `canopyLevel0`. */
    canopyLevel1: uniform(new Vector4()),
    /** Canopy level 2 (coarsest): as `canopyLevel0`. */
    canopyLevel2: uniform(new Vector4()),
    /** Render-space position of the local frame origin the cover field is laid out in. */
    canopyFrame: uniform(new Vector3()),
    /** Local frame's east axis. */
    canopyEast: uniform(new Vector3(1, 0, 0)),
    /** Local frame's north axis. */
    canopyNorth: uniform(new Vector3(0, 0, -1)),
    /** Local frame's up axis. */
    canopyUp: uniform(new Vector3(0, 1, 0)),
    /** Planet radius for the local frame's projection, metres; 0 on flat worlds. */
    canopyRadius: uniform(0),
    /** Distance where canopy starts to replace the ground, metres. */
    canopyStart: uniform(600),
    /** Distance where the canopy is complete, metres. */
    canopyEnd: uniform(1400),
    /** Distance where the live cover clipmap ends (the coarsest level's reach), metres; 0 without one. */
    canopyFar: uniform(0),
    /** 1 = draw distant canopy (from the clipmap, and from the planet maps' cover where they take over). */
    canopyOn: uniform(1),
    /** Camera altitude where the planet maps' cover starts to replace the clipmap's, metres. */
    canopyMapStart: uniform(10_000),
    /** Camera altitude where only the planet maps' cover is left, metres. */
    canopyMapEnd: uniform(30_000),
    /** Relief of the canopy bumps, × `canopyHeight`. */
    canopyRelief: uniform(1.1),
    /** Canopy height for the relief, metres. */
    canopyHeight: uniform(18),
    /** Forest floor albedo under full cover, × the ground's. */
    canopyFloor: uniform(0.82)
  }
}

/** Uniforms behind a terrain material, for live tweaks. */
export type TerrainUniforms = ReturnType<typeof createTerrainUniforms>

// Screen-space bump from a procedural height (Mikkelsen, "Bump Mapping Unparametrized Surfaces on the GPU").
// `det / |sx × sy|` is the cosine between the shading normal and the rasterized face. Skirt walls copy their border's
// normal, so there it collapses and the gradient of the height down the wall shaded a dotted dark line along LOD seams
// (#20); the bump fades out where the face turns away from the normal.
function perturbNormal(height: Node<'float'>, scale: Node<'float'>, baseNormal: Node<'vec3'> = normalView) {
  const sx = dFdx(positionView)
  const sy = dFdy(positionView)
  const n = baseNormal
  const r1 = sy.cross(n)
  const r2 = n.cross(sx)
  const det = sx.dot(r1)
  const facing = smoothstep(0.5, 0.8, det.abs().div(max(sx.cross(sy).length(), 1e-12)))
  const dh = vec2(dFdx(height), dFdy(height)).mul(scale).mul(facing)
  const grad = det.sign().mul(dh.x.mul(r1).add(dh.y.mul(r2)))
  return det.abs().mul(n).sub(grad).normalize()
}

/**
 * Perlin noise (the gradient set, fade and scale of `mx_noise_float`) whose lattice wraps at `period` cells per axis,
 * so `tiledNoise(p + period) == tiledNoise(p)`. `period` holds whole numbers (exact in float32 below 2^24). Gradients
 * come from `mx_cell_noise_float` hashed on the wrapped cell.
 */
const tiledNoise = Fn(([pIn, periodIn]: [Node<'vec3'>, Node<'vec3'>]) => {
  const p = vec3(pIn).toVar()
  const period = vec3(periodIn).toVar()
  const cell = floor(p).toVar()
  const f = p.sub(cell).toVar()
  // Wrap into [0, period); the two corrections catch a quotient rounded across a whole number.
  const i0 = cell.sub(period.mul(floor(cell.div(period)))).toVar()
  i0.subAssign(period.mul(step(period, i0)))
  i0.addAssign(period.mul(step(i0, vec3(-0.5))))
  const i1 = i0.add(1).toVar()
  i1.subAssign(period.mul(step(period, i1)))
  const corner = (
    cx: Node<'float'>,
    cy: Node<'float'>,
    cz: Node<'float'>,
    fx: Node<'float'>,
    fy: Node<'float'>,
    fz: Node<'float'>
  ) => {
    const h = min(floor(mx_cell_noise_float(vec3(cx, cy, cz).add(0.5)).mul(16)), 15)
    const u = select(h.lessThan(8), fx, fy)
    const v = select(h.lessThan(4), fy, select(h.equal(12).or(h.equal(14)), fx, fz))
    return select(fract(h.mul(0.5)).greaterThan(0.25), u.negate(), u).add(
      select(fract(h.mul(0.25)).greaterThan(0.375), v.negate(), v)
    )
  }
  const g = f.sub(1)
  const w = f
    .mul(f)
    .mul(f)
    .mul(f.mul(f.mul(6).sub(15)).add(10))
  const z0 = mix(
    mix(corner(i0.x, i0.y, i0.z, f.x, f.y, f.z), corner(i1.x, i0.y, i0.z, g.x, f.y, f.z), w.x),
    mix(corner(i0.x, i1.y, i0.z, f.x, g.y, f.z), corner(i1.x, i1.y, i0.z, g.x, g.y, f.z), w.x),
    w.y
  )
  const z1 = mix(
    mix(corner(i0.x, i0.y, i1.z, f.x, f.y, g.z), corner(i1.x, i0.y, i1.z, g.x, f.y, g.z), w.x),
    mix(corner(i0.x, i1.y, i1.z, f.x, g.y, g.z), corner(i1.x, i1.y, i1.z, g.x, g.y, g.z), w.x),
    w.y
  )
  return mix(z0, z1, w.z).mul(0.982)
}).setLayout({
  name: 'tiledNoise',
  type: 'float',
  inputs: [
    { name: 'p', type: 'vec3' },
    { name: 'period', type: 'vec3' }
  ]
})

/**
 * The terrain's node material: per-vertex biome soil colours, per-pixel rock / snow / sand / mud from
 * slope, temperature, height and rivers, then procedural detail that depends on the ground (rock
 * grain, snow sparkle, sand ripples, wet darkening) and micro bumps, all
 * fading out with distance so far LODs don't shimmer. Each chunk mesh must set
 * `userData.detailOffset` (its centre modulo the detail period, a `Vector3`), `userData.level`,
 * `userData.morphRange` (`Vector2(splitDistance, parentSplitDistance)`, the geomorph band) and `userData.center` (its
 * float64 centre, for the voxel grid).
 */
export function createTerrainMaterial(input: Partial<TerrainMaterialOptions> = {}): {
  material: MeshStandardNodeMaterial
  uniforms: TerrainUniforms
  setDebug: (debug: TerrainDebug) => void
} {
  const o = { ...DEFAULT_TERRAIN_MATERIAL, ...input }
  const u = createTerrainUniforms(o)
  const material = new MeshPhysicalNodeMaterial({ wireframe: o.wireframe })
  material.name = 'WorldTerrain'
  material.envMapIntensity = 0.34
  material.ior = 1.28

  // Detail coordinates: chunk-local position + the chunk's centre modulo `DETAIL_PERIOD` (float32-safe at planet scale).
  // The modulo jumps by a period between chunks either side of a multiple of it, so every octave and detail texture
  // below makes whole cycles per period (`detailCycles`) and wraps there, and the jump lands on the same detail
  // (biomes #93: the plain noise drew straight cuts every 4096 m). Octaves of `detailScale` round their cycles live.
  const offset = uniform(new Vector3()).onObjectUpdate(({ object }) => object?.userData.detailOffset)
  const level = uniform(0).onObjectUpdate(({ object }) => object?.userData.level ?? 0)
  const pRaw = positionLocal.add(offset)
  const along = (axis: Node<'float'>, cycles: Node<'float'>) => axis.mul(cycles.div(DETAIL_PERIOD))
  // Noise of `frequency` cycles per metre on the detail coordinate, warped by `warp` (noise units).
  const tiled = (frequency: number, warp?: Node<'vec3'>) => {
    const n = detailCycles(frequency)
    const q = pRaw.mul(n / DETAIL_PERIOD)
    return tiledNoise(warp ? q.add(warp) : q, vec3(n))
  }
  // Whole cycles per period of an octave of `frequency` × `detailScale` cycles per metre.
  const scaledCycles = (frequency: number) => max(round(u.detailScale.mul(frequency * DETAIL_PERIOD)), 1)
  const tiledScaled = (frequency: number) => {
    const n = scaledCycles(frequency)
    return tiledNoise(pRaw.mul(n.div(DETAIL_PERIOD)), vec3(n))
  }
  // Lattice period of a noise axis that does not run along the detail coordinate (a height or a constant): far out of
  // its range, so it never repeats in view.
  const FREE = 4096

  const vertexBase = attribute<'vec3'>('color', 'vec3')
  const climate = attribute<'vec4'>('climate', 'vec4')
  const biome = attribute<'vec3'>('biomeColor', 'vec3')

  // Heightfield curvature packed into vertex normal length (`1 ± CURVATURE_NORMAL_SCALE`),
  // evaluated in the vertex stage so triangles interpolate a smooth continuous scalar.
  const curvature = clamp(
    varying(normalGeometry.length(), 'v_terrainCurvature').sub(1).div(CURVATURE_NORMAL_SCALE),
    -1,
    1
  )
  const cavity = clamp(curvature.negate(), 0, 1)
  const ridge = clamp(curvature, 0, 1)

  // Geomorph: a chunk starts on its parent level's surface and refines to its own as the camera closes in,
  // so a level swap morphs instead of snapping. `morphPosition` is the per-vertex offset to the parent
  // surface (see `ChunkData`). The blend uses the vertex's own distance, so neighbouring chunks of the same
  // level compute the same factor at a shared vertex and still meet.
  const morph = attribute<'vec3'>('morphPosition', 'vec3')
  const morphRange = uniform(new Vector2(0, -1)).onObjectUpdate(({ object }) => object?.userData.morphRange)
  const refine = smoothstep(
    morphRange.y,
    morphRange.x,
    distance(modelWorldMatrix.mul(positionGeometry), cameraPosition)
  )
  const morphed = positionLocal.add(morph.mul(refine.oneMinus()))
  // Voxel style (biomes #43): each vertex snaps toward the world voxel lattice, in a chunk-local frame offset by the
  // centre modulo a whole number of voxels, so neighbours snap a shared vertex alike. With near chunks tessellated far
  // finer than a voxel, the snapped grid forms flat block tops and vertical sides; coarse far chunks step instead.
  const noVoxelOrigin = new Vector3()
  const voxelOrigin = uniform(new Vector3()).onObjectUpdate(({ object }) => {
    const d = object?.userData
    const c = d?.center as number[] | undefined
    if (!d || !c) return noVoxelOrigin
    const size = u.voxelSize.value
    const v: Vector3 = (d.voxelOrigin ??= new Vector3())
    return v.set(voxelOffset(c[0], size), voxelOffset(c[1], size), voxelOffset(c[2], size))
  })
  material.positionNode = morphed.add(voxelDelta(morphed.add(voxelOrigin), u.voxel, u.voxelSize))

  const camDist = distance(positionWorld, cameraPosition)
  const nearRaw = smoothstep(u.detailDistance, u.detailDistance.mul(0.25), camDist)
  const nearMix = clamp(nearRaw.mul(u.detail), 0, 1)
  const detailCap = clamp(u.detail, 0, 1)

  // Screen-space pixel footprint (metres), geometric-mean grazing footprint, and planetary direction
  // derivatives evaluated once in uniform control flow so WGSL fragment rules are always satisfied.
  const dxLocal = dFdx(positionLocal).length()
  const dyLocal = dFdy(positionLocal).length()
  const pxFootprint = dxLocal.max(dyLocal)
  const effFootprint = sqrt(max(dxLocal, 1e-4).mul(max(dyLocal, 1e-4)))
  const pxDetailFootprint = pxFootprint.mul(max(u.detailScale, 0.1))
  const resolved = (wavelength: number) => smoothstep(2.4, 6.0, float(wavelength).div(max(pxDetailFootprint, 1e-4)))
  const bodyDir = normalize(positionWorld.sub(u.planetCenter))
  const dBody = dFdx(bodyDir).length().max(dFdy(bodyDir).length())
  // Triplanar weights follow the block faces under the voxel style, so block sides project side-on.
  // `mix`, not `select`: exactly the geometric normal at 0, and no branch (see `voxelDelta`).
  const triRaw = pow(abs(mix(normalize(normalWorldGeometry), voxelFaceAxis(), clamp(u.voxel, 0, 1))), 4)
  const triW = triRaw.div(max(triRaw.x.add(triRaw.y).add(triRaw.z), 1e-4))
  const planetBlend = u.usePlanetMaps.mul(smoothstep(120, 320, pxFootprint))

  // Spherical planet equirectangular maps, sampled once (explicit mip from the body-direction footprint, so the
  // longitude seam never forces the smallest mip). Past 120-320 m/px `planetBlend` swaps the whole shaded colour for
  // the map, so close-to-9 km aerial views keep crisp procedural relief without map smearing.
  const equirect = (dir: Node<'vec3'>) =>
    vec2(
      atan(dir.x, dir.z)
        .div(2 * Math.PI)
        .add(0.5),
      asin(clamp(dir.y, -1, 1))
        .div(Math.PI)
        .add(0.5)
    )
  const explicitLod = (width: Node<'float'>) => clamp(log2(max(dBody.mul(width).div(2 * Math.PI), 1e-4)), 0, 8)
  const planetUv = equirect(bodyDir)
  const planetLod = explicitLod(u.planetMapWidth).mul(u.usePlanetMaps)
  const albedoTex = u.albedoMap.sample(planetUv).level(planetLod)
  const maskTex = u.surfaceMaskMap.sample(planetUv).level(planetLod)
  // Macro albedo hand-off (biomes #79). The vertex colour is one biome mix that only changes across biome
  // borders (kilometres apart), and the near/mid/far detail layers modulate it by a few percent, so between
  // the near detail band and the orbital switch above (about 1-100 km up) the land read as one flat colour.
  // The planet map carries the macro colour (climate belts, dunes, taiga, tonal mottling, macro rock and
  // snow): once a pixel covers a few metres it becomes the soil base colour, and every per-pixel override
  // and detail layer still applies on top, so the terrain fades into exactly the colour the orbital map
  // shows. Texels touching water (coasts, rivers) keep the vertex colour so the map's ocean never tints a beach.
  const macroHandoff = u.usePlanetMaps.mul(smoothstep(3, 18, effFootprint)).mul(smoothstep(0.35, 0.05, maskTex.r))
  const base = mix(vertexBase, albedoTex.rgb, macroHandoff)

  // Mid-scale non-repeating world-space detail (~4.5 m, ~12 m, ~42 m, ~118 m) using geometric-mean
  // `effFootprint` so shallow grazing plains retain natural organic breakup without periodic stripes.
  const midBand = smoothstep(
    u.detailDistance.mul(MID_DETAIL_BAND.fadeEnd),
    u.detailDistance.mul(MID_DETAIL_BAND.fadeStart),
    camDist
  )
  const farBand = midBand.oneMinus()
  const midFade = midBand.mul(u.detail)
  const midDetailMix = clamp(midFade, 0, 1)
  const microMix = smoothstep(24, 4, camDist).mul(detailCap).mul(planetBlend.oneMinus())
  const nearTexMix = smoothstep(520, 120, camDist)
    .mul(smoothstep(22, 4.0, pxFootprint))
    .mul(detailCap)
    .mul(planetBlend.oneMinus())
  const sandTexMix = smoothstep(135, 35, camDist).mul(detailCap).mul(planetBlend.oneMinus())
  const texAnyMix = max(nearTexMix, microMix)
  const activeDetailMix = max(texAnyMix, midDetailMix.mul(0.85)).mul(planetBlend.oneMinus())
  const wMidTuft = smoothstep(1.1, 0.28, effFootprint).mul(smoothstep(2.6, 0.7, pxFootprint))
  const wMidGrain = smoothstep(2.4, 0.55, effFootprint).mul(smoothstep(5.5, 1.5, pxFootprint))
  const wMidClump = smoothstep(4.2, 1.0, effFootprint).mul(smoothstep(11.5, 2.8, pxFootprint))
  const wMidFine = smoothstep(7.2, 1.8, effFootprint).mul(smoothstep(13.5, 3.6, pxFootprint))
  const wMidCoarse = smoothstep(14, 3.8, effFootprint).mul(smoothstep(14, 4.5, pxFootprint))
  const wMidMeso = smoothstep(42, 12, effFootprint).mul(smoothstep(26, 8.0, pxFootprint))
  const midVec = Fn(() => {
    const out = vec4(0).toVar()
    If(midFade.greaterThan(0.002), () => {
      const mMeso = tiled(0.0085).mul(wMidMeso)
      const mCoarse = tiled(0.024, vec3(mMeso.mul(0.35), 0, mMeso.mul(-0.3))).mul(wMidCoarse)
      const mFine = tiled(0.085, vec3(mCoarse.mul(0.4), 0.7, mCoarse.mul(-0.35))).mul(wMidFine)
      const mGrain = tiled(0.35, vec3(mFine.mul(0.35), 2.1, mCoarse.mul(0.25))).mul(wMidGrain)
      out.assign(vec4(mCoarse, mFine, mMeso, mGrain))
    })
    return out
  })()
  const midCoarse = midVec.x
  const midFine = midVec.y
  const midMeso = midVec.z
  const midGrain = midVec.w
  const midDetailHigh = Fn(() => {
    const out = vec2(0).toVar()
    If(midFade.greaterThan(0.002), () => {
      const mClump = tiled(0.19, vec3(midFine.mul(0.28), 1.9, midCoarse.mul(-0.22))).mul(wMidClump)
      const mTuft = tiled(0.85, vec3(midGrain.mul(0.35), 3.7, midFine.mul(-0.3))).mul(wMidTuft)
      out.assign(vec2(mClump, mTuft))
    })
    return out
  })()
  const midClump = midDetailHigh.x
  const midTuft = midDetailHigh.y
  const mid = midCoarse.mul(0.32).add(midFine.mul(0.42)).add(midMeso.mul(0.22))

  // Hardware-mipmapped triplanar PBR detail textures (Tier 1 Micro ~0.95 m + zero-warp dual-rotation Tier 2 Near/Mid
  // cross-faded out to 420 m with a pxFootprint horizon guard). Each rotation is a Pythagorean triple (cos, sin) =
  // (a, b) / h, so a texture of a multiple of h cycles per period still repeats whole across it once rotated (#93).
  const { soilNormalMap, soilSurfaceMap, sandNormalMap } = getTerrainDetailTextures()
  const [cM, sM, hM] = [12 / 13, 5 / 13, 13]
  const [cA, sA, hA] = [35 / 37, 12 / 37, 37]
  const [cB, sB, hB] = [20 / 29, 21 / 29, 29]
  const rotUv = (uv: Node<'vec2'>) =>
    vec2(uv.x.mul(cM).add(uv.y.mul(sM)).add(0.37), uv.y.mul(cM).sub(uv.x.mul(sM)).add(0.71))
  const unrotNormal = (n: Node<'vec2'>) => vec2(n.x.mul(cM).sub(n.y.mul(sM)), n.y.mul(cM).add(n.x.mul(sM)))
  const rotUvA = (uv: Node<'vec2'>) =>
    vec2(uv.x.mul(cA).sub(uv.y.mul(sA)).add(0.13), uv.y.mul(cA).add(uv.x.mul(sA)).add(0.41))
  const unrotNormalA = (n: Node<'vec2'>) => vec2(n.x.mul(cA).add(n.y.mul(sA)), n.y.mul(cA).sub(n.x.mul(sA)))
  const rotUvB = (uv: Node<'vec2'>) =>
    vec2(uv.x.mul(cB).add(uv.y.mul(sB)).add(0.29), uv.y.mul(cB).sub(uv.x.mul(sB)).add(0.61))
  const unrotNormalB = (n: Node<'vec2'>) => vec2(n.x.mul(cB).sub(n.y.mul(sB)), n.y.mul(cB).add(n.x.mul(sB)))
  const applyRot = (uv: Node<'vec2'>, rotMode: 'none' | 'micro' | 'a' | 'alt') =>
    rotMode === 'micro' ? rotUv(uv) : rotMode === 'a' ? rotUvA(uv) : rotMode === 'alt' ? rotUvB(uv) : uv
  const undoRot = (n: Node<'vec2'>, rotMode: 'none' | 'micro' | 'a' | 'alt') =>
    rotMode === 'micro' ? unrotNormal(n) : rotMode === 'a' ? unrotNormalA(n) : rotMode === 'alt' ? unrotNormalB(n) : n
  const sampleTriplanar = (
    tex: DataTexture,
    scaleUv: Node<'float'>,
    lod: Node<'float'>,
    rotMode: 'none' | 'micro' | 'a' | 'alt' = 'none',
    drift: Node<'vec2'> | null = null
  ) => {
    const ux0 = pRaw.zy.mul(scaleUv)
    const uy0 = pRaw.xz.mul(scaleUv)
    const uz0 = pRaw.xy.mul(scaleUv)
    const ux = drift ? ux0.add(drift) : ux0
    const uy = drift ? uy0.add(drift) : uy0
    const uz = drift ? uz0.add(drift) : uz0
    return {
      sx: texture(tex, applyRot(ux, rotMode)).level(lod),
      sy: texture(tex, applyRot(uy, rotMode)).level(lod),
      sz: texture(tex, applyRot(uz, rotMode)).level(lod)
    }
  }
  const blendTri = (s: { sx: Node<'vec4'>; sy: Node<'vec4'>; sz: Node<'vec4'> }) =>
    s.sx.mul(triW.x).add(s.sy.mul(triW.y)).add(s.sz.mul(triW.z))
  const triNormalDeltaWorld = (
    s: { sx: Node<'vec4'>; sy: Node<'vec4'>; sz: Node<'vec4'> },
    rotMode: 'none' | 'micro' | 'a' | 'alt' = 'none'
  ) => {
    const rx = s.sx.rg.mul(2).sub(1)
    const ry = s.sy.rg.mul(2).sub(1)
    const rz = s.sz.rg.mul(2).sub(1)
    const tnX = undoRot(rx, rotMode)
    const tnY = undoRot(ry, rotMode)
    const tnZ = undoRot(rz, rotMode)
    return vec3(
      tnY.x.mul(triW.y).add(tnZ.x.mul(triW.z)),
      tnX.y.mul(triW.x).add(tnZ.y.mul(triW.z)),
      tnX.x.mul(triW.x).add(tnY.y.mul(triW.y))
    )
  }

  const tileScale = clamp(u.detailScale, 0.5, 1.35)
  // Texture repeats per metre, rounded to a multiple of `step` (the rotation's h) repeats per period.
  const tileRepeat = (perMetre: number, step: number) =>
    max(round(tileScale.mul((perMetre * DETAIL_PERIOD) / step)), 1).mul(step / DETAIL_PERIOD)
  const uvScaleMicro = tileRepeat(1.45, hM)
  const uvScaleA = tileRepeat(0.275, hA)
  const uvScaleB = tileRepeat(0.132, hB)
  const explicitDetailLod = (scaleUv: Node<'float'>, texSize: number, maxMip: number) =>
    clamp(log2(max(effFootprint.mul(scaleUv).mul(texSize), 1e-4)), 0, maxMip)
  const lodSoilMicro = explicitDetailLod(uvScaleMicro, 512, 8)
  const lodSoilA = explicitDetailLod(uvScaleA, 512, 8)
  const lodSoilB = explicitDetailLod(uvScaleB, 512, 8)
  const sandUvScaleMicro = tileRepeat(0.65, hM)
  const sandUvScaleA = tileRepeat(0.18, 1)
  const lodSandMicro = explicitDetailLod(sandUvScaleMicro, 256, 7)
  const lodSandA = explicitDetailLod(sandUvScaleA, 256, 7)
  const tileBlend = smoothstep(-0.22, 0.22, midFine.mul(0.6).add(midCoarse.mul(0.4)))

  // Gated triplanar soil normal/AO (skipped outside micro/mid distance thresholds using explicit mip LODs).
  const soilNormPacked = Fn(() => {
    const normDelta = vec3(0).toVar()
    const ao = float(1).toVar()
    If(nearTexMix.greaterThan(0.002), () => {
      const soilNormA = sampleTriplanar(soilNormalMap, uvScaleA, lodSoilA, 'a')
      const soilNormB = sampleTriplanar(soilNormalMap, uvScaleB, lodSoilB, 'alt')
      const midScalar = mix(blendTri(soilNormA), blendTri(soilNormB), tileBlend)
      const midDelta = mix(triNormalDeltaWorld(soilNormA, 'a'), triNormalDeltaWorld(soilNormB, 'alt'), tileBlend)
      normDelta.addAssign(midDelta.mul(nearTexMix.mul(0.5)))
      ao.mulAssign(mix(float(1), midScalar.b, nearTexMix.mul(0.48)))
    })
    If(microMix.greaterThan(0.002), () => {
      const soilNormMicro = sampleTriplanar(soilNormalMap, uvScaleMicro, lodSoilMicro, 'micro')
      const microScalar = blendTri(soilNormMicro)
      normDelta.addAssign(triNormalDeltaWorld(soilNormMicro, 'micro').mul(microMix.mul(0.6)))
      ao.mulAssign(mix(float(1), microScalar.b, microMix.mul(0.68)))
    })
    return vec4(normDelta, clamp(ao, 0.58, 1))
  })()
  const soilNormalDeltaWorld = soilNormPacked.xyz
  const soilMicroAO = soilNormPacked.w

  // Gated triplanar soil surface albedo/roughness/spec/pebble masks.
  const soilSurfPacked = Fn(() => {
    const out = vec4(0, 0.88, 0, 0).toVar()
    If(texAnyMix.greaterThan(0.002), () => {
      const midScalar = vec4(0.5).toVar()
      If(nearTexMix.greaterThan(0.002), () => {
        const soilSurfA = sampleTriplanar(soilSurfaceMap, uvScaleA, lodSoilA, 'a')
        const soilSurfB = sampleTriplanar(soilSurfaceMap, uvScaleB, lodSoilB, 'alt')
        midScalar.assign(mix(blendTri(soilSurfA), blendTri(soilSurfB), tileBlend))
      })
      const microScalar = vec4(0.5).toVar()
      If(microMix.greaterThan(0.002), () => {
        const soilSurfMicro = sampleTriplanar(soilSurfaceMap, uvScaleMicro, lodSoilMicro, 'micro')
        microScalar.assign(blendTri(soilSurfMicro))
      })
      const albedoDelta = midScalar.r
        .sub(0.5)
        .mul(nearTexMix.mul(0.56))
        .add(microScalar.r.sub(0.5).mul(microMix.mul(0.68)))
      const roughSample = mix(midScalar.g, midScalar.g.mul(0.55).add(microScalar.g.mul(0.45)), microMix)
      const rough = mix(float(0.88), clamp(roughSample.mul(0.32).add(0.66), 0.76, 0.98), texAnyMix)
      const mineralSpec = max(midScalar.b.mul(nearTexMix), microScalar.b.mul(microMix))
      const pebble = max(midScalar.a.mul(nearTexMix), microScalar.a.mul(microMix))
      out.assign(vec4(albedoDelta, rough, mineralSpec, pebble))
    })
    return out
  })()
  const soilAlbedoDelta = soilSurfPacked.x
  const soilRough = soilSurfPacked.y
  const soilMineralSpec = soilSurfPacked.z
  const pebbleMask = soilSurfPacked.w

  // Close-range low-frequency macro patches, Nyquist-filtered rock grain, and snow sparkle.
  const wRockGrain = resolved(0.85)
  const wSnowSparkle = resolved(0.25)
  const noise = Fn(() => {
    const n = vec3(0).toVar()
    If(nearMix.greaterThan(0.002), () => {
      const patch = tiled(0.045).mul(0.6).add(tiled(0.13).mul(0.25))
      const grainN = tiledScaled(1.2).mul(wRockGrain)
      const sparkleN = smoothstep(0.62, 0.88, tiledScaled(12)).mul(wSnowSparkle)
      n.assign(vec3(patch, grainN, sparkleN))
    })
    return n
  })()
  const patches = noise.x,
    grain = noise.y,
    sparkle = noise.z

  // Far detail: world-anchored octaves at 2.4 km / 760 m / 240 m, with both normalized scalar
  // (used for seabed/strata) and wavelength-scaled physical relief metres for aerial normal tilt.
  const farOffset = uniform(new Vector3()).onObjectUpdate(({ object }) => object?.userData.farOffset)
  const farPacked = Fn(() => {
    const out = vec3(0).toVar()
    If(u.detail.greaterThan(0.002), () => {
      const f = positionLocal.add(farOffset)
      const fRaw = float(0).toVar()
      const fBump = float(0).toVar()
      const fTone = float(0).toVar()
      for (const o of FAR_DETAIL_OCTAVES) {
        const w = smoothstep(o.wavelength * OCTAVE_FULL, o.wavelength * OCTAVE_ZERO, pxFootprint).oneMinus()
        const s = mx_noise_float(f.mul(1 / o.wavelength))
        fRaw.addAssign(s.mul(w.mul(o.amplitude)))
        fBump.addAssign(s.mul(w.mul(o.amplitude * o.wavelength * 0.14)))
        fTone.addAssign(mx_noise_float(f.mul(1 / o.wavelength).add(19.7)).mul(w.mul(o.amplitude)))
      }
      out.assign(vec3(fRaw, fBump, fTone))
    })
    return out
  })()
  const farDetail = farPacked.x.mul(farBand).mul(u.detail)
  const farBump = farPacked.y.mul(farBand).mul(u.detail)

  // Ground overrides per pixel (smooth, noise-broken edges at any LOD): steep → rock, cold → snow,
  // near the waterline → sand, along rivers → mud.
  const aboveSea = climate.x,
    temperature = climate.y,
    river = climate.z,
    slope = climate.w
  const rock = smoothstep(u.rockSlope.mul(0.7), u.rockSlope, slope.add(patches.mul(0.25)).add(farDetail.mul(0.08)))
  // Snow lies on benches and cirque floors and sheds off steep faces: each unit of slope (rise/run) counts as 2.5 °C
  // warmer (as in `World.ground`), so near the snowline the cover breaks into fields between bare rock instead of one
  // white cap (common #05). The far octaves lobe the snowline by about ±1 °C, some 170 m of height.
  const snow = smoothstep(
    u.snowTemperature.add(1.5),
    u.snowTemperature.sub(1.5),
    temperature.add(patches.mul(3)).add(farDetail.mul(8)).add(slope.mul(2.5))
  ).mul(smoothstep(1.8, 1.2, slope))
  // Talus scree aprons collect at cliff bases and steep gullies below the sheer rock threshold.
  const talusSlope = smoothstep(
    u.rockSlope.mul(0.54),
    u.rockSlope.mul(0.92),
    slope.add(cavity.mul(0.22)).add(patches.mul(0.16)).add(farDetail.mul(0.12))
  )
  const talus = talusSlope.mul(smoothstep(u.rockSlope.mul(1.35), u.rockSlope.mul(0.85), slope)).mul(snow.oneMinus())
  // Noise that breaks the sand and seabed band edges at every range, in metres. `patches` fades out
  // past `detailDistance` (its lookup is gated on `fade`), which left the aerial bands as bare
  // iso-height contours stepping along the mesh chords; `farDetail` is its world-anchored,
  // pixel-band-limited complement, so the break survives out to any range without shimmer or crawl.
  const sandJitter = patches
    .mul(u.sandBand)
    .mul(0.6)
    .add(midCoarse.mul(midFade).mul(u.sandBand.mul(0.45)))
    .add(farDetail.mul(u.sandBand.mul(0.8)))
  const sandFade = smoothstep(75, 6, pxFootprint)
  const sand = smoothstep(u.sandBand, u.sandBand.mul(0.3), aboveSea.abs().add(sandJitter))
    .mul(rock.oneMinus())
    .mul(sandFade)
  const flatSand = sand.mul(smoothstep(0.32, 0.08, slope))
  const wet = smoothstep(0.35, 0.85, river).mul(0.65)

  // Gated triplanar sand ripples (skipped completely on inland non-sand pixels).
  const sandMixWeight = max(texAnyMix, sandTexMix)
  const sandNormPacked = Fn(() => {
    const normDelta = vec3(0).toVar()
    const crest = float(0.5).toVar()
    If(flatSand.mul(sandMixWeight).greaterThan(0.002), () => {
      const sandA = sampleTriplanar(sandNormalMap, sandUvScaleA, lodSandA, 'none', vec2(midCoarse, midFine).mul(0.12))
      const sandScalarA = blendTri(sandA)
      normDelta.addAssign(triNormalDeltaWorld(sandA, 'none').mul(max(nearTexMix, sandTexMix).mul(0.95)))
      const sandScalarMicroB = float(sandScalarA.b).toVar()
      If(microMix.greaterThan(0.002), () => {
        const sandMicro = sampleTriplanar(sandNormalMap, sandUvScaleMicro, lodSandMicro, 'micro')
        const sandScalarMicro = blendTri(sandMicro)
        normDelta.addAssign(triNormalDeltaWorld(sandMicro, 'micro').mul(microMix.mul(0.8)))
        sandScalarMicroB.assign(sandScalarMicro.b)
      })
      crest.assign(
        mix(
          float(0.5),
          mix(sandScalarA.b, sandScalarMicroB.mul(0.5).add(sandScalarA.b.mul(0.5)), microMix),
          sandMixWeight
        )
      )
    })
    return vec4(normDelta, crest)
  })()
  const sandNormalDeltaWorld = sandNormPacked.xyz
  const sandCrest = sandNormPacked.w

  const sandRoughTex = Fn(() => {
    const out = float(0.68).toVar()
    If(flatSand.mul(sandMixWeight).greaterThan(0.002), () => {
      const sandA = sampleTriplanar(sandNormalMap, sandUvScaleA, lodSandA, 'none', vec2(midCoarse, midFine).mul(0.12))
      const sandScalarA = blendTri(sandA)
      const microA = float(sandScalarA.a).toVar()
      If(microMix.greaterThan(0.002), () => {
        const sandMicro = sampleTriplanar(sandNormalMap, sandUvScaleMicro, lodSandMicro, 'micro')
        microA.assign(blendTri(sandMicro).a)
      })
      out.assign(mix(float(0.68), mix(sandScalarA.a, microA, microMix.mul(0.5)), sandMixWeight))
    })
    return out
  })()

  // Below the waterline the ground reads turquoise → blue-green → dark with depth. Depth is evaluated
  // per fragment from that fragment's height above the sea (negative = below) plus the same
  // range-independent noise, so the smoothsteps are never a pure function of the interpolated vertex
  // height (which would draw the bands along the triangle interpolation at coarse aerial LODs).
  // Mirrors `seabedWeights`.
  const bedNoise = patches
    .mul(u.sandBand)
    .add(farDetail.mul(2.5))
    .mul(smoothstep(2.5, 14, pxFootprint))
  const depth = aboveSea.negate().add(bedNoise)
  const submerge = smoothstep(0, 1.5, depth)
  const shoreHeight = aboveSea.add(patches.mul(0.24)).add(soilAlbedoDelta.mul(0.38))
  const wetShore = smoothstep(u.sandBand.mul(1.25), -0.1, shoreHeight).mul(rock.oneMinus())
  const wetDark = pow(wetShore, 0.72)
  const wetSheenDist = smoothstep(42, 12, camDist)
  const distantBeachDamp = smoothstep(u.sandBand.mul(2.4), 0.1, shoreHeight)
    .mul(smoothstep(110, 220, camDist))
    .mul(rock.oneMinus())
  // Near-camera bed darkening rides the same 0 … 1.5 m `submerge` ramp as the seabed colours. Ramping it
  // over the first 35 cm made the bed just under the waterline near-black; the water's coverage fades out
  // over that band, so at grazing angles (≈0.3 m of depth per pixel row) it showed as a dark dashed
  // outline round every shore. The water's own Beer–Lambert absorption darkens deeper beds.
  const underwaterBedDark = mix(float(1), float(0.28), submerge.mul(smoothstep(16, 4, pxFootprint)))
  const swashFilm = smoothstep(0.28, -0.02, shoreHeight)
    .mul(submerge.oneMinus())
    .mul(rock.oneMinus())
    .mul(smoothstep(0.45, 0.12, slope))
    .mul(smoothstep(34, 10, camDist))

  const hillSlope = smoothstep(0.16, 0.42, slope).mul(submerge.oneMinus()).mul(snow.oneMinus())
  const hillDist = smoothstep(28, 75, camDist)
  // The hills feed the screen-space bump, so each octave is band-limited like `bumpOctaveWeight` and the ridged
  // octave's `|n|` crease is rounded over a few pixels. On a crest seen edge-on a pixel spans metres down the slope, and
  // relief the bump's pixel-quad derivative cannot follow shaded as a dotted dark line along the crest (#20).
  const bumpFootprint = pxFootprint.mul(BUMP_OVERSAMPLE)
  const hillBreak = Fn(() => {
    const h = float(0).toVar()
    If(hillSlope.mul(midDetailMix).greaterThan(0.002), () => {
      const warp = vec3(midCoarse, midFine, midMeso).mul(0.65)
      for (const o of HILL_BREAK_OCTAVES) {
        const n = tiled(1 / o.wavelength, warp.mul(HILL_BREAK_WAVELENGTH / o.wavelength).add(o.offset))
        const crease = clamp(bumpFootprint.div(o.wavelength), 1e-3, 1)
        const s = o.ridged
          ? pow(clamp(float(1).sub(sqrt(n.mul(n).add(crease.mul(crease)))), 0, 1), 1.6)
              .mul(2)
              .sub(1)
          : n
        const w = smoothstep(o.wavelength * OCTAVE_FULL, o.wavelength * OCTAVE_ZERO, bumpFootprint).oneMinus()
        h.addAssign(s.mul(w.mul(o.amplitude)))
      }
    })
    return h
  })()
  const shelf = smoothstep(0, SEA_BANDS.shelf, depth)
  const abyss = smoothstep(SEA_BANDS.slope, SEA_BANDS.abyss, depth)
  const wShallow = submerge.mul(shelf.oneMinus())
  const wSlope = submerge.mul(shelf).mul(abyss.oneMinus())
  const wDeep = submerge.mul(shelf).mul(abyss)
  const seabed = u.shelfColor.mul(wShallow).add(u.slopeColor.mul(wSlope)).add(u.abyssColor.mul(wDeep))

  // Triplanar sedimentary rock strata, vertical fracture joints, and talus scree clasts,
  // Nyquist-attenuated by `pxFootprint` so distant mountain ranges stay crisp without aliasing.
  // Weight of a term of `wavelength` metres (of ground or of height) on this pixel, faded at its Nyquist footprint.
  const band = (wavelength: number) =>
    smoothstep(wavelength * OCTAVE_FULL, wavelength * OCTAVE_ZERO, pxFootprint).oneMinus()
  const strataDetail = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    If(max(rock, talus).mul(submerge.oneMinus()).mul(u.detail).greaterThan(0.002), () => {
      const warpedElev = aboveSea.add(farDetail.mul(16)).add(mid.mul(midFade).mul(3.5)).add(patches.mul(2.4))

      // Each bed and noise term fades at its own Nyquist footprint (common 19): a pixel on a steep face spans up to
      // `pxFootprint` metres of height, and the old per-group weights kept the 10.6 m and 2.7 m beds, the bedding
      // noise and the joints drawn past it (common #05).
      const bed = (k: number, phase = 0) => sin(warpedElev.mul(k).add(phase)).mul(band((2 * Math.PI) / k))

      const macroBeds = bed(0.26).mul(0.65).add(bed(0.59, 1.3).mul(0.35))
      const medBeds = sin(warpedElev.mul(1.12).add(macroBeds.mul(0.65)))
        .mul(band((2 * Math.PI) / 1.12))
        .mul(0.6)
        .add(bed(2.35).mul(0.4))
      const fineBeds = sin(warpedElev.mul(4.6).add(medBeds.mul(0.5))).mul(band((2 * Math.PI) / 4.6))

      const strata = macroBeds.mul(0.46).add(medBeds.mul(0.34)).add(fineBeds.mul(0.2))

      // Lattice wavelengths: 3.6 m of height for the bedding noise, 1.9 m for the joint network. Each axis that runs
      // along the detail coordinate makes whole cycles per period; height and constant axes wrap at `FREE`.
      const triScale = band(3.6)
      const nBed = scaledCycles(0.22 * 0.55)
      const nBedY = scaledCycles(0.22 * 0.9)
      const elev = warpedElev.mul(0.28)
      const bedX = tiledNoise(vec3(along(pRaw.z, nBed), elev, 1.3), vec3(nBed, FREE, FREE))
      const bedY = tiledNoise(vec3(along(pRaw.x, nBedY), 2.7, along(pRaw.z, nBedY)), vec3(nBedY, FREE, nBedY))
      const bedZ = tiledNoise(vec3(along(pRaw.x, nBed), elev, 7.9), vec3(nBed, FREE, FREE))
      const triBed = bedX.mul(triW.x).add(bedY.mul(triW.y)).add(bedZ.mul(triW.z)).mul(triScale)

      const nCrack = scaledCycles(0.22 * 2.4)
      const nCrackUp = scaledCycles(0.22 * 0.45)
      const nCrackY = scaledCycles(0.22 * 1.6)
      const crackX = tiledNoise(vec3(along(pRaw.z, nCrack), along(pRaw.y, nCrackUp), 4.1), vec3(nCrack, nCrackUp, FREE))
      const crackY = tiledNoise(vec3(along(pRaw.x, nCrackY), 5.3, along(pRaw.z, nCrackY)), vec3(nCrackY, FREE, nCrackY))
      const crackZ = tiledNoise(
        vec3(along(pRaw.x, nCrack), along(pRaw.y, nCrackUp), 11.7),
        vec3(nCrack, nCrackUp, FREE)
      )
      const crackField = crackX.mul(triW.x).add(crackY.mul(triW.y)).add(crackZ.mul(triW.z))
      const crack = smoothstep(0.18, 0.0, abs(crackField)).mul(band(1.9))

      const scree = float(0).toVar()
      If(nearMix.mul(talus).greaterThan(0.002), () => {
        const nScree = scaledCycles(1.9)
        const sp = pRaw.mul(nScree.div(DETAIL_PERIOD))
        const sx = tiledNoise(vec3(sp.z, sp.y, 13.7), vec3(nScree, nScree, FREE))
        const sy = tiledNoise(vec3(sp.x, 17.1, sp.z), vec3(nScree, FREE, nScree))
        const sz = tiledNoise(vec3(sp.x, sp.y, 23.3), vec3(nScree, nScree, FREE))
        const coarse = sx.mul(triW.x).add(sy.mul(triW.y)).add(sz.mul(triW.z))
        const fineClast = tiledScaled(5.2)
        scree.assign(abs(coarse).mul(1.4).sub(0.55).add(fineClast.mul(0.45)))
      })

      out.assign(vec4(strata, triBed, crack, scree))
    })
    return out
  })()

  const strata = strataDetail.x,
    triBed = strataDetail.y,
    crack = strataDetail.z,
    scree = strataDetail.w

  // Formation-scale bedding (common #05): bands of 62-440 m of height, folded by the far octaves so they do not trace
  // contours, each band-limited on the pixel footprint. The strata above are gone by 12 m/px, and at aerial LOD the
  // vertex slope seldom reaches the rock threshold, so this tone rides on talus as well as rock.
  const formationElev = aboveSea.add(farPacked.x.mul(60))
  let formation: Node<'float'> = float(0)
  for (const b of FORMATION_BEDS) {
    formation = formation.add(
      sin(formationElev.mul((2 * Math.PI) / b.wavelength)).mul(band(b.wavelength).mul(b.amplitude))
    )
  }
  const bedTone = mix(vec3(1), vec3(1.24, 1.18, 1.08), formation.mul(clamp(u.detail, 0, 1)))

  const biomeRock = mix(u.rockColor, base.mul(1.45), 0.38)
  const warmRock = vec3(1.16, 1.03, 0.88).mul(biomeRock)
  const coolRock = vec3(0.86, 0.84, 0.81).mul(biomeRock)
  const seamRock = vec3(1.22, 1.18, 1.11).mul(biomeRock)
  const strataMix = smoothstep(-0.4, 0.45, strata.add(farDetail.mul(0.25)))
  const seamMask = smoothstep(0.35, 0.82, strata)
  let stratifiedRock = mix(coolRock, warmRock, strataMix)
  stratifiedRock = mix(stratifiedRock, seamRock, seamMask.mul(0.45))
  stratifiedRock = stratifiedRock
    .mul(float(1).add(triBed.mul(0.24)))
    .mul(float(1).sub(crack.mul(0.38)))
    .mul(bedTone)
  const shadedRock = mix(biomeRock, stratifiedRock, clamp(u.detail, 0, 1))

  const talusTone = mix(
    biomeRock.mul(0.74),
    biomeRock.mul(1.12),
    smoothstep(-0.35, 0.45, scree.add(patches.mul(0.3)))
  ).mul(bedTone)
  const talusMask = talus.mul(rock.oneMinus()).mul(clamp(u.detail, 0, 1))

  const soilMask = rock.oneMinus().mul(snow.oneMinus()).mul(sand.oneMinus()).mul(submerge.oneMinus())
  const lushBiome = smoothstep(0.0, 0.05, base.g.sub(base.b)).mul(smoothstep(2.0, 12.0, temperature))
  const pastGrass = smoothstep(38, 105, camDist)
  const mossNoise = midCoarse.mul(0.55).add(patches.mul(0.45)).add(0.5).clamp(0, 1)
  const mossySoil = mix(base.mul(vec3(0.78, 0.74, 0.63)), base.mul(vec3(0.86, 1.05, 0.74)), mossNoise)
  const forestFloorBase = mix(base, mossySoil, soilMask.mul(lushBiome).mul(pastGrass.mul(0.68).add(0.2)))

  // Linear-space-safe multi-hue earth: warm ochre/straw/loam/sage patches, pure 3D non-tiling midground & hillside
  // breakup, hardware-mipmapped micro-albedo variation, and clustered rounded fieldstones & pebbles.
  const baseLum = clamp(base.dot(vec3(0.2126, 0.7152, 0.0722)), 0.04, 0.45)
  const warmSteppe = smoothstep(3.0, 12.0, temperature)
    .mul(smoothstep(0.04, 0.16, base.g))
    .mul(lushBiome.oneMinus())
  const loamEarth = vec3(0.42, 0.31, 0.18).mul(baseLum.mul(1.85).add(0.032))
  const dryStraw = vec3(0.86, 0.7, 0.32).mul(baseLum.mul(2.2).add(0.052))
  const sageTurf = vec3(0.35, 0.45, 0.2).mul(baseLum.mul(1.95).add(0.036))

  const strawMask = smoothstep(
    -0.05,
    0.48,
    midMeso
      .mul(0.3)
      .add(midCoarse.mul(0.38))
      .add(midFine.mul(0.36))
      .add(midClump.mul(0.38))
      .add(soilAlbedoDelta.mul(1.15))
      .add(ridge.mul(0.2))
  ).mul(soilMask)
  const loamMask = smoothstep(
    0.06,
    0.56,
    midCoarse
      .negate()
      .mul(0.32)
      .add(midFine.mul(0.36))
      .add(midClump.mul(0.42))
      .add(midGrain.mul(0.38))
      .add(soilAlbedoDelta.negate().mul(1.2))
      .add(cavity.mul(0.28))
  ).mul(soilMask)
  const sageMask = smoothstep(
    0.0,
    0.52,
    midMeso.negate().mul(0.32).add(midFine.negate().mul(0.36)).add(midClump.mul(0.35)).add(soilAlbedoDelta.mul(0.9))
  )
    .mul(soilMask)
    .mul(warmSteppe)

  const crustMask = smoothstep(-0.1, 0.45, patches.add(midFine.mul(0.5))).mul(soilMask)
  let richSoil: Node<'vec3'> = mix(forestFloorBase, forestFloorBase.mul(vec3(1.12, 1.05, 0.94)), crustMask.mul(0.22))
  richSoil = richSoil.mul(
    float(1)
      .add(soilAlbedoDelta.mul(0.76))
      .add(midClump.mul(0.16).add(midGrain.mul(0.13)).add(midTuft.mul(0.09)).mul(midDetailMix))
  )
  richSoil = mix(richSoil, dryStraw, strawMask.mul(lushBiome.mul(0.38).add(warmSteppe.mul(0.2))).mul(midDetailMix))
  richSoil = mix(richSoil, loamEarth, loamMask.mul(0.26).mul(midDetailMix))
  richSoil = mix(richSoil, sageTurf, sageMask.mul(0.24).mul(midDetailMix))
  richSoil = mix(
    richSoil,
    vec3(1.08, 1.03, 0.96).mul(biomeRock),
    smoothstep(0.02, 0.48, hillBreak.add(midGrain.mul(0.3)))
      .mul(hillSlope)
      .mul(hillDist)
      .mul(midDetailMix)
      .mul(0.42)
  )
  richSoil = mix(
    richSoil,
    richSoil.mul(vec3(0.76, 0.74, 0.7)),
    smoothstep(-0.04, -0.52, hillBreak).mul(hillSlope).mul(hillDist).mul(midDetailMix).mul(0.38)
  )
  richSoil = mix(
    richSoil,
    richSoil.mul(vec3(1.22, 1.16, 1.08)).add(vec3(0.016, 0.014, 0.012)),
    pebbleMask.mul(0.46).mul(texAnyMix)
  )
  // Taper richSoil seamlessly to forestFloorBase using strictly clamped activeDetailMix.
  richSoil = mix(forestFloorBase, richSoil, activeDetailMix)
  // Valley-floor sediment (common #05): rivers flatten their valleys (`World.sampleAt`) and outwash plains are near
  // level, so flat ground reads as pale silt where cover is sparse (soil redder than green: no canopy). Slope drives
  // it; the far tone only lobes its edge.
  const sparseCover = smoothstep(-0.01, 0.04, base.r.sub(base.g))
  const silt = soilMask.mul(smoothstep(0.1, 0.025, slope.add(farPacked.z.mul(0.25)))).mul(sparseCover)
  richSoil = mix(richSoil, richSoil.mul(vec3(1.2, 1.13, 1.0)), silt.mul(0.7))
  // Forest floor (common #125): near chunks carry the biome's litter/duff/moss tone (rgb, linear) and the canopy cover
  // (a, 0 on far chunks) from `buildChunk`, so ground inside stands reads as leaf litter, needle duff or moss rather
  // than open soil. It fades out before chunks outgrow `FLOOR_CHUNK_SIZE`.
  const floorAttr = attribute<'vec4'>('forestFloor', 'vec4')
  const floorMask = smoothstep(0.2, 0.7, floorAttr.w)
    .mul(smoothstep(240, 140, camDist))
    .mul(soilMask)
  // Litter breaks up with the soil's own detail; moss greens the damp hollows of the same noise.
  let litter: Node<'vec3'> = floorAttr.rgb.mul(
    float(0.85).add(mossNoise.mul(0.2)).add(soilAlbedoDelta.mul(0.7)).add(midClump.mul(0.12).mul(midDetailMix))
  )
  litter = mix(litter, litter.mul(vec3(0.82, 1.08, 0.78)), smoothstep(0.55, 0.85, mossNoise).mul(0.6))
  richSoil = mix(richSoil, litter, floorMask.mul(0.8))

  const coastalSandColor = mix(
    u.sandColor,
    mix(forestFloorBase, u.sandColor, 0.28),
    smoothstep(45, 130, camDist).mul(0.8)
  )
  let ground = mix(richSoil, u.mudColor, wet)
  ground = mix(
    ground,
    coastalSandColor.mul(
      float(1)
        .add(sandCrest.sub(0.5).mul(0.52).mul(flatSand))
        .add(midGrain.mul(0.14).mul(flatSand))
        .add(soilAlbedoDelta.mul(0.18))
    ),
    sand
  )
  ground = mix(ground, talusTone, talusMask.mul(0.72))
  ground = mix(ground, shadedRock, rock)
  ground = mix(ground, u.snowColor, snow)
  const deepShelfFade = max(smoothstep(1.8, 7.5, depth), smoothstep(4, 18, pxFootprint))
  // Wet sediment (~0.6 of its dry albedo, the usual wet/dry ratio of sand and soil). It was 0.26, which with
  // `wetDark` and `underwaterBedDark` left the first ~2 m of bed at ~2% of the beach: a black strip under
  // every waterline that the water's shoreline fade exposed as a dashed outline.
  const wetBedColor = mix(forestFloorBase, coastalSandColor, sand).mul(0.62)
  const littoralBed = mix(wetBedColor.mul(submerge), seabed, deepShelfFade)
  ground = ground.mul(submerge.oneMinus()).add(littoralBed)
  const variation = float(1).add(patches.mul(0.11)).add(grain.mul(rock).mul(0.18))
  let color = ground.mul(mix(float(1), variation, nearMix))
  const midTone = mix(vec3(0.92, 0.94, 0.99), vec3(1.07, 1.02, 0.92), midMeso.mul(0.5).add(0.5).clamp(0, 1))
  color = color
    .mul(mid.mul(midDetailMix).mul(0.11).add(1))
    .mul(mix(vec3(1), midTone, midDetailMix.mul(submerge.oneMinus()).mul(0.22)))
  // Kilometre-scale ground cover (biomes #79): the far octaves (2.4 km / 760 m / 240 m, each faded out at its own
  // Nyquist footprint) patch the land between drier, lighter ground and denser, darker-greener cover, the albedo
  // spread aerial imagery shows from 1 to 100 km. It reads the raw octaves, not the `farBand`-faded ones: that
  // distance cross-fade (1.3-5.9 km in the demo) left 1-5 km with neither mid octaves (already past Nyquist) nor
  // far ones, one flat colour. The same factor rides on the orbital map below, so the patches carry on past it.
  const coverTone = farPacked.z.mul(clamp(u.detail, 0, 1))
  const coverLum = farPacked.x.mul(clamp(u.detail, 0, 1))
  // The octave sum has σ ≈ 0.14, so these gains put one σ at about ±25 % albedo, the field/scrub/woodland range.
  const farCoverTint = mix(vec3(1.14, 1.07, 0.9), vec3(0.72, 0.84, 0.7), smoothstep(-0.16, 0.16, coverTone))
  const farMod = mix(vec3(1), farCoverTint.mul(coverLum.mul(1.1).add(1)), submerge.oneMinus().mul(0.85))
  color = color.mul(farMod)
  color = color
    .mul(mix(float(1), float(0.56), wet.mul(0.75)))
    .mul(mix(float(1), float(0.28), wetDark))
    .mul(mix(float(1), float(0.76), distantBeachDamp))
    .mul(underwaterBedDark)
  color = color.add(vec3(sparkle.mul(snow).mul(nearMix).mul(0.45)))

  // Distant canopy (T4; common 113): where tree instances end, forest is drawn as terrain shading from the cover
  // clipmap (`CanopyCover`), a simplified Bruneton & Neyret shader-map. Cover is read in the local frame the cover
  // field is laid out in (`LocalFrame.localOf`: on a planet, the radial's base-sphere point seen from straight above),
  // finest level first, each faded out before the edge of its window around the camera; unknown texels (tile not built
  // yet) read as no cover.
  const toFrame = positionWorld.sub(u.canopyFrame)
  const sphereFrame = step(1, u.canopyRadius)
  const canopyVertical = normalize(toFrame.mul(sphereFrame).add(u.canopyUp.mul(max(u.canopyRadius, 1))))
  const canopyLocal = mix(
    vec2(dot(toFrame, u.canopyEast), dot(toFrame, u.canopyNorth).negate()),
    vec2(dot(canopyVertical, u.canopyEast), dot(canopyVertical, u.canopyNorth).negate()).mul(u.canopyRadius),
    sphereFrame
  )
  // Hand-off to the planet maps (T5; common 128): their albedo alpha is the cover baked per texel (`meanCoverAt`).
  // They take over where the clipmap ends (it reaches ~100 km) and, as the camera climbs from `canopyMapStart` to
  // `canopyMapEnd`, everywhere; the clipmap's cover and the baked cover are the same field, so only stand detail
  // finer than a map texel fades. With no clipmap (no worker pool) the maps carry it all.
  const camAlt = distance(cameraPosition, u.planetCenter).sub(u.planetRadius)
  const liveReach = select(u.canopyFar.greaterThan(0), smoothstep(u.canopyFar, u.canopyFar.mul(0.6), camDist), 0)
  const mapHandoff = u.usePlanetMaps.mul(
    max(smoothstep(u.canopyMapStart, max(u.canopyMapEnd, u.canopyMapStart.add(1)), camAlt), liveReach.oneMinus())
  )
  const canopyRamp = smoothstep(u.canopyStart, u.canopyEnd, camDist).mul(max(liveReach, mapHandoff)).mul(u.canopyOn)
  // Stand edges wander by up to ~a cell, so the bilinear lattice reads as irregular edges, not 32 m stairs.
  const edgeWarp = Fn(() => {
    const out = vec2(0).toVar()
    If(canopyRamp.greaterThan(0), () => {
      out.assign(vec2(tiled(1 / 90), tiled(1 / 90, vec3(17.3, 5.1, 9.7))).mul(band(90).mul(28)))
    })
    return out
  })()
  let canopyCover: Node<'float'> = float(0)
  for (const [k, lv] of [u.canopyLevel2, u.canopyLevel1, u.canopyLevel0].map((l, i) => [2 - i, l] as const)) {
    const g = canopyLocal.add(edgeWarp).mul(lv.x)
    const s = u.canopyCover.sample(g.add(0.5).div(u.canopySize)).depth(int(k)).level(float(0))
    const reach = max(abs(g.x.sub(lv.y)), abs(g.y.sub(lv.z)))
    const w = s.g.mul(smoothstep(lv.w, lv.w.mul(0.6), reach))
    canopyCover = mix(canopyCover, s.r.div(max(s.g, 1 / 255)), w)
  }
  canopyCover = mix(canopyCover, albedoTex.a, mapHandoff).mul(submerge.oneMinus())
  const toCamera = normalize(cameraPosition.sub(positionWorld))
  const viewUp = clamp(dot(toCamera, canopyVertical), 0.05, 1)
  const sunUp = clamp(dot(u.sunDirection, canopyVertical), 0, 1)
  // Gap fraction along the view (Poisson crowns): grazing views see closed canopy over open woodland.
  const viewCover = float(1).sub(pow(canopyCover.oneMinus(), float(1).div(viewUp)))
  const canopyMix = viewCover.mul(canopyRamp)
  // Crowns (domes on a ~10 m cell lattice, gaps between) and their clumps (~45 m), band-limited, only where the
  // canopy shows. Clumps tint but do not bump (a 45 m bump reads as swell on water).
  const crownNoise = Fn(() => {
    const out = vec2(0).toVar()
    If(canopyMix.greaterThan(0.002), () => {
      const dome = smoothstep(0.65, 0, mx_worley_noise_float_2d(canopyLocal.div(10)))
      out.assign(vec2(dome.mul(2).sub(1).mul(band(10)), tiled(1 / 45).mul(band(45))))
    })
    return out
  })()
  const crowns = crownNoise.x.mul(0.6).add(crownNoise.y.mul(0.4))
  const canopyRgb = pow(attribute<'vec4'>('canopy', 'vec4').rgb, vec3(2.2))
  // Self-shadow: the share of the visible crowns the sun lights grows as the view turns towards the sun (hot spot
  // when it is behind the viewer); low sun shades crowns behind crowns.
  const phase = dot(toCamera, u.sunDirection)
  const crownLight = mix(float(0.55), float(1), phase.mul(0.5).add(0.5)).add(pow(max(phase, 0), 32).mul(0.3))
  const crownShade = mix(float(1), float(0.7), sunUp.oneMinus().mul(canopyCover))
  const canopyAlbedo = canopyRgb.mul(crownLight.mul(crownShade).mul(crowns.mul(0.3).add(1)))
  // Ground under trees: shade, plus crown shadows on the gaps once the canopy takes over.
  const gapLit = pow(canopyCover.oneMinus(), float(1).div(max(sunUp, 0.08)))
  // Near the camera the forest-floor litter (#125) is the ground under trees; past its fade, a darker tint stands in.
  const floorTint = mix(float(1), u.canopyFloor, canopyCover.mul(smoothstep(140, 240, camDist))).mul(
    mix(float(1), gapLit.mul(0.5).add(0.5), canopyRamp)
  )
  // Forest over a ground colour; the orbital map below gets the same (its RGB is the ground under the trees).
  const withCanopy = (ground: Node<'vec3'>) => mix(ground.mul(floorTint), canopyAlbedo, canopyMix)
  color = withCanopy(color)
  const canopyRelief = smoothstep(0.1, 0.9, canopyCover)
    .add(crownNoise.x.mul(0.25).mul(canopyCover))
    .mul(u.canopyHeight.mul(u.canopyRelief))
    .mul(canopyRamp)

  const lum = color.dot(vec3(0.2126, 0.7152, 0.0722))
  color = mix(vec3(lum), color, u.saturation).mul(u.brightness)

  // Subtle direct-albedo macro relief accentuation paired with physical `aoNode` below to avoid double darkening.
  const cavityStrength = float(1).sub(planetBlend.mul(0.65))
  const macroCavityStrength = cavityStrength.mul(smoothstep(5, 22, camDist))
  const cavityAO = float(1).sub(cavity.mul(0.16).mul(macroCavityStrength))
  const ridgeLit = smoothstep(-0.08, 0.45, dot(normalWorldGeometry, u.sunDirection))
  const ridgeAccent = float(1).add(ridge.mul(0.18).mul(ridgeLit).mul(macroCavityStrength))
  color = color.mul(cavityAO).mul(ridgeAccent)
  const mapRgb = withCanopy(albedoTex.rgb)
  const mapLum = mapRgb.dot(vec3(0.2126, 0.7152, 0.0722))
  const orbitalAlbedo = mix(vec3(mapLum), mapRgb, 1.18).mul(u.brightness).mul(0.95)
  color = mix(color, orbitalAlbedo.mul(mix(farMod, vec3(1), maskTex.r)), planetBlend)

  const ndotl = dot(bodyDir, u.sunDirection)
  const cloudDriftU = u.cloudOffset.div(2 * Math.PI)
  const cloudUv = vec2(planetUv.x.sub(cloudDriftU), planetUv.y)
  const tangentSun = u.sunDirection.sub(bodyDir.mul(ndotl))
  const shadowDir = normalize(bodyDir.add(tangentSun.mul(u.cloudAltitude.div(max(u.planetRadius, 100)))))
  const shadowEquirect = equirect(shadowDir)
  const shadowUv = vec2(shadowEquirect.x.sub(cloudDriftU), shadowEquirect.y)
  const cloudLod = explicitLod(u.cloudMapWidth).mul(u.useClouds)
  const cloudShadowSample = u.cloudMap.sample(shadowUv).level(cloudLod).r
  const cloudCoverSample = u.cloudMap.sample(cloudUv).level(cloudLod).r
  const shadowLight = max(
    float(0.38),
    float(1).sub(
      cloudShadowSample
        .mul(u.cloudShadowStrength)
        .mul(u.useClouds)
        .mul(smoothstep(0, 0.25, ndotl))
    )
  )
  color = color.mul(shadowLight)

  const nlLod = explicitLod(u.nightLightsWidth).mul(u.useNightLights)
  const nlSample = u.nightLightsMap.sample(planetUv).level(nlLod)
  const nightMask = smoothstep(0.08, -0.12, ndotl)
  const orbitalNightFade = smoothstep(40, 160, pxFootprint)
  const cloudOcc = float(1).sub(cloudCoverSample.mul(u.useClouds).mul(0.72))
  material.emissiveNode = nlSample.rgb
    .mul(u.nightLightsColor)
    .mul(u.nightLightsIntensity)
    .mul(nightMask)
    .mul(orbitalNightFade)
    .mul(cloudOcc)
    .mul(u.useNightLights)

  const lodTint = vec3(level.mul(12.9898), level.mul(78.233), level.mul(37.719))
    .sin()
    .mul(43758.5453)
    .fract()
    .mul(0.7)
    .add(0.3)
  const views: Record<TerrainDebug, Node<'vec3'>> = {
    none: color,
    biomes: biome,
    lod: lodTint.mul(ground.add(0.25)),
    splat: vec3(rock.add(snow), snow.add(sand), snow.add(wet))
  }
  // TSL emits a node shared by several branches where it is first built; first built inside an `If`, it is assigned
  // only in that branch and reads 0 wherever the branch is skipped (biomes #91: past the near-detail range
  // `pxFootprint` read 0, so no band limit applied, and the detail coordinate read 0, so the triplanar bedding noise
  // varied with height alone and hatched steep faces with contour lines). The colour is the first output the fragment
  // stage builds, so
  // building the shared inputs at its head puts them ahead of every branch. They are assigned, not just `.toVar()`ed:
  // three drops a var nothing reads.
  const hoist = (out: Node<'vec3'>) =>
    Fn(() => {
      float(0).toVar().assign(pxFootprint)
      vec3(0).toVar().assign(pRaw)
      return out
    })()
  // Debug views swap the colour node (one recompile) instead of branching per fragment.
  const setDebug = (debug: TerrainDebug) => {
    material.colorNode = hoist(views[debug] ?? views.none)
    material.needsUpdate = true
  }
  setDebug(o.debug)

  const oceanSurfaceMask = smoothstep(0.1, 0.75, submerge)
    .mul(u.usePlanetMaps)
    .mul(smoothstep(1.2, 4.0, pxFootprint))
  const farRoughShift = submerge.oneMinus().mul(farDetail.mul(0.08))
  const soilDryRough = clamp(
    mix(float(0.88), soilRough, texAnyMix).add(
      midClump
        .mul(0.08)
        .add(midGrain.mul(0.12))
        .add(midTuft.mul(0.08))
        .add(hillBreak.mul(hillSlope).mul(0.08))
        .mul(midDetailMix)
    ),
    0.78,
    0.98
  )
  let roughBase = mix(float(0.88), soilDryRough, soilMask)
  roughBase = mix(roughBase, float(0.95), floorMask.mul(0.8))
  const sandRough = mix(
    mix(float(0.78), float(0.66), wetSheenDist),
    sandRoughTex,
    max(texAnyMix, sandTexMix).mul(flatSand)
  )
  roughBase = mix(roughBase, sandRough, sand)
  roughBase = mix(
    roughBase,
    float(0.84)
      .sub(grain.mul(0.06).mul(nearMix))
      .add(crack.mul(0.12).mul(clamp(u.detail, 0, 1))),
    rock
  )
  const baseRoughness = clamp(
    roughBase
      .add(farRoughShift)
      .sub(wet.mul(0.22))
      .sub(wetShore.mul(0.12).mul(wetSheenDist))
      .sub(swashFilm.mul(0.12))
      .sub(snow.mul(0.2))
      .sub(sparkle.mul(snow).mul(0.35))
      .add(cavity.mul(0.05)),
    0.12,
    1
  )
  const waterSpecMask = clamp(max(oceanSurfaceMask, maskTex.r.mul(planetBlend)), 0, 1)
  const withSubmergedWater = mix(baseRoughness, float(0.14), waterSpecMask)

  // Macro relief bump via Mikkelsen screen-space gradient + hardware-mipmapped micro/mid tangent normal detail.
  const rockRelief = strata
    .mul(0.32)
    .add(triBed.mul(0.24))
    .sub(crack.mul(0.3))
    .mul(rock)
    .add(scree.mul(talus).mul(0.25))
    .mul(submerge.oneMinus())
    .mul(clamp(u.detail, 0, 1.25))
  const macroPatchBump = patches.mul(0.14).mul(nearMix)
  const midBump = hillBreak
    .mul(1.35)
    .mul(hillSlope)
    .mul(hillDist)
    .add(midClump.mul(0.038))
    .add(midGrain.mul(0.028))
    .add(midTuft.mul(0.014))
    .mul(midDetailMix)
    .mul(submerge.oneMinus())
  const farNormalRelief = farBump.mul(submerge.oneMinus()).mul(float(1).sub(planetBlend.mul(0.75)))

  const waveFade = oceanSurfaceMask.mul(float(1).sub(planetBlend.mul(0.7)))
  const seaWave = Fn(() => {
    const sw = float(0).toVar()
    If(waveFade.greaterThan(0.002), () => {
      const fSea = positionLocal.add(farOffset)
      const w1 = smoothstep(18 * 0.5, 18 * 0.2, pxFootprint)
      const w2 = smoothstep(64 * 0.5, 64 * 0.2, pxFootprint)
      const w3 = smoothstep(220 * 0.5, 220 * 0.2, pxFootprint)
      const s1 = mx_noise_float(
        vec3(fSea.x.div(18).add(time.mul(0.18)), fSea.y.div(18), fSea.z.div(18).sub(time.mul(0.11)))
      ).mul(w1.mul(0.6))
      const s2 = mx_noise_float(
        vec3(fSea.x.div(64).sub(time.mul(0.07)), fSea.y.div(64), fSea.z.div(64).add(time.mul(0.05)))
      ).mul(w2.mul(2.1))
      const s3 = mx_noise_float(vec3(fSea.x.div(220).add(time.mul(0.025)), fSea.y.div(220), fSea.z.div(220))).mul(
        w3.mul(6.5)
      )
      sw.assign(s1.add(s2).add(s3).mul(waveFade))
    })
    return sw
  })()
  const planetUpView = normalize(cameraViewMatrix.mul(vec4(bodyDir, 0)).xyz)
  const baseNormalView = normalize(
    mix(voxelNormalView(normalView, u.voxel), planetUpView, waterSpecMask.mul(float(1).sub(planetBlend.mul(0.5))))
  )
  const calmSwashNormal = normalize(mix(baseNormalView, planetUpView, swashFilm.mul(0.32)))
  const midBumpScale = min(u.bump, float(1.15)).div(max(u.bump, 1e-4))
  const macroNormalView = perturbNormal(
    macroPatchBump
      .add(midBump.mul(midBumpScale))
      .add(farNormalRelief)
      .add(rockRelief)
      .add(seaWave)
      .add(canopyRelief.mul(float(1).sub(planetBlend))),
    u.bump,
    calmSwashNormal
  )
  const detailNormalDeltaWorld = mix(
    soilNormalDeltaWorld.mul(soilMask.add(wet.mul(0.35))),
    sandNormalDeltaWorld.mul(1.15),
    flatSand
  )
  const detailNormalStrength = clamp(u.bump, 0, 1.4)
    .mul(mix(texAnyMix, max(texAnyMix, sandTexMix), flatSand))
    .mul(submerge.oneMinus())
    .mul(float(1).sub(swashFilm.mul(0.35)))
    .mul(1.1)
  const rawDetailView = cameraViewMatrix.mul(vec4(detailNormalDeltaWorld, 0)).xyz
  const tangentDetailView = rawDetailView.sub(macroNormalView.mul(dot(rawDetailView, macroNormalView)))
  const perturbedNormal = normalize(macroNormalView.add(tangentDetailView.mul(detailNormalStrength)))
  material.normalNode = perturbedNormal

  // Kaplanyan-Hill specular AA from perturbed normal screen-space variance prevents crunchy grazing sparkles,
  // while sparing active wave-washed swash film so wet shorelines retain crisp specular glint.
  const dnDx = dFdx(perturbedNormal)
  const dnDy = dFdy(perturbedNormal)
  const normalVar = clamp(dot(dnDx, dnDx).add(dot(dnDy, dnDy)), 0, 1)
  const glossyWet = swashFilm.mul(0.65)
  const rawRoughness = mix(
    mix(withSubmergedWater, float(0.95), canopyMix),
    mix(maskTex.g, float(0.14), maskTex.r.mul(0.25)),
    planetBlend
  )
  material.roughnessNode = clamp(
    sqrt(
      rawRoughness
        .mul(rawRoughness)
        .add(min(normalVar.mul(0.25).mul(waterSpecMask.max(glossyWet).oneMinus()), float(0.14)))
    ),
    0.12,
    1
  )
  material.metalnessNode = float(0)

  const soilSpec = clamp(mix(float(0.2), soilMineralSpec.mul(0.28).add(0.08), texAnyMix), 0.12, 0.3)
  let specLocal: Node<'float'> = mix(float(0.24), soilSpec, soilMask)
  specLocal = mix(specLocal, mix(float(0.24), float(0.38), wetSheenDist), sand)
  specLocal = mix(specLocal, float(0.26).add(grain.mul(0.08).mul(nearMix)), rock)
  specLocal = mix(specLocal, float(0.56), snow)
  specLocal = mix(specLocal, float(0.44), wetShore.mul(wetSheenDist))
  specLocal = mix(specLocal, float(0.42), wet)
  specLocal = mix(specLocal, float(0.42), swashFilm)
  specLocal = specLocal.mul(mix(float(0.45), float(1), smoothstep(0.38, 1, shadowLight)))
  specLocal = mix(specLocal, float(0.9), oceanSurfaceMask)
  material.specularIntensityNode = mix(mix(specLocal, float(0.04), canopyMix), float(0.5), planetBlend)

  const wetOrOcean = clamp(max(oceanSurfaceMask, max(swashFilm, snow)), 0, 1)
  material.specularColorNode = mix(vec3(0.62, 0.59, 0.55), vec3(1, 1, 1), max(wetOrOcean, planetBlend))

  material.clearcoatNode = clamp(swashFilm.mul(0.08), 0, 0.12).mul(submerge.oneMinus()).mul(planetBlend.oneMinus())
  material.clearcoatRoughnessNode = mix(float(0.24), float(0.14), swashFilm)
  material.aoNode = clamp(
    float(1)
      .sub(cavity.mul(0.2).mul(macroCavityStrength))
      .mul(mix(float(1), soilMicroAO, soilMask.mul(texAnyMix).mul(0.85)))
      .mul(float(1).sub(crack.mul(rock).mul(0.22)))
      .mul(float(1).sub(canopyMix.mul(canopyCover).mul(0.2))),
    0.42,
    1
  )

  return { material, uniforms: u, setDebug }
}

/** Sets an sRGB `#rrggbb` colour on a three `Color` (helper for GUIs). */
export function setColor(target: Color, hex: string): Color {
  return target.set(hex)
}
