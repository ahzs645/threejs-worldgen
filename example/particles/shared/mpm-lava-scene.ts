import * as THREE from 'three/webgpu'
import { bloom } from 'three/addons/tsl/display/BloomNode.js'
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'
import {
  clamp,
  dFdx,
  dFdy,
  distance,
  dot,
  float,
  max,
  mix,
  mx_noise_float,
  mx_worley_noise_vec2,
  normalView,
  normalWorld,
  positionView,
  positionWorld,
  saturation,
  select,
  smoothstep,
  uniform,
  vec2,
  vec3
} from 'three/tsl'
import { type World, createSample } from 'threejs-biomes'
import { DEFAULT_LIGHTING } from 'threejs-sky'
import { createGlobeWorld } from '../../shared/globe'
import {
  LAVA_GLOW_1400,
  LAVA_PRESETS,
  MPMLava,
  MPMReference,
  MPMSolver,
  SOURCE_STRIDE,
  lavaCrust,
  lavaHeatSources,
  lavaThermalStep,
  mpmStableStep,
  resolveMPMOptions,
  type LavaInput,
  type LavaParams,
  type MPMEmit,
  type MPMInput,
  type ParticleInput,
  type ParticleSystem
} from 'threejs-particles'

// The scene of the MPM lava sandboxes (mpm-lava.ts and mpm-lava-r3f.tsx): a vent on the flank of a volcano in a
// threejs-biomes world, the solver and lava settings, the vent's outflow and sculpted basalt breakout fissure, the
// volcanic fume, heat haze and sparks, smoothed glow light read-back statistics, scoped HDR post-processing, and the
// GPU vs CPU check behind `?check`.

/** A vent: where it is (world) and the downhill direction it pours in. */
export interface Vent {
  at: number[]
  dir: number[]
}

/**
 * The world (biomes volcanoes are rare cones, so every region gets one here), the solver domain on the gentlest volcanic
 * flank near this one's crater (its ground's range plus 2 m of lava headroom: particles above the top freeze), the
 * vent, and the camera: across the flow from beside the vent, looking down the flank to the horizon (`close`: about
 * 3 m from the flow, beside the toe a metre and a half below the vent).
 */
export function lavaScene(close: boolean) {
  const world = createGlobeWorld({ seed: 6, volcanoes: { chance: 1 } } as any)
  const DX = 0.125,
    NXZ = 128
  const span = NXZ * DX
  const site = findFlank(world, span, [-2217, 918])
  const ground = Array.from({ length: 33 * 33 }, (_, k) =>
    world.height(site[0] + ((k % 33) / 32 - 0.5) * span, site[1] + (Math.floor(k / 33) / 32 - 0.5) * span)
  )
  const lo = Math.min(...ground),
    hi = Math.max(...ground)
  const RES: [number, number, number] = [NXZ, Math.min(160, Math.ceil((hi - lo + 2.5) / DX)), NXZ]
  const origin: [number, number, number] = [
    Math.round((site[0] - span / 2) / DX) * DX,
    Math.floor(lo - 0.5),
    Math.round((site[1] - span / 2) / DX) * DX
  ]
  const v = vent(world, origin, span)
  const look = [v.at[0] + v.dir[0] * 2, 0, v.at[2] + v.dir[2] * 2]
  look[1] = world.height(look[0], look[2])
  const cam = [v.at[0] - v.dir[0] * 1 - v.dir[2] * 3, 0, v.at[2] - v.dir[2] * 1 + v.dir[0] * 3]
  let position: [number, number, number] = [cam[0], Math.max(look[1], world.height(cam[0], cam[2])) + 1.7, cam[2]]
  if (close) {
    const toe = [v.at[0] + v.dir[0] * 1.5, 0, v.at[2] + v.dir[2] * 1.5]
    toe[1] = world.height(toe[0], toe[2])
    look.splice(0, 3, ...toe)
    const at = [toe[0] - v.dir[2] * 2.4 + v.dir[0] * 1, 0, toe[2] + v.dir[0] * 2.4 + v.dir[2] * 1]
    position = [at[0], world.height(at[0], at[2]) + 1.4, at[2]]
  }
  const target: [number, number, number] = [look[0], look[1] + 0.2, look[2]]
  return { world, DX, RES, origin, span, vent: v, camera: { position, target } }
}

/** The solver settings for a preset. */
export function lavaConfig(
  RES: [number, number, number],
  DX: number,
  origin: [number, number, number],
  preset: keyof typeof LAVA_PRESETS
): MPMInput {
  return {
    capacity: 200000,
    resolution: RES,
    cellSize: DX,
    origin,
    substeps: 2,
    maxSubsteps: 12,
    maxSpeed: 5,
    friction: 0.6,
    materials: { lava: { viscosityMax: 2000, ...LAVA_PRESETS[preset].material } }
  }
}

/**
 * The lava's settings for a preset. Emission is scaled against a noon sun of intensity 3 (see
 * LavaOptions.render.intensity); the sky's is its lighting's sunIntensity.
 */
export function lavaInput(preset: keyof typeof LAVA_PRESETS): LavaInput {
  const lava = LAVA_PRESETS[preset].lava
  return { ...lava, render: { ...lava.render, resolution: 0.6, intensity: DEFAULT_LIGHTING.sunIntensity / 3 } }
}

// Heat haze and sparks over the hottest lava (sources refreshed from the read-back; rates are per unit of source weight,
// i.e. per particle glowing like 1400 K lava).
export const HAZE: ParticleInput = {
  capacity: 1500,
  rate: 0.05,
  life: [1.2, 2.2],
  emitter: { shape: 'sources', size: [0.2, 0.05, 0.2], velocity: [0, 0.8, 0], spread: 0.2 },
  forces: { gravity: 0, drag: 0.5, turbulence: 0.6, turbulenceScale: 1.5, turbulenceSpeed: 0.4 },
  curves: { size: [0.6, 1, 1.4], opacity: [0, 1, 0.6, 0] },
  render: { shading: 'haze', blending: 'alpha', size: 1.4, refraction: 0.006, softness: 0.4 }
}
export const SPARKS: ParticleInput = {
  capacity: 400,
  rate: 0.004,
  life: [0.6, 1.4],
  emitter: { shape: 'sources', size: [0.05, 0, 0.05], velocity: [0, 2.5, 0], spread: 1.2, temperature: [1350, 1450] },
  forces: { gravity: 9.81, cooling: 1.2, drag: 0.3 },
  curves: { size: [1], opacity: [0, 1, 1, 0], color: ['#ffffff'] },
  render: { shading: 'spark', blending: 'additive', size: 0.012, stretch: 0.03, intensity: 3, blackbody: true }
}
// Wispy backlit volcanic SO2/steam plume rising from the vent fissure and hot flow margins.
export const FUME: ParticleInput = {
  capacity: 900,
  rate: 16,
  life: [2.8, 5.6],
  emitter: {
    shape: 'sources',
    size: [0.35, 0.12, 0.35],
    velocity: [0, 0.75, 0],
    spread: 0.28,
    temperature: [460, 620]
  },
  forces: {
    gravity: 0,
    buoyancy: 0.38,
    ambientTemperature: 295,
    cooling: 0.85,
    wind: [0.45, 0, -0.25],
    windShear: 0.4,
    drag: 0.75,
    turbulence: 1.1,
    turbulenceScale: 2.0,
    turbulenceSpeed: 0.35
  },
  curves: { size: [0.45, 1.0, 1.85, 2.8], opacity: [0, 0.65, 0.38, 0], color: ['#ffffff'] },
  render: {
    shading: 'smoke',
    blending: 'alpha',
    sort: true,
    size: 1.05,
    opacity: 0.3,
    softness: 0.6,
    detail: 0.9,
    detailDistance: 250,
    shadowSteps: 2,
    absorption: 0.95,
    anisotropy: 0.72,
    silverLining: 0.9,
    albedo: ['#dce2e8', '#7c756e'],
    glow: '#ff6e26',
    glowStrength: 1.5
  }
}

/**
 * Builds weighted emission sources for volcanic fume: a steady source inside the vent fissure throat plus subtle wisps
 * along the hottest exposed lava surfaces.
 */
export function fumeSources(v: Vent, lavaSrc?: ArrayLike<number>, ventActive = true): Float32Array {
  const maxLava = 64
  const lavaCount = lavaSrc ? Math.floor(lavaSrc.length / SOURCE_STRIDE) : 0
  const take = Math.min(maxLava, lavaCount)
  const out = new Float32Array((1 + take) * SOURCE_STRIDE)
  out.set(
    [
      v.at[0] + v.dir[0] * 0.12,
      v.at[1] + 0.22,
      v.at[2] + v.dir[2] * 0.12,
      ventActive ? 1.2 : 0.15,
      0.9,
      0.28,
      0.16,
      1.0
    ],
    0
  )
  if (take > 0 && lavaSrc) {
    const step = lavaCount / take
    for (let k = 0; k < take; k++) {
      const s = Math.floor(k * step) * SOURCE_STRIDE
      out.set(
        [lavaSrc[s], lavaSrc[s + 1] + 0.08, lavaSrc[s + 2], lavaSrc[s + 3] * 0.03, 0.65, 0.2, 0.08, lavaSrc[s + 7]],
        (1 + k) * SOURCE_STRIDE
      )
    }
  }
  return out
}

/**
 * Post-processing output node for lava scenes: adds HDR bloom and scopes the saturation lift strictly to warm HDR
 * emissives so neutral basalt rock and blue sky keep their natural colour balance into AgX.
 */
export function lavaPost(color: Parameters<typeof bloom>[0]) {
  const glowBloom = bloom(color, 0.35, 0.5, 0.6)
  const hdr = color.add(glowBloom).rgb
  const peak = max(hdr.r, max(hdr.g, hdr.b))
  const warm = smoothstep(0.02, 0.22, hdr.r.sub(hdr.b))
  const glowMask = smoothstep(0.55, 1.25, peak).mul(warm)
  return mix(hdr, saturation(hdr, 1.35), glowMask)
}

function seededPrng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function hash3(ix: number, iy: number, iz: number, seed: number): number {
  let h =
    (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(iz, 1274126177) + Math.imul(seed, 1597334677)) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

function rockNoise3(x: number, y: number, z: number, seed: number): number {
  const ix = Math.floor(x),
    iy = Math.floor(y),
    iz = Math.floor(z)
  const fx = x - ix,
    fy = y - iy,
    fz = z - iz
  const ux = fx * fx * (3 - 2 * fx),
    uy = fy * fy * (3 - 2 * fy),
    uz = fz * fz * (3 - 2 * fz)
  const l = (a: number, b: number, t: number) => a + (b - a) * t
  const c = (dx: number, dy: number, dz: number) => hash3(ix + dx, iy + dy, iz + dz, seed)
  return (
    l(
      l(l(c(0, 0, 0), c(1, 0, 0), ux), l(c(0, 1, 0), c(1, 1, 0), ux), uy),
      l(l(c(0, 0, 1), c(1, 0, 1), ux), l(c(0, 1, 1), c(1, 1, 1), ux), uy),
      uz
    ) *
      2 -
    1
  )
}

function sculptBasaltRock(sx: number, sy: number, sz: number, seed: number): THREE.BufferGeometry {
  // Indexed (the icosahedron is a triangle soup with per-face normals: shared vertices keep the cleavage-cut rock smooth
  // between fractures instead of flat-shaded facets); world-space shading needs no uv.
  const ico = new THREE.IcosahedronGeometry(1, 3)
  ico.deleteAttribute('normal')
  ico.deleteAttribute('uv')
  const geo = mergeVertices(ico)
  ico.dispose()
  const pos = geo.attributes.position
  const rng = seededPrng(seed)
  // Three random cleavage planes flatten sides into angular basalt fractures instead of smooth spheres.
  const planes = Array.from({ length: 3 }, () => {
    const v = new THREE.Vector3(rng() * 2 - 1, rng() * 2 - 1, rng() * 2 - 1).normalize()
    return { v, cut: 0.62 + rng() * 0.24 }
  })
  const p = new THREE.Vector3()
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i)
    const ridge = 1 - Math.abs(rockNoise3(p.x * 1.9, p.y * 1.9, p.z * 1.9, seed))
    const detail = rockNoise3(p.x * 4.2, p.y * 4.2, p.z * 4.2, seed + 17)
    let r = 0.72 + 0.34 * ridge + 0.1 * detail
    for (const pl of planes) {
      const d = p.dot(pl.v)
      if (d > pl.cut) r *= pl.cut / d
    }
    pos.setXYZ(i, p.x * sx * r, p.y * sy * r, p.z * sz * r)
  }
  geo.computeVertexNormals()
  return geo
}

function perturbRockNormal(height: THREE.Node<'float'>, strength: number): THREE.Node<'vec3'> {
  const sx = dFdx(positionView),
    sy = dFdy(positionView),
    n = normalView
  const r1 = sy.cross(n),
    r2 = n.cross(sx),
    det = sx.dot(r1)
  const dh = vec2(dFdx(height), dFdy(height)).mul(strength)
  const grad = det.sign().mul(dh.x.mul(r1).add(dh.y.mul(r2)))
  const perturbed = det.abs().mul(n).sub(grad)
  return select(det.abs().greaterThan(1e-7), perturbed.normalize(), n)
}

/**
 * Sculpts grounded, fractured basalt breakout geometry around `v.at`: an overhanging breached fissure wall uphill of
 * the vent mouth and jagged spatter/levee ramparts flanking the channel (keeping the foreground side lower so cameras
 * look into the throat), with vesicular basalt PBR detail and warm throat glow.
 */
export function createVentFissure(world: World, v: Vent) {
  const group = new THREE.Group()
  group.name = 'LavaVentFissure'
  const fwd = new THREE.Vector3(v.dir[0], 0, v.dir[2]).normalize()
  const side = new THREE.Vector3(-fwd.z, 0, fwd.x)
  const yaw = Math.atan2(fwd.x, fwd.z)

  const uVent = uniform(new THREE.Vector3(v.at[0], v.at[1], v.at[2]))
  const uFwd = uniform(fwd.clone())
  const uGlow = uniform(1)

  const wp = positionWorld
  const grain = mx_noise_float(wp.mul(3.6))
  const fine = mx_noise_float(wp.mul(14.0))
  const cells = mx_worley_noise_vec2(wp.mul(2.4))
  const fracture = smoothstep(0.0, 0.12, cells.y.sub(cells.x))
  const distVent = distance(wp, uVent)
  const mineral = smoothstep(2.4, 0.45, distVent).mul(clamp(grain.mul(0.6).add(0.5), 0, 1))
  const darkBasalt = vec3(0.028, 0.025, 0.024)
  const weatheredBasalt = vec3(0.068, 0.058, 0.054)
  const sulfurCrust = vec3(0.14, 0.075, 0.032)
  let baseCol = mix(darkBasalt, weatheredBasalt, grain.mul(0.5).add(0.5))
  baseCol = mix(baseCol, sulfurCrust, mineral.mul(0.45))
  baseCol = baseCol.mul(mix(float(0.45), float(1.08), fracture)).mul(fine.mul(0.16).add(0.94))

  const mat = new THREE.MeshStandardNodeMaterial()
  mat.name = 'VentBasalt'
  mat.colorNode = baseCol
  mat.roughnessNode = clamp(float(0.88).sub(mineral.mul(0.26)).add(fine.mul(0.08)), 0.45, 0.98)
  mat.metalnessNode = float(0)
  mat.normalNode = perturbRockNormal(grain.mul(0.6).add(fine.mul(0.35)).add(fracture.mul(0.75)), 0.045)

  // Warm radiant glow on the inner/underside faces of the overhanging fissure throat nearest the magma breakout.
  const inward = smoothstep(0.35, -0.55, dot(normalWorld, uFwd)).max(smoothstep(0.25, -0.5, normalWorld.y))
  const throat = smoothstep(1.25, 0.25, distVent).mul(inward).mul(uGlow)
  mat.emissiveNode = vec3(1.0, 0.22, 0.03).mul(throat.mul(0.75))

  const geos: THREE.BufferGeometry[] = []
  const rng = seededPrng(7403)
  const addRock = (
    along: number,
    across: number,
    lift: number,
    scale: [number, number, number],
    tiltForward = 0.2,
    tiltSide = 0
  ) => {
    const geo = sculptBasaltRock(scale[0], scale[1], scale[2], Math.floor(rng() * 1e6) + 1)
    geos.push(geo)
    const mesh = new THREE.Mesh(geo, mat)
    const x = v.at[0] + fwd.x * along + side.x * across
    const z = v.at[2] + fwd.z * along + side.z * across
    mesh.position.set(x, world.height(x, z) + lift, z)
    mesh.rotation.order = 'YXZ'
    mesh.rotation.set(tiltForward, yaw + (rng() - 0.5) * 0.7, tiltSide)
    mesh.castShadow = true
    mesh.receiveShadow = true
    group.add(mesh)
  }

  // Uphill breached fissure wall and overhanging basalt cap stones behind the vent mouth (along <= -0.15).
  addRock(-0.35, 0.0, 0.48, [0.78, 0.42, 0.52], 0.38, 0.05)
  addRock(-0.42, -0.48, 0.34, [0.62, 0.48, 0.54], 0.28, -0.22)
  addRock(-0.4, 0.48, 0.3, [0.58, 0.42, 0.5], 0.26, 0.2)
  addRock(-0.88, -0.18, 0.32, [0.82, 0.55, 0.68], 0.18, -0.08)
  addRock(-0.92, 0.38, 0.26, [0.75, 0.48, 0.62], 0.14, 0.12)
  addRock(-1.35, -0.55, 0.18, [0.72, 0.45, 0.64], 0.1, -0.15)
  addRock(-1.38, 0.15, 0.22, [0.88, 0.52, 0.74], 0.12, 0.04)

  // Far-side (-side) basalt levee wall & ramparts framing the emerging lava stream.
  addRock(0.15, -0.88, 0.22, [0.52, 0.42, 0.62], 0.15, -0.25)
  addRock(0.75, -0.96, 0.14, [0.48, 0.34, 0.58], 0.12, -0.18)
  addRock(1.4, -1.05, 0.08, [0.46, 0.28, 0.55], 0.08, -0.12)
  addRock(-0.2, -1.38, 0.16, [0.62, 0.46, 0.7], 0.1, -0.14)

  // Camera-side (+side) fractured spatter rim kept low so both views look cleanly into the glowing breakout.
  addRock(0.12, 0.86, 0.08, [0.44, 0.24, 0.54], 0.12, 0.22)
  addRock(0.72, 0.94, 0.04, [0.4, 0.19, 0.5], 0.08, 0.16)
  addRock(1.38, 1.05, 0.0, [0.38, 0.16, 0.46], 0.05, 0.12)
  addRock(-0.55, 1.15, 0.1, [0.54, 0.28, 0.6], 0.14, 0.18)

  // Grounded basalt talus & spatter clasts around the fissure apron.
  for (let k = 0; k < 7; k++) {
    const a = (k / 7) * Math.PI * 1.4 + 0.55 * Math.PI
    const rad = 1.6 + rng() * 1.1
    addRock(
      Math.cos(a) * rad,
      Math.sin(a) * rad,
      -0.06,
      [0.24 + rng() * 0.2, 0.14 + rng() * 0.12, 0.26 + rng() * 0.2],
      (rng() - 0.5) * 0.3,
      (rng() - 0.5) * 0.3
    )
  }

  return {
    group,
    update(time: number, erupting: boolean) {
      const pulse = 0.92 + 0.08 * Math.sin(time * 5.2) + 0.04 * Math.sin(time * 11.7)
      uGlow.value = erupting ? pulse : 0.25
    },
    dispose() {
      group.removeFromParent()
      for (const g of geos) g.dispose()
      mat.dispose()
    }
  }
}

/**
 * One layer of the vent: a half-disc of particles (radius `radius` m) across the downhill direction at the ground (a
 * breakout from the flank), pushed out downhill at `speed` m/s. The sandboxes emit a new layer each time the last has
 * moved one particle spacing.
 */
export function emitLayer(lava: MPMLava, world: World, v: Vent, radius: number, speed: number) {
  const h = lava.solver.options.cellSize / 2,
    r = radius
  const side = [-v.dir[2], 0, v.dir[0]]
  const pos: number[] = []
  for (let a = -r; a <= r + 1e-6; a += h)
    for (let b = h / 2; b <= r; b += h) {
      if (a * a + b * b > r * r) continue
      const x = v.at[0] + side[0] * a,
        z = v.at[2] + side[2] * a
      pos.push(x, world.height(x, z) + b, z)
    }
  return lava.emit({ positions: pos, velocity: [v.dir[0] * speed, -0.1, v.dir[2] * speed] })
}

/**
 * Read-back of the lava (every 1.5 s in the sandboxes): heat haze, spark and fume sources over the hottest lava, smooth
 * per-frame targets for the glow `PointLight`s (`updateLights(dt)`), and flow statistics for the HUD (`hud(fps, label)`).
 */
export function lavaStats(
  renderer: THREE.WebGPURenderer,
  mpm: MPMSolver,
  lava: MPMLava,
  haze: ParticleSystem,
  sparks: ParticleSystem,
  glows: THREE.PointLight[],
  v: Vent,
  fume?: ParticleSystem,
  isVentActive?: () => boolean
) {
  const DX = mpm.options.cellSize
  const stats = { crust: NaN, molten: NaN, front: NaN, frontSpeed: NaN, interiorSpeed: NaN, hottest: NaN }
  let lastFront = NaN,
    lastFrontTime = 0
  const lightTargets = glows.map(() => ({ x: 0, y: 0, z: 0, intensity: 0, active: false }))
  const lightBase = glows.map(() => 0)
  const warmGlow = new THREE.Color('#ff8a3c')
  const hotGlow = new THREE.Color('#ffab5a')
  const targetPos = new THREE.Vector3()
  let flickerClock = 0

  const measure = async () => {
    const n = mpm.count
    const b = mpm.buffers
    const [pBuf, vBuf, qBuf, sBuf] = await Promise.all([
      renderer.getArrayBufferAsync(b.position.value),
      renderer.getArrayBufferAsync(b.velocity.value),
      renderer.getArrayBufferAsync(b.props.value),
      renderer.getArrayBufferAsync(b.state.value)
    ])
    const P = new Float32Array(pBuf)
    const V = new Float32Array(vBuf)
    const Q = new Float32Array(qBuf)
    const S = new Float32Array(sBuf)
    const position = new Float32Array(n * 3)
    const velocity = new Float32Array(n * 3)
    const temperature = new Float32Array(n)
    const material = new Int32Array(n)
    const Jp = new Float32Array(n)
    const ages = new Float32Array(n)
    for (let q = 0; q < n; q++) {
      position[q * 3] = P[q * 4]
      position[q * 3 + 1] = P[q * 4 + 1]
      position[q * 3 + 2] = P[q * 4 + 2]
      velocity[q * 3] = V[q * 4]
      velocity[q * 3 + 1] = V[q * 4 + 1]
      velocity[q * 3 + 2] = V[q * 4 + 2]
      temperature[q] = Q[q * 4]
      material[q] = S[q * 4]
      Jp[q] = S[q * 4 + 1]
      ages[q] = S[q * 4 + 3]
    }
    const d = {
      count: n,
      position,
      velocity,
      affine: new Float32Array(0),
      deformation: new Float32Array(0),
      Jp,
      temperature,
      material
    }
    const o = mpm.options.origin,
      p = mpm.options.materials.lava as LavaParams
    const src = lavaHeatSources(d, o, { minTemperature: 900, max: 1024, ages, airTemperature: p.airTemperature })
    haze.setSources(src)
    sparks.setSources(src)
    if (fume) fume.setSources(fumeSources(v, src, isVentActive ? isVentActive() : true))
    let crust = 0,
      surface = 0,
      molten = 0,
      front = -Infinity,
      interior = 0,
      hottest = 0,
      gw = 0
    for (let q = 0; q < d.count; q++) {
      const s = lavaCrust(d.temperature[q], p)
      if (ages[q] > 0) {
        surface++
        if (s > 0.5) crust++
      } // the surface layer: crusted where it is past the solidus band
      if (s < 0.01) {
        molten++
        interior += Math.hypot(d.velocity[q * 3], d.velocity[q * 3 + 1], d.velocity[q * 3 + 2])
      }
      front = Math.max(front, d.position[q * 3] * v.dir[0] + d.position[q * 3 + 2] * v.dir[2])
      hottest = Math.max(hottest, d.temperature[q])
    }
    // A Lambertian emitter of radiance L and area A has intensity L·A: the surface particles' skin glow (the sources'
    // weights sum it) × their splat area, at the shader's emission scale, binned into 1 m cells; the 4 brightest cells
    // drive smoothed targets for `glows`, 0.4 m above their glow-weighted centre.
    const bins = new Map<string, number[]>()
    for (let s = 0; s < src.length; s += 8) {
      const key = `${Math.floor(src[s])},${Math.floor(src[s + 2])}`
      const b = bins.get(key) ?? bins.set(key, [0, 0, 0, 0]).get(key)!
      b[3] += src[s + 3]
      for (let a = 0; a < 3; a++) b[a] += src[s + a] * src[s + 3]
      gw += src[s + 3]
    }
    const top = [...bins.values()].sort((a, b) => b[3] - a[3]).slice(0, glows.length)
    // Match active lights to the nearest top bins first so lights glide steadily instead of swapping across the flow.
    const usedBins = new Set<number>()
    const assigned = new Array<number>(glows.length).fill(-1)
    for (let k = 0; k < glows.length; k++) {
      if (!lightTargets[k].active) continue
      let bestJ = -1,
        bestD2 = 16
      for (let j = 0; j < top.length; j++) {
        if (usedBins.has(j)) continue
        const b = top[j]
        const dx = b[0] / b[3] - lightTargets[k].x,
          dz = b[2] / b[3] - lightTargets[k].z
        const d2 = dx * dx + dz * dz
        if (d2 < bestD2) {
          bestD2 = d2
          bestJ = j
        }
      }
      if (bestJ >= 0) {
        assigned[k] = bestJ
        usedBins.add(bestJ)
      }
    }
    for (let k = 0; k < glows.length; k++) {
      if (assigned[k] >= 0) continue
      const nextJ = top.findIndex((_, j) => !usedBins.has(j))
      if (nextJ >= 0) {
        assigned[k] = nextJ
        usedBins.add(nextJ)
      }
    }
    const scale = LAVA_GLOW_1400 * lava.options.render.intensity * (DX / 2) ** 2 * 1.25
    for (let k = 0; k < glows.length; k++) {
      const b = assigned[k] >= 0 ? top[assigned[k]] : undefined
      const t = lightTargets[k]
      if (b) {
        t.x = b[0] / b[3]
        t.y = b[1] / b[3] + 0.5
        t.z = b[2] / b[3]
        t.intensity = scale * b[3]
        t.active = true
      } else {
        t.intensity = 0
        t.active = false
      }
    }
    void gw
    const now = mpm.time
    const frontSpeed =
      Number.isFinite(lastFront) && now > lastFrontTime ? (front - lastFront) / (now - lastFrontTime) : NaN
    lastFront = front
    lastFrontTime = now
    Object.assign(stats, {
      crust: crust / Math.max(1, surface),
      molten: molten / Math.max(1, d.count),
      front,
      frontSpeed,
      interiorSpeed: interior / Math.max(1, molten),
      hottest
    })
  }
  const updateLights = (dt: number) => {
    const step = Math.min(0.1, Math.max(0, dt))
    flickerClock += step
    const blend = 1 - Math.exp(-step * 2.5)
    for (let k = 0; k < glows.length; k++) {
      const light = glows[k],
        t = lightTargets[k]
      if (t.active) {
        if (lightBase[k] <= 1e-4) light.position.set(t.x, t.y, t.z)
        else light.position.lerp(targetPos.set(t.x, t.y, t.z), blend)
        lightBase[k] += (t.intensity - lightBase[k]) * blend
      } else {
        lightBase[k] += (0 - lightBase[k]) * blend
      }
      const flicker =
        1 +
        0.055 * Math.sin(flickerClock * 6.7 + k * 2.09) +
        0.03 * Math.sin(flickerClock * 13.3 + k * 4.18) +
        0.015 * Math.sin(flickerClock * 23.9 + k * 1.37)
      light.intensity = Math.max(0, lightBase[k] * flicker)
      light.color.copy(warmGlow).lerp(hotGlow, THREE.MathUtils.clamp((flicker - 0.92) / 0.16, 0, 1))
    }
  }
  const hud = (fps: number, label: string) => {
    const pct = (x: number) => (Number.isFinite(x) ? `${(x * 100).toFixed(0)} %` : '…')
    const ms = (x: number) => (Number.isFinite(x) ? `${(x * 100).toFixed(1)} cm/s` : '…')
    return (
      `${fps.toFixed(0)} fps · ${mpm.count.toLocaleString()} particles · ${mpm.substeps} substeps · t ${mpm.time.toFixed(1)} s · ${label}\n` +
      `surface crusted ${pct(stats.crust)}, particles molten ${pct(stats.molten)} · hottest ${Number.isFinite(stats.hottest) ? stats.hottest.toFixed(0) : '…'} K\n` +
      `front ${ms(stats.frontSpeed)} · molten interior ${ms(stats.interiorSpeed)}${mpm.count + 200 >= mpm.capacity ? ' · pool full: vent paused' : ''}`
    )
  }
  return { stats, measure, updateLights, hud }
}

// The volcanic-biome flank within 1.5 km of `near` whose relief over the domain is closest to 6 m (~20°: lava runs), as a site centre.
export function findFlank(world: World, span: number, near: [number, number]): [number, number] {
  const ids = world.options.biomes.map((b) => b.id)
  const s = createSample(8)
  let best: [number, number] = near,
    bestScore = Infinity
  for (let r = 0; r <= 1500; r += 150)
    for (let a = 0; a < 24; a++) {
      const x = near[0] + r * Math.cos((a * Math.PI) / 12),
        z = near[1] + r * Math.sin((a * Math.PI) / 12)
      world.sample(x, z, s)
      if (ids[s.biomes[0]] !== 'volcanic' || s.weights[0] < 0.6 || world.height(x, z) < world.options.seaLevel + 5)
        continue
      let lo = Infinity,
        hi = -Infinity
      for (let i = 0; i <= 4; i++)
        for (let k = 0; k <= 4; k++) {
          const h = world.height(x + (i / 4 - 0.5) * span, z + (k / 4 - 0.5) * span)
          lo = Math.min(lo, h)
          hi = Math.max(hi, h)
        }
      const score = Math.abs(hi - lo - 6)
      if (score < bestScore) {
        bestScore = score
        best = [x, z]
      }
    }
  return best
}

// The vent: 2.5 m inside the domain edge, on the side from which the ground falls most steadily through the domain
// centre (the steepest of 24 directions, scored by the lowest drop along the path), pouring towards the centre.
export function vent(world: World, origin: [number, number, number], span: number): Vent {
  const c = [origin[0] + span / 2, origin[2] + span / 2]
  const back = span / 2 - 2.5
  let best = { score: -Infinity, dir: [1, 0, 0] }
  for (let a = 0; a < 24; a++) {
    const dir = [Math.cos((a * Math.PI) / 12), 0, Math.sin((a * Math.PI) / 12)]
    let score = Infinity // the smallest drop over any 1 m step along the path: no hollows to pond in
    for (let t = -back; t < back - 2; t += 1)
      score = Math.min(
        score,
        world.height(c[0] + dir[0] * t, c[1] + dir[2] * t) -
          world.height(c[0] + dir[0] * (t + 1), c[1] + dir[2] * (t + 1))
      )
    if (score > best.score) best = { score, dir }
  }
  const x = c[0] - best.dir[0] * back,
    z = c[1] - best.dir[2] * back
  return { at: [x, world.height(x, z), z], dir: best.dir }
}

// GPU vs CPU: a small lava block on a slope, inside the crust band and cooling fast, through 1 and 24 frames of
// 2 substeps plus the thermal step each, on both. Results go to `window.lavaCheck` (recorded as
// packages/particles/test/fixtures/mpm-lava-gpu-step.json).
export async function check(renderer: THREE.WebGPURenderer): Promise<string> {
  const slope: [number, number, number] = [0.6, 0.25, 0.1]
  const height = (x: number, z: number) => slope[0] + slope[1] * x + slope[2] * z
  const options: MPMInput = {
    capacity: 512,
    resolution: [16, 16, 16],
    cellSize: 0.125,
    origin: [0, 0, 0],
    friction: 0.5,
    maxSpeed: 5,
    substeps: 2,
    maxSubsteps: 2,
    materials: { lava: { viscosity: 300, viscosityMax: 2000, eruption: 1340, skin: 0.0005 } }
  }
  const dt = mpmStableStep(resolveMPMOptions(options))
  const substeps = 2
  const emit: MPMEmit = {
    center: [1, height(1.1875, 1) + 0.2, 1],
    size: [0.1875, 0.1875, 0.1875],
    velocity: [0.3, -0.5, 0.1],
    material: 'lava',
    temperature: 1290
  }
  const runs = []
  const report: string[] = []
  for (const frames of [1, 24]) {
    const gpu = new MPMSolver(renderer, { ...options, height })
    const lava = new MPMLava(gpu)
    gpu.emit(emit)
    for (let f = 0; f < frames; f++) renderer.compute(lava.prepare(substeps * dt))
    const g = await gpu.read()
    lava.dispose()
    gpu.dispose()
    const cpu = new MPMReference(options, height)
    cpu.emit(emit)
    for (let f = 0; f < frames; f++) {
      for (let s = 0; s < substeps; s++) cpu.substep(dt)
      lavaThermalStep(cpu, substeps * dt)
    }
    const err = (a: ArrayLike<number>, b: ArrayLike<number>) => {
      let e = 0
      for (let i = 0; i < b.length; i++) e = Math.max(e, Math.abs(a[i] - b[i]))
      return e
    }
    let crust = 0
    for (let q = 0; q < g.count; q++)
      crust += lavaCrust(g.temperature[q], cpu.options.materials.lava as LavaParams) > 0.5 ? 1 : 0
    report.push(
      `${frames} frame(s): max |Δ| position ${err(cpu.data.position, g.position).toExponential(2)}, velocity ${err(cpu.data.velocity, g.velocity).toExponential(2)}, ` +
        `F ${err(cpu.data.deformation, g.deformation).toExponential(2)}, T ${err(cpu.data.temperature, g.temperature).toExponential(2)} K · ${crust}/${g.count} crust`
    )
    const f32 = (a: ArrayLike<number>) => Array.from(a, (x) => Number(x.toPrecision(8)))
    runs.push({
      frames,
      count: g.count,
      position: f32(g.position),
      velocity: f32(g.velocity),
      deformation: f32(g.deformation),
      temperature: f32(g.temperature)
    })
  }
  const result = { options, slope, emit, dt, substeps, runs }
  Object.assign(window, { lavaCheck: result, lavaCheckReport: report })
  return `MPM lava GPU vs CPU reference\n${report.join('\n')}`
}
