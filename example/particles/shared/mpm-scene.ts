import * as THREE from 'three/webgpu'
import {
  Fn,
  attribute,
  cameraFar,
  cameraNear,
  cameraWorldMatrix,
  clamp,
  dot,
  float,
  floor,
  fwidth,
  instanceIndex,
  int,
  max,
  min,
  mix,
  modelWorldMatrixInverse,
  mx_noise_float,
  normalWorldGeometry,
  normalize,
  positionGeometry,
  positionView,
  positionWorld,
  select,
  smoothstep,
  sqrt,
  storage,
  transformNormalToView,
  uniform,
  varying,
  vec2,
  vec3,
  vec4,
  viewZToLogarithmicDepth,
  viewZToOrthographicDepth,
  viewZToPerspectiveDepth,
  viewZToReversedOrthographicDepth,
  viewZToReversedPerspectiveDepth
} from 'three/tsl'
import { type World, createSample } from 'threejs-biomes'
import { Sky } from 'threejs-sky'
import {
  DEMO_GLOBE_ATMOSPHERE,
  DEMO_GLOBE_CLOUDS,
  DEMO_GLOBE_PLANET_CENTER,
  DEMO_GLOBE_RADIUS,
  createGlobeTerrain,
  createGlobeWorld,
  setGlobeSkySun,
  syncGlobeTerrain,
  updateGlobeClipPlanes
} from '../../shared/globe'
import {
  MPMReference,
  MPMSolver,
  bakeMPMHeights,
  groundAt,
  type FluidSurfaceInput,
  type MPMEmit,
  type MPMInput
} from 'threejs-particles'

// The scene of the MPM jelly sandboxes (mpm.ts and mpm-r3f.tsx): the site, sky/IBL/shadow stage, PBR terrain under
// the solver, crimson gelatin FluidSurface tuning, shadow proxies, and the GPU vs CPU check behind `?check`.

/** Glossy refractive crimson gelatin look for {@link FluidSurface}. */
export const JELLY_SURFACE: FluidSurfaceInput = {
  radius: 1.35,
  resolution: 0.65,
  smoothing: 2.6,
  iterations: 3,
  absorption: [0.22, 1.85, 1.65],
  turbidity: 0.22,
  scatterColor: '#b81d38',
  foam: 0,
  foamDensity: 0,
  streaks: 0,
  spray: [0, 0.0001],
  mist: 0,
  ior: 1.38,
  refraction: 0.11,
  roughness: 0.07,
  // The spheres (`radius` 1.35 spacings) overhang the block by ~0.13 m: fade out the thin chords through that overhang
  // so the silhouette sits on the particles instead of a translucent fringe beyond them (particles #47).
  edge: 0.06
}

/**
 * The sandbox's world and solver: a near-level patch of land in a biomes world under a 96 × 64 × 96 grid at
 * Δx = 0.3 m, and a pool of 46³ ≈ 97k particles. `dropAt(block, dropHeight)` is where a block of `block` particles
 * per edge starts, `dropHeight` m above the ground.
 */
export function jellyScene() {
  const world = createGlobeWorld({ seed: 7 })
  const DX = 0.3,
    RES: [number, number, number] = [96, 64, 96]
  const span = RES[0] * DX
  const site = findSite(world, span)
  const lowest = Math.min(
    ...[0, 0.5, 1].flatMap((a) =>
      [0, 0.5, 1].map((b) => world.height(site[0] + (a - 0.5) * span, site[1] + (b - 0.5) * span))
    )
  )
  const origin: [number, number, number] = [
    Math.round((site[0] - span / 2) / DX) * DX,
    Math.floor(lowest - 1),
    Math.round((site[1] - span / 2) / DX) * DX
  ]
  const config: MPMInput = {
    capacity: 46 ** 3,
    resolution: RES,
    cellSize: DX,
    origin,
    // Stiffer than the default jelly: a 7 m block sags ~20 % under its own weight (g·L/c²), still 2 substeps at 60 fps.
    materials: { jelly: { density: 1000, youngs: 250000, poisson: 0.3, viscosity: 1000 } },
    friction: 0.8
  }
  const dropAt = (block: number, dropHeight: number): [number, number, number] => {
    const c = [origin[0] + span / 2, 0, origin[2] + span / 2]
    const half = (block * DX) / 4
    let top = -Infinity
    for (const a of [-1, 0, 1])
      for (const b of [-1, 0, 1]) top = Math.max(top, world.height(c[0] + a * half, c[2] + b * half))
    return [c[0], top + half + dropHeight, c[2]]
  }
  return { world, DX, RES, span, origin, config, dropAt }
}

/**
 * Read-back statistics of the jelly: the lowest particle above the collider surface (bilinear between node columns,
 * what the solver guarantees and the terrain mesh draws) and above the exact world height, the centroid and the top
 * speed. `measure()` reads them back (every 2 s in the sandboxes); `hud(fps)` is the sandboxes' status text.
 */
export function jellyStats(mpm: MPMSolver, world: World, renderer?: THREE.WebGPURenderer) {
  const [nx, , nz] = mpm.resolution,
    DX = mpm.options.cellSize
  const stats = { collider: NaN, terrain: NaN, speed: NaN, mean: NaN, fastGap: NaN, centroid: [0, 0, 0] }
  const heights = new Float32Array(nx * nz)
  const measure = async () => {
    const n = mpm.count
    let pos: ArrayLike<number>
    let vel: ArrayLike<number>
    let stride = 3
    if (renderer && n > 0) {
      const b = mpm.buffers
      const [pBuf, vBuf] = await Promise.all([
        renderer.getArrayBufferAsync(b.position.value),
        renderer.getArrayBufferAsync(b.velocity.value)
      ])
      pos = new Float32Array(pBuf)
      vel = new Float32Array(vBuf)
      stride = 4
    } else {
      const d = await mpm.read()
      pos = d.position
      vel = d.velocity
    }
    const o = mpm.options.origin
    bakeMPMHeights(world.height, mpm.options, heights)
    let collider = Infinity,
      terrain = Infinity,
      speed = 0,
      mean = 0,
      fastGap = 0
    const c = [0, 0, 0]
    for (let p = 0; p < n; p++) {
      const x = pos[p * stride],
        y = pos[p * stride + 1],
        z = pos[p * stride + 2]
      const gap = y - groundAt(heights, nx, nz, DX, x, z)[0]
      collider = Math.min(collider, gap)
      terrain = Math.min(terrain, y + o[1] - world.height(x + o[0], z + o[2]))
      const v = Math.hypot(vel[p * stride], vel[p * stride + 1], vel[p * stride + 2])
      if (v > speed) {
        speed = v
        fastGap = gap
      }
      mean += v / n
      c[0] += (x + o[0]) / n
      c[1] += (y + o[1]) / n
      c[2] += (z + o[2]) / n
    }
    Object.assign(stats, { collider, terrain, speed, mean, fastGap, centroid: c })
  }
  const m = (v: number) =>
    Number.isFinite(v)
      ? ((Math.round(v * 1000) / 1000 || 0) >= 0 ? '+' : '') + (Math.round(v * 1000) / 1000 || 0).toFixed(3) + ' m'
      : '…'
  const hud = (fps: number) =>
    `${fps.toFixed(0)} fps · ${mpm.count.toLocaleString()} particles · ${mpm.substeps} substeps · t ${mpm.time.toFixed(1)} s\n` +
    `lowest particle: ${m(stats.collider)} above the collider surface, ${m(stats.terrain)} vs exact terrain\n` +
    `speed: mean ${Number.isFinite(stats.mean) ? stats.mean.toFixed(2) : '…'} m/s, fastest ${Number.isFinite(stats.speed) ? stats.speed.toFixed(2) : '…'} m/s`
  return { stats, measure, hud }
}

// A land site within 3 km whose relief over the domain is under 1.5 m (≲ 3°, no water). On steeper ground the
// elastic block rebounds downhill and tumbles to the domain wall out of view (the CPU reference does the same).
export function findSite(world: World, span: number): [number, number] {
  for (let r = 0; r < 3000; r += 40)
    for (let a = 0; a < 8; a++) {
      const x = r * Math.cos((a * Math.PI) / 4),
        z = r * Math.sin((a * Math.PI) / 4)
      let lo = Infinity,
        hi = -Infinity
      for (let i = 0; i <= 6; i++)
        for (let k = 0; k <= 6; k++) {
          const h = world.height(x + (i / 6 - 0.5) * span, z + (k / 6 - 0.5) * span)
          lo = Math.min(lo, h)
          hi = Math.max(hi, h)
        }
      if (lo > world.options.seaLevel + 2 && hi - lo < 1.5) return [x, z]
    }
  return [0, 0]
}

/**
 * Outdoor stage for the MPM jelly sandbox: `threejs-sky` atmosphere + clouds, PMREM IBL reflections, horizon fog,
 * and a soft `PCFShadowMap` directional sun covering the domain (including layer-1 shadow casters).
 */
export function jellyStage(
  renderer: THREE.WebGPURenderer,
  scene: THREE.Scene,
  center: [number, number, number],
  camera?: THREE.Camera,
  world?: World
) {
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFShadowMap

  const stageWorld = world ?? createGlobeWorld({ seed: 7 })
  const activeCamera = camera ?? new THREE.PerspectiveCamera(50, 1, 0.1, 350_000)
  const terrain = createGlobeTerrain(stageWorld, activeCamera, scene, { castShadow: false })
  terrain.object.position.y = -0.04

  const sky = new Sky({
    renderer,
    scene,
    camera: activeCamera,
    world: stageWorld,
    clock: { date: '2026-06-21T12:00:00Z', paused: true },
    observer: {
      frame: 'planet',
      planetCenter: DEMO_GLOBE_PLANET_CENTER,
      latitude: 90,
      longitude: 0
    },
    atmosphere: DEMO_GLOBE_ATMOSPHERE,
    clouds: { ...DEMO_GLOBE_CLOUDS, coverage: 0.32 },
    lighting: {
      shadows: true,
      lightDistance: 60,
      sunIntensity: 3.4,
      environmentIntensity: 0.45,
      environmentFacesPerFrame: 6,
      fog: false,
      autoExposure: false
    }
  })
  setGlobeSkySun(sky, 40, 235)

  const localFog = new THREE.Fog('#bfd1e3', 80, 280)
  scene.fog = localFog

  const sun = sky.sun
  sun.shadow.mapSize.set(2048, 2048)
  sun.shadow.radius = 4.5
  sun.shadow.bias = -0.0008
  sun.shadow.normalBias = 0.04
  sun.shadow.intensity = 0.78
  const reach = 20
  Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: 140 })
  sun.shadow.camera.updateProjectionMatrix()
  // Layer 1 renders shadow-only proxies (e.g. jellyShadowCaster while FluidSurface hides mpm.object).
  sun.shadow.camera.layers.enable(1)

  const targetVec = new THREE.Vector3()
  const follow = (cx: number, cy: number, cz: number) => {
    const texel = (reach * 2) / sun.shadow.mapSize.x
    targetVec.set(Math.round(cx / texel) * texel, cy, Math.round(cz / texel) * texel)
    sky.follow(targetVec)
    if (camera instanceof THREE.PerspectiveCamera) {
      updateGlobeClipPlanes(camera, DEMO_GLOBE_PLANET_CENTER, DEMO_GLOBE_RADIUS, 0.1)
    }
    const camAlt = Math.max(0, sky.state.altitude)
    scene.fog = camAlt > 600 ? null : localFog
    sky.update(0)
    syncGlobeTerrain(terrain, stageWorld, sky.state.sunDirection)
    terrain.update()
  }
  follow(center[0], center[1], center[2])

  const remove = () => {
    terrain.dispose()
    sky.dispose()
    scene.environment = scene.fog = null
  }

  return { sun, sky, terrain, env: scene.environment, follow, remove }
}

function createTerrainMaterial() {
  const m = new THREE.MeshStandardNodeMaterial({ metalness: 0 })
  const p = positionWorld.xz
  const px = max(fwidth(p.x), fwidth(p.y))
  const fineFade = smoothstep(0.08, 0.015, px)

  const macro = mx_noise_float(p.mul(0.28)).mul(0.5).add(0.5)
  const clod = mx_noise_float(p.mul(1.7)).mul(0.5).add(0.5)
  const pebble = mx_noise_float(p.mul(7.5)).mul(0.5).add(0.5)
  const grain = mx_noise_float(p.mul(22.0)).mul(0.5).add(0.5)
  const speckle = smoothstep(0.58, 0.85, mx_noise_float(p.mul(14.0)))

  const geomN = normalize(normalWorldGeometry)
  const steep = smoothstep(0.88, 0.68, geomN.y)
  const vertexCol = attribute('color', 'vec3')
  const edgeBlend = attribute('uv', 'vec2').x

  // Warm sunlit soil/mineral palette near the jelly smoothly grading into surrounding biomes hillside ground.
  const baseSoil = mix(vertexCol.mul(2.1), vec3(0.28, 0.24, 0.14), 0.32)
  const ochre = vec3(0.35, 0.27, 0.16)
  let dirt: any = mix(baseSoil, ochre, macro.mul(0.55).add(clod.mul(0.35)).mul(0.65))
  dirt = dirt.mul(mix(float(0.72), float(1.18), clod.mul(0.65).add(grain.mul(0.35).mul(fineFade))))
  dirt = mix(dirt, vec3(0.48, 0.43, 0.35), speckle.mul(fineFade).mul(0.62))
  dirt = mix(dirt, vec3(0.28, 0.27, 0.25).mul(mix(float(0.8), float(1.2), pebble)), steep)
  const surroundingTint = vertexCol
    .mul(mix(float(0.84), float(1.18), clod.mul(0.55).add(pebble.mul(0.45))))
    .add(vec3(0.08, 0.075, 0.06).mul(speckle.mul(fineFade)))
  const albedo = mix(dirt, surroundingTint, edgeBlend)
  m.colorNode = albedo

  const reliefAt = (xz: any) => {
    const c = mx_noise_float(xz.mul(1.7))
    const pe = mx_noise_float(xz.mul(7.5))
    const gr = mx_noise_float(xz.mul(22.0))
    const sp = smoothstep(0.58, 0.85, mx_noise_float(xz.mul(14.0)))
    return c.mul(0.55).add(pe.mul(0.35).add(gr.mul(0.18)).add(sp.mul(0.22)).mul(fineFade))
  }
  const eps = 0.025
  const h0 = reliefAt(p)
  const dhdx = reliefAt(p.add(vec2(eps, 0)))
    .sub(h0)
    .div(eps)
  const dhdz = reliefAt(p.add(vec2(0, eps)))
    .sub(h0)
    .div(eps)
  const bumpGrad = vec3(dhdx, 0, dhdz).mul(0.055)
  const tangentGrad = bumpGrad.sub(geomN.mul(dot(geomN, bumpGrad)))
  m.normalNode = transformNormalToView(normalize(geomN.sub(tangentGrad)))

  m.roughnessNode = clamp(
    float(0.92).sub(speckle.mul(0.35).mul(fineFade)).sub(float(1).sub(clod).mul(0.12)),
    0.48,
    0.97
  )
  m.aoNode = clamp(float(0.72).add(clod.mul(0.5).add(pebble.mul(0.5)).mul(0.28)), 0.65, 1.0)
  return m
}

let sharedTerrainMat: THREE.MeshStandardNodeMaterial | null = null

// Terrain mesh with vertices on the solver's node columns (so the drawn ground is the surface the particles
// collide with), extended `pad` cells beyond the domain and curved/noise-tapered smoothly beneath `WorldTerrain`.
export function buildTerrain(
  world: World,
  origin: [number, number, number],
  dx: number,
  cells: number,
  pad: number,
  { castShadow = true }: { castShadow?: boolean } = {}
) {
  const n = cells + 2 * pad
  const pos = new Float32Array(n * n * 3),
    col = new Float32Array(n * n * 3),
    uvs = new Float32Array(n * n * 2)
  const s = createSample(8)
  const c = new THREE.Color()
  const smoothTaper = (edge0: number, edge1: number, v: number) => {
    const t = Math.max(0, Math.min(1, (v - edge0) / Math.max(1e-5, edge1 - edge0)))
    return t * t * (3 - 2 * t)
  }
  const halfDom = (cells - 1) * dx * 0.5
  const cx = origin[0] + halfDom
  const cz = origin[2] + halfDom
  const rim = Math.max(dx * 6, pad * dx)
  const outerR = halfDom + rim
  for (let k = 0; k < n; k++)
    for (let i = 0; i < n; i++) {
      const ix = i - pad,
        kz = k - pad
      const x = origin[0] + ix * dx,
        z = origin[2] + kz * dx
      const rx = x - cx,
        rz = z - cz
      const rad = Math.hypot(rx, rz)
      const ang = Math.atan2(rz, rx)
      const wobble = 1 + 0.1 * Math.sin(3 * ang + 0.7) + 0.06 * Math.cos(5 * ang - 1.1)
      const effR = rad * wobble
      const inDomain = ix >= 0 && ix < cells && kz >= 0 && kz < cells
      const edgeDrop = inDomain ? 0 : 0.095 * smoothTaper(halfDom * 0.94, outerR * 0.95, effR)
      const blend = smoothTaper(halfDom * 0.5, outerR * 0.85, effR)
      const h = world.height(x, z) - edgeDrop
      const slope =
        Math.hypot(world.height(x + 1, z) - world.height(x - 1, z), world.height(x, z + 1) - world.height(x, z - 1)) / 2
      const g = world.ground(world.sample(x, z, s), slope).color
      c.setRGB(g[0], g[1], g[2], THREE.SRGBColorSpace)
      const vIdx = k * n + i
      pos.set([x, h, z], vIdx * 3)
      col.set([c.r, c.g, c.b], vIdx * 3)
      uvs.set([blend, 0], vIdx * 2)
    }
  const index = new Uint32Array((n - 1) * (n - 1) * 6)
  let q = 0
  for (let k = 0; k < n - 1; k++)
    for (let i = 0; i < n - 1; i++) {
      const a = k * n + i
      index.set([a, a + n, a + 1, a + 1, a + n, a + n + 1], q)
      q += 6
    }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3))
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  geo.setIndex(new THREE.BufferAttribute(index, 1))
  geo.computeVertexNormals()
  sharedTerrainMat ??= createTerrainMaterial()
  const mesh = new THREE.Mesh(geo, sharedTerrainMat)
  mesh.receiveShadow = true
  mesh.castShadow = castShadow
  return mesh
}

/**
 * Layer-1 shadow caster for `mpm` when {@link FluidSurface} draws the jelly (`mpm.object.visible = false`).
 * Shares `mpm.object.geometry` and renders only into lights whose shadow camera enables layer 1.
 */
export function jellyShadowCaster(mpm: MPMSolver) {
  const posRO = storage(mpm.buffers.position.value, 'vec4', mpm.capacity).toReadOnly()
  const velRO = storage(mpm.buffers.velocity.value, 'vec4', mpm.capacity).toReadOnly()
  const P = posRO.element(instanceIndex)
  const V = velRO.element(instanceIndex)
  const alive = select(V.w.greaterThan(0), float(1), float(0))
  const diameter = float(mpm.options.cellSize * 1.15)
  const radius = diameter.mul(0.5)

  const corner = positionGeometry.xy
  const right = vec3(1, 0, 0).transformDirection(cameraWorldMatrix).transformDirection(modelWorldMatrixInverse)
  const up = vec3(0, 1, 0).transformDirection(cameraWorldMatrix).transformDirection(modelWorldMatrixInverse)

  const mat = new THREE.MeshBasicNodeMaterial({ depthTest: true, depthWrite: true })
  mat.fog = false
  mat.toneMapped = false
  mat.positionNode = P.xyz.add(right.mul(corner.x).add(up.mul(corner.y)).mul(diameter.mul(alive)))

  const q = varying(corner.mul(2))
  const vAlive = varying(alive)
  const r2 = dot(q, q)
  const nz = float(sqrt(max(float(1).sub(r2), float(0))))
  mat.maskNode = r2.lessThanEqual(1).and(vAlive.greaterThan(0.5))
  mat.colorNode = vec4(0, 0, 0, 1)
  mat.depthNode = Fn((builder: any) => {
    const vz = positionView.z.add(nz.mul(radius))
    if (builder.camera?.isOrthographicCamera) {
      return builder.renderer?.reversedDepthBuffer
        ? viewZToReversedOrthographicDepth(vz, cameraNear, cameraFar)
        : viewZToOrthographicDepth(vz, cameraNear, cameraFar)
    }
    const safeVz = min(vz, cameraNear.negate())
    if (builder.renderer?.logarithmicDepthBuffer) return viewZToLogarithmicDepth(safeVz, cameraNear, cameraFar)
    return builder.renderer?.reversedDepthBuffer
      ? viewZToReversedPerspectiveDepth(safeVz, cameraNear, cameraFar)
      : viewZToPerspectiveDepth(safeVz, cameraNear, cameraFar)
  })()

  const mesh = new THREE.Mesh(mpm.object.geometry, mat)
  mesh.name = 'MPM jelly shadow caster'
  mesh.layers.set(1)
  mesh.castShadow = true
  mesh.frustumCulled = false
  mesh.position.copy(mpm.object.position)

  const sync = () => {
    mesh.position.copy(mpm.object.position)
  }
  const dispose = () => {
    mesh.removeFromParent()
    mat.dispose()
  }
  return { object: mesh, sync, dispose }
}

/**
 * Terrain-conforming soft contact ambient-occlusion shadow directly underneath the bouncing jelly, computed
 * on the GPU from `mpm.buffers.grid` (drawn before `FluidSurface` so gel edges refract over the darkened base).
 */
export function jellyContactShadow(mpm: MPMSolver, world: World) {
  const [nx, ny, nz] = mpm.resolution
  const dx = mpm.options.cellSize
  const pos = new Float32Array(nx * nz * 3)
  const index = new Uint32Array((nx - 1) * (nz - 1) * 6)
  let q = 0
  for (let k = 0; k < nz - 1; k++)
    for (let i = 0; i < nx - 1; i++) {
      const a = k * nx + i
      index.set([a, a + nx, a + 1, a + 1, a + nx, a + nx + 1], q)
      q += 6
    }

  const geo = new THREE.BufferGeometry()
  const posAttr = new THREE.BufferAttribute(pos, 3)
  geo.setAttribute('position', posAttr)
  geo.setIndex(new THREE.BufferAttribute(index, 1))

  const lastOrigin: [number, number, number] = [NaN, NaN, NaN]
  const uOrigin = uniform(new THREE.Vector3(...mpm.options.origin))

  const bakeVertices = (ox: number, oy: number, oz: number) => {
    for (let k = 0; k < nz; k++)
      for (let i = 0; i < nx; i++) {
        const x = ox + i * dx
        const z = oz + k * dx
        pos.set([x, world.height(x, z) + 0.003, z], (k * nx + i) * 3)
      }
    posAttr.needsUpdate = true
    geo.computeBoundingSphere()
    lastOrigin[0] = ox
    lastOrigin[1] = oy
    lastOrigin[2] = oz
    uOrigin.value.set(ox, oy, oz)
  }
  bakeVertices(...mpm.options.origin)

  const gridRO = storage(mpm.buffers.grid.value, 'vec4', nx * ny * nz).toReadOnly()
  const sampleMass = (gx: any, gy: any, gz: any) => {
    const ix = int(clamp(floor(gx), 0, nx - 1))
    const iy = int(clamp(floor(gy), 0, ny - 1))
    const iz = int(clamp(floor(gz), 0, nz - 1))
    return gridRO.element(
      iz
        .mul(nx * ny)
        .add(iy.mul(nx))
        .add(ix)
    ).w
  }

  const g = positionWorld.sub(uOrigin).div(dx)
  const inside = smoothstep(0, 2, g.x)
    .mul(smoothstep(nx - 1, nx - 3, g.x))
    .mul(smoothstep(0, 2, g.z))
    .mul(smoothstep(nz - 1, nz - 3, g.z))

  const ring = (dy: number, r: number) =>
    sampleMass(g.x, g.y.add(dy), g.z)
      .add(sampleMass(g.x.add(r), g.y.add(dy), g.z))
      .add(sampleMass(g.x.sub(r), g.y.add(dy), g.z))
      .add(sampleMass(g.x, g.y.add(dy), g.z.add(r)))
      .add(sampleMass(g.x, g.y.add(dy), g.z.sub(r)))
      .div(5)

  const tight = ring(0.55, 0.9)
  const mid = ring(1.7, 1.8)
  const wide = ring(3.6, 3.2)
  const alpha = clamp(tight.mul(0.45).add(mid.mul(0.22)).add(wide.mul(0.14)), 0, 0.54).mul(inside)

  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2
  })
  mat.fog = false
  mat.toneMapped = false
  mat.colorNode = vec3(0)
  mat.opacityNode = alpha
  mat.maskNode = alpha.greaterThan(0.003)

  const mesh = new THREE.Mesh(geo, mat)
  mesh.name = 'MPM jelly contact shadow'
  mesh.renderOrder = 2

  const sync = () => {
    const o = mpm.options.origin
    if (o[0] !== lastOrigin[0] || o[1] !== lastOrigin[1] || o[2] !== lastOrigin[2]) bakeVertices(o[0], o[1], o[2])
  }
  const dispose = () => {
    mesh.removeFromParent()
    geo.dispose()
    mat.dispose()
  }
  return { object: mesh, sync, dispose }
}

// GPU vs CPU: the same tiny scene (a 0.75 m block thrown onto a slope) through one substep and 24 substeps on
// both; the results go to `window.mpmCheck` (recorded as packages/particles/test/fixtures/mpm-gpu-step.json).
export async function check(renderer: THREE.WebGPURenderer): Promise<string> {
  const slope: [number, number, number] = [0.6, 0.25, 0.1]
  const height = (x: number, z: number) => slope[0] + slope[1] * x + slope[2] * z
  const dt = 1 / 120
  const options: MPMInput = {
    capacity: 512,
    resolution: [16, 16, 16],
    cellSize: 0.25,
    origin: [0, 0, 0],
    friction: 0.8,
    substeps: 1,
    maxSubsteps: 1
  }
  const emit: MPMEmit = {
    center: [2, height(2.375, 2) + 0.425, 2],
    size: [0.375, 0.375, 0.375],
    velocity: [0.5, -2, 0.3]
  }
  const runs = []
  const report: string[] = []
  for (const substeps of [1, 24]) {
    const gpu = new MPMSolver(renderer, { ...options, height })
    gpu.emit(emit)
    for (let s = 0; s < substeps; s++) gpu.step(dt)
    const g = await gpu.read()
    gpu.dispose()
    const cpu = new MPMReference(options, height)
    cpu.emit(emit)
    for (let s = 0; s < substeps; s++) cpu.substep(dt)
    const err = (a: ArrayLike<number>, b: ArrayLike<number>) => {
      let e = 0
      for (let i = 0; i < b.length; i++) e = Math.max(e, Math.abs(a[i] - b[i]))
      return e
    }
    report.push(
      `${substeps} substep(s): max |Δ| position ${err(cpu.data.position, g.position).toExponential(2)}, velocity ${err(cpu.data.velocity, g.velocity).toExponential(2)}, ` +
        `C ${err(cpu.data.affine, g.affine).toExponential(2)}, F ${err(cpu.data.deformation, g.deformation).toExponential(2)}`
    )
    const ground = Math.min(
      ...Array.from(
        { length: g.count },
        (_, p) =>
          g.position[p * 3 + 1] - groundAt(cpu.heights, 16, 16, 0.25, g.position[p * 3], g.position[p * 3 + 2])[0]
      )
    )
    report.push(`  GPU lowest particle vs ground ${ground.toExponential(2)} m`)
    const f32 = (a: ArrayLike<number>) => Array.from(a, (v) => Number(v.toPrecision(8))) // enough digits for float32
    runs.push({
      substeps,
      count: g.count,
      position: f32(g.position),
      velocity: f32(g.velocity),
      affine: f32(g.affine),
      deformation: f32(g.deformation)
    })
  }
  const result = { options, slope, emit, dt, runs }
  Object.assign(window, { mpmCheck: result, mpmCheckReport: report })
  return `MPM GPU vs CPU reference\n${report.join('\n')}`
}
