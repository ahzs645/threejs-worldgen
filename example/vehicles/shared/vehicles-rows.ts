// Real-scale gallery rows shared by the vanilla and React Three Fiber vehicle sandboxes: one row per
// family (lookalike cars, pickups, trucks, tractors), lined up side by side at the same scale.
import * as THREE from 'three/webgpu'
import {
  abs,
  clamp,
  dFdx,
  dFdy,
  float,
  fract,
  length,
  max,
  mix,
  mx_noise_float,
  normalView,
  normalize,
  positionLocal,
  positionView,
  positionWorld,
  select,
  smoothstep,
  vec2,
  vec3
} from 'three/tsl'
import { applyContactAO, specularAARoughnessNode, worldMicroReliefNode } from 'threejs-sky'
import { circlePoints, type Fleet, type FleetGroup, type VehicleParams, type VehicleType } from 'threejs-vehicles'
import { applyMaterialStatesTo, type MaterialStateUniforms, type StateLook } from 'threejs-weathering'

/** One exhibit in a row. */
export interface RowItem {
  type: VehicleType
  params: VehicleParams
  label: string
}

/** A row of exhibits at real scale. */
export interface GalleryRow {
  name: string
  /** Distance between exhibit centres along x, metres. */
  spacing: number
  /** How far the exhibits reach behind their front line (trailers), metres. */
  depth: number
  items: RowItem[]
}

export const GALLERY_ROWS: GalleryRow[] = [
  {
    name: 'cars',
    spacing: 6.5,
    depth: 6,
    items: [
      { type: 'car', params: { style: 'compact' }, label: 'compact' },
      { type: 'car', params: { style: 'retroWagon' }, label: 'retro wagon' },
      { type: 'car', params: { style: 'vintage' }, label: 'vintage' },
      { type: 'car', params: { style: 'electricSaloon' }, label: 'electric saloon' },
      { type: 'car', params: { style: 'roadster' }, label: 'roadster' },
      { type: 'car', params: { style: 'muscle' }, label: 'muscle' }
    ]
  },
  {
    name: 'pickups',
    spacing: 7.5,
    depth: 7,
    items: [
      { type: 'pickup', params: { style: 'fullSize', cab: 'crew', bed: 'short' }, label: 'full-size, crew cab' },
      {
        type: 'pickup',
        params: { style: 'fullSize', cab: 'regular', bed: 'long', hitch: true, load: 'hay' },
        label: 'full-size, regular cab, long bed, hay'
      },
      {
        type: 'pickup',
        params: { style: 'fullSize', cab: 'extended', bed: 'long', lift: 0.2, load: 'crates' },
        label: 'full-size, extended cab, lifted'
      },
      { type: 'pickup', params: { style: 'ute', ute: 'coupe' }, label: 'ute' },
      { type: 'pickup', params: { style: 'ute', ute: 'tray', load: 'crates' }, label: 'cab-chassis tray ute' },
      { type: 'pickup', params: { style: 'angular' }, label: 'angular stainless' }
    ]
  },
  {
    name: 'trucks',
    spacing: 7,
    depth: 48,
    items: [
      {
        type: 'truck',
        params: { cab: 'conventional', sleeper: true, trailer: 'box' },
        label: 'conventional sleeper, box van'
      },
      {
        type: 'truck',
        params: { cab: 'cabOver', sleeper: true, axles: 2, stacks: false, trailer: 'container' },
        label: 'cab-over, container chassis'
      },
      {
        type: 'truck',
        params: { cab: 'conventional', sleeper: false, trailer: 'flatbed', load: 'lumber' },
        label: 'day cab, flatbed with lumber'
      },
      {
        type: 'truck',
        params: { cab: 'conventional', sleeper: true, trailer: 'tanker' },
        label: 'conventional, tanker'
      },
      {
        type: 'truck',
        params: { cab: 'conventional', sleeper: false, trailer: 'flatbed', load: 'machinery', axles: 4 },
        label: 'heavy haul, machinery'
      },
      {
        type: 'truck',
        params: { cab: 'cabOver', sleeper: false, body: 'rigid', axles: 2, stacks: false },
        label: 'rigid box truck'
      },
      {
        type: 'truck',
        params: { cab: 'conventional', sleeper: true, trailers: 2, trailer: 'flatbed', load: 'pipes' },
        label: 'B-double, pipes'
      },
      {
        type: 'truck',
        params: { cab: 'conventional', sleeper: true, trailers: 3, trailer: 'mixed' },
        label: 'road train, three trailers'
      }
    ]
  },
  {
    name: 'tractors',
    spacing: 6,
    depth: 10,
    items: [
      { type: 'tractor', params: { family: 'green' }, label: 'cab' },
      { type: 'tractor', params: { family: 'orange', cab: 'rops' }, label: 'open frame' },
      { type: 'tractor', params: { family: 'red', implement: 'plough' }, label: 'plough' },
      { type: 'tractor', params: { family: 'blue', implement: 'seeder' }, label: 'seeder' },
      { type: 'tractor', params: { family: 'green', implement: 'trailer', load: 'hay' }, label: 'trailer with hay' }
    ]
  }
]

/** Where row `r` stands (its z) and where its item `i` stands (x), metres. */
export function rowPosition(r: number, i: number): [x: number, z: number] {
  const row = GALLERY_ROWS[r]
  // Each row stands clear of the one in front, its exhibits reaching back `depth` metres.
  return [
    (i - (row.items.length - 1) / 2) * row.spacing,
    40 + GALLERY_ROWS.slice(1, r + 1).reduce((z, rw) => z + 8 + rw.depth, 0)
  ]
}

/**
 * A ¾ front view of an exhibit of length `length` standing at (x, z): camera position and target.
 * `side` 1 looks from the front right, −1 from the front left.
 */
export function threeQuarter(
  x: number,
  z: number,
  length: number,
  height: number,
  side = 1
): { position: [number, number, number]; target: [number, number, number] } {
  const d = Math.max(4.5, length * 1.25 + 2)
  const a = side * 0.72
  return {
    position: [x + Math.sin(a) * d, height * 0.55 + d * 0.22, z + Math.cos(a) * d],
    target: [x, height * 0.45, z]
  }
}

/** Sky light: a gradient dome (blue zenith, bright horizon, dark ground) prefiltered into `scene.environment`, so paint, glass and metal have something to reflect. */
export function skyEnvironment(renderer: THREE.WebGPURenderer, scene: THREE.Scene, intensity = 0.8): void {
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(500, 48, 24),
    new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false })
  )
  const dir = normalize(positionLocal)
  const horizon = vec3(0.86, 0.9, 0.95),
    zenith = vec3(0.32, 0.5, 0.78),
    ground = vec3(0.2, 0.19, 0.17)
  ;(dome.material as THREE.MeshBasicNodeMaterial).colorNode = mix(
    mix(horizon, ground, smoothstep(0, -0.08, dir.y)),
    zenith,
    smoothstep(0.02, 0.7, dir.y).pow(0.7)
  ).mul(1.4)
  const env = new THREE.Scene()
  env.add(dome)
  scene.environment = new THREE.PMREMGenerator(renderer).fromScene(env, 0, 0.1, 1000).texture
  scene.environmentIntensity = intensity
}

/**
 * A rural road-train route junction beside the gallery: a loop of road (a rounded rectangle) whose
 * first corner is a crossroads with a large-radius inside kerb, as roads built for road trains have. The
 * rig's lane runs `lane` metres outside the kerb, so its trailers off-track inside without mounting it.
 */
export const JUNCTION = {
  min: [90, 30] as [number, number],
  size: [170, 130] as [number, number],
  radius: 42,
  kerb: 36,
  road: 12
}

/** The loop the road train drives (closed polyline, counter-clockwise seen from above), and the junction corner's centre. */
export function junctionLoop(): { points: [number, number, number][]; corner: [number, number] } {
  const {
    min: [x0, z0],
    size: [w, h],
    radius: R
  } = JUNCTION
  const centres: [number, number, number][] = [
    [x0 + R, z0 + R, Math.PI],
    [x0 + w - R, z0 + R, -Math.PI / 2],
    [x0 + w - R, z0 + h - R, 0],
    [x0 + R, z0 + h - R, Math.PI / 2]
  ]
  const points: [number, number, number][] = []
  for (const [cx, cz, a0] of centres)
    for (let k = 0; k <= 12; k++) {
      const a = a0 + (k / 12) * (Math.PI / 2)
      points.push([cx + Math.cos(a) * R, 0.05, cz + Math.sin(a) * R])
    }
  return { points, corner: [x0 + R, z0 + R] }
}

/** Asphalt for the junction loop, its crossroads legs, and the raised inside kerb at the junction. */
export function junctionMesh(): THREE.Group {
  const {
    min: [x0, z0],
    size: [w, h],
    radius: R,
    kerb,
    road
  } = JUNCTION
  const group = new THREE.Group()
  const pos: number[] = []
  const quad = (a: number[], b: number[], c: number[], d: number[], y = 0.02) => {
    for (const q of [a, b, c, a, c, d]) pos.push(q[0], y, q[1])
  }
  const strip = (ax: number, az: number, bx: number, bz: number) => {
    const l = Math.hypot(bx - ax, bz - az),
      nx = ((-(bz - az) / l) * road) / 2,
      nz = (((bx - ax) / l) * road) / 2
    quad([ax - nx, az - nz], [ax + nx, az + nz], [bx + nx, bz + nz], [bx - nx, bz - nz])
  }
  // Straights, the crossroads legs beyond the junction corner, and the corner annuli.
  strip(x0 - 60, z0, x0 + w - R, z0)
  strip(x0 + w, z0 + R, x0 + w, z0 + h - R)
  strip(x0 + w - R, z0 + h, x0 + R, z0 + h)
  strip(x0, z0 + h - R, x0, z0 - 60)
  // The crossroads box, out to where the corner's outer edge meets the legs.
  const box = R - (R + road / 2) * Math.SQRT1_2 + 2
  quad([x0 - road / 2, z0 - road / 2], [x0 + box, z0 - road / 2], [x0 + box, z0 + box], [x0 - road / 2, z0 + box])
  const corners: [number, number, number][] = [
    [x0 + R, z0 + R, Math.PI],
    [x0 + w - R, z0 + R, -Math.PI / 2],
    [x0 + w - R, z0 + h - R, 0],
    [x0 + R, z0 + h - R, Math.PI / 2]
  ]
  for (const [cx, cz, a0] of corners)
    for (let k = 0; k < 24; k++) {
      const a = a0 + (k / 24) * (Math.PI / 2),
        b = a0 + ((k + 1) / 24) * (Math.PI / 2)
      const r0 = R - road / 2,
        r1 = R + road / 2
      quad(
        [cx + Math.cos(a) * r0, cz + Math.sin(a) * r0],
        [cx + Math.cos(a) * r1, cz + Math.sin(a) * r1],
        [cx + Math.cos(b) * r1, cz + Math.sin(b) * r1],
        [cx + Math.cos(b) * r0, cz + Math.sin(b) * r0]
      )
    }
  const g = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.computeVertexNormals()
  const asphalt = new THREE.Mesh(
    g,
    new THREE.MeshStandardNodeMaterial({ color: '#3d3e40', roughness: 0.92, side: THREE.DoubleSide })
  )
  asphalt.receiveShadow = true
  group.add(asphalt)
  // The inside kerb of the junction corner: a raised concrete strip on radius `kerb`.
  const kpos: number[] = []
  const [cx, cz] = [x0 + R, z0 + R]
  for (let k = 0; k < 48; k++) {
    const a = Math.PI + (k / 48) * (Math.PI / 2),
      b = Math.PI + ((k + 1) / 48) * (Math.PI / 2)
    for (const [r0, r1, y0, y1] of [
      [kerb - 0.3, kerb, 0.15, 0.15],
      [kerb, kerb, 0.0, 0.15]
    ]) {
      const p = [
        [r0, y0, a],
        [r1, y1, a],
        [r1, y1, b],
        [r0, y0, b]
      ].map(([r, y, t]) => [cx + Math.cos(t) * r, y, cz + Math.sin(t) * r])
      for (const q of [p[0], p[1], p[2], p[0], p[2], p[3]]) kpos.push(q[0], q[1] + 0.02, q[2])
    }
  }
  const kg = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(kpos, 3))
  kg.computeVertexNormals()
  const kerbMesh = new THREE.Mesh(
    kg,
    new THREE.MeshStandardNodeMaterial({ color: '#c9c6bf', roughness: 0.85, side: THREE.DoubleSide })
  )
  kerbMesh.castShadow = kerbMesh.receiveShadow = true
  group.add(kerbMesh)
  return group
}

/** A field beside the gallery that a tractor works in rows (`fieldRoute`), metres. */
export const FIELD = { center: [-120, 0.02, 90] as [number, number, number], rows: 8, spacing: 6, length: 60 }

/** Tilled ground for the field: furrow stripes along its rows. */
export function fieldMesh(): THREE.Group {
  const {
    center: [cx, cy, cz],
    rows,
    spacing,
    length
  } = FIELD
  const group = new THREE.Group()
  const w = rows * spacing + 24,
    l = length + 30
  const soil = new THREE.Mesh(
    new THREE.PlaneGeometry(w, l).rotateX(-Math.PI / 2),
    new THREE.MeshStandardNodeMaterial({ color: '#5b4632', roughness: 0.97 })
  )
  soil.position.set(cx, cy, cz)
  soil.receiveShadow = true
  group.add(soil)
  const furrow = new THREE.InstancedMesh(
    new THREE.BoxGeometry(0.35, 0.08, length + 10),
    new THREE.MeshStandardNodeMaterial({ color: '#4a3826', roughness: 1 }),
    Math.floor(w / 0.75)
  )
  const m = new THREE.Matrix4()
  for (let i = 0; i < furrow.count; i++)
    furrow.setMatrixAt(i, m.makeTranslation(cx - w / 2 + 0.4 + i * 0.75, cy + 0.03, cz))
  furrow.receiveShadow = true
  group.add(furrow)
  return group
}

/**
 * Smoke and exhaust beside the gallery: a steam train and a diesel freight on two circular tracks, a
 * truck that stops and pulls away on a loop, cars circling and a few idling, all in cold, humid air.
 */
export const SMOKE = { center: [-150, 0, 260] as [number, number, number], steam: 70, diesel: 86, cars: 50 }

/** The fleet groups of the smoke scene (group 2 is the truck that pulls away). */
export function smokeGroups(): FleetGroup[] {
  const [cx, , cz] = SMOKE.center
  // A stadium loop: straights along x joined by 16 m half circles.
  const stadium: [number, number, number][] = []
  for (const [x0, a0] of [
    [cx + 20, -Math.PI / 2],
    [cx - 20, Math.PI / 2]
  ] as const)
    for (let k = 0; k <= 12; k++) {
      const a = a0 + (k / 12) * Math.PI
      stadium.push([x0 + Math.cos(a) * 16, 0.05, cz + Math.sin(a) * 16])
    }
  return [
    {
      type: 'train',
      count: 1,
      params: { traction: 'steam', wagons: 3, cargo: 'passenger' },
      speed: [7, 7],
      route: { kind: 'path', points: circlePoints([cx, 0.4, cz], SMOKE.steam, 96), closed: true, smooth: 1 }
    },
    {
      type: 'train',
      count: 1,
      params: { traction: 'diesel', wagons: 5, cargo: 'freight' },
      speed: [12, 12],
      route: { kind: 'path', points: circlePoints([cx, 0.4, cz], SMOKE.diesel, 96, true), closed: true, smooth: 1 }
    },
    {
      type: 'truck',
      count: 1,
      params: { trailers: 1, trailer: 'container', stacks: true },
      speed: [12, 12],
      route: { kind: 'path', points: stadium, closed: true, smooth: 4 }
    },
    {
      type: 'car',
      count: 8,
      variants: 6,
      speed: [6, 9],
      route: { kind: 'circle', center: [cx, 0.05, cz], radius: SMOKE.cars }
    },
    {
      type: 'car',
      count: 4,
      params: { style: 'compact' },
      speed: [0, 0],
      route: { kind: 'static', position: [cx - 6, 0.05, cz + 27], heading: Math.PI / 2, spacing: 3.2 }
    }
  ]
}

/** The truck of the smoke scene stops for 5 s and pulls away, every 15 s of fleet time. */
export function pullAway(fleet: Fleet): void {
  const v = fleet.sim.vehiclesOf(2)[0]
  if (v === undefined) return
  fleet.sim.unitCruise[fleet.sim.unit[v]] = fleet.sim.time % 15 < 5 ? 0 : 12
}

/** Track beds for the two trains and asphalt for the cars and the truck. */
export function smokeMesh(): THREE.Group {
  const [cx, , cz] = SMOKE.center
  const group = new THREE.Group()
  const ring = (r: number, w: number, y: number, color: string) => {
    const mesh = new THREE.Mesh(
      new THREE.RingGeometry(r - w / 2, r + w / 2, 192).rotateX(-Math.PI / 2),
      new THREE.MeshStandardNodeMaterial({ color, roughness: 0.9 })
    )
    mesh.position.set(cx, y, cz)
    mesh.receiveShadow = true
    group.add(mesh)
  }
  for (const r of [SMOKE.steam, SMOKE.diesel]) {
    ring(r, 4.2, 0.03, '#6f6a62')
    ring(r - 0.72, 0.12, 0.42, '#8d9298')
    ring(r + 0.72, 0.12, 0.42, '#8d9298')
  }
  ring(SMOKE.cars, 8, 0.02, '#3d3e40')
  const road = new THREE.Mesh(
    new THREE.PlaneGeometry(80, 60).rotateX(-Math.PI / 2),
    new THREE.MeshStandardNodeMaterial({ color: '#3d3e40', roughness: 0.9 })
  )
  road.position.set(cx, 0.015, cz)
  group.add(road)
  return group
}

export interface GalleryBayLayout {
  x: number
  z: number
  scale: number
  yaw?: number
  plinthRadius?: number
}

/** Comparative scale zones on the studio apron shared between vanilla & R3F vehicle galleries. */
export const GALLERY_BAYS: Record<VehicleType, GalleryBayLayout> = {
  car: { x: -36, z: -28, scale: 1 },
  pickup: { x: -30, z: -28, scale: 1 },
  bicycle: { x: -24, z: -28, scale: 1 },
  tractor: { x: -18, z: -28, scale: 1 },
  truck: { x: -22, z: -8, scale: 0.85, yaw: Math.PI / 2 },
  'fishing-boat': { x: -8, z: -28, scale: 0.55, plinthRadius: 5.0 },
  speedboat: { x: 3, z: -28, scale: 0.88, plinthRadius: 4.0 },
  hovercraft: { x: 14, z: -28, scale: 0.42, plinthRadius: 4.8 },
  'cruise-liner': { x: 27, z: -28, scale: 0.05, plinthRadius: 6.0 },
  train: { x: -3, z: -8, scale: 0.22, yaw: Math.PI / 2, plinthRadius: 6.2 },
  'aircraft-carrier': { x: 15, z: -8, scale: 0.042, yaw: Math.PI / 2, plinthRadius: 7.4 },
  airplane: { x: 42, z: -28, scale: 0.24, plinthRadius: 6.4 },
  'fighter-jet': { x: 55, z: -28, scale: 0.48, plinthRadius: 5.0 },
  rocket: { x: 34, z: -8, scale: 0.22, plinthRadius: 5.2 }
}

/** Screen-space derivative bump mapping (Mikkelsen 2010), guarded against degenerate triangles. */
export function perturbNormal(height: THREE.Node<'float'>, strength: number | THREE.Node<'float'>): THREE.Node<'vec3'> {
  const sx = dFdx(positionView)
  const sy = dFdy(positionView)
  const n = normalView
  const r1 = sy.cross(n)
  const r2 = n.cross(sx)
  const det = sx.dot(r1)
  const dh = vec2(dFdx(height), dFdy(height)).mul(strength)
  const grad = det.sign().mul(dh.x.mul(r1).add(dh.y.mul(r2)))
  const bumped = det.abs().mul(n).sub(grad)
  const len = length(bumped)
  return select(len.greaterThan(1e-5), bumped.div(len), n)
}

/** Concrete & asphalt studio tarmac apron with expansion joints, safety dividers, and weathering. */
export function createStudioTarmac(weather: MaterialStateUniforms, look: StateLook): THREE.Mesh {
  const geo = new THREE.PlaneGeometry(680, 620).rotateX(-Math.PI / 2).translate(10, 0, 130)
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.88, metalness: 0.02 })
  const p = positionWorld
  const relief = worldMicroReliefNode({
    macroScale: 0.18,
    grainScale: 5.5,
    albedoContrast: 0.14,
    roughnessContrast: 0.11,
    fadeStart: 22,
    fadeEnd: 180
  })
  const grain = mx_noise_float(p.mul(2.8))
    .mul(0.035)
    .add(mx_noise_float(p.mul(0.22)).mul(0.04))
  const gx = abs(fract(p.x.div(10).add(0.5)).sub(0.5)).mul(10)
  const gz = abs(fract(p.z.div(10).add(0.5)).sub(0.5)).mul(10)
  const seam = float(1).sub(smoothstep(0.015, 0.06, gx).mul(smoothstep(0.015, 0.06, gz)))

  const inFront = smoothstep(8, 2, p.z).mul(smoothstep(-44, -38, p.z))
  const inRows = smoothstep(38, 44, p.z)
    .mul(smoothstep(235, 225, p.z))
    .mul(smoothstep(42, 34, abs(p.x)))
  const padMask = max(inFront, inRows.mul(0.65))
  const baseAsphalt = vec3(0.18, 0.195, 0.215).add(grain)
  const concretePad = vec3(0.32, 0.335, 0.35).add(grain.mul(0.9))
  let col = mix(baseAsphalt, concretePad, padMask)
    .mul(float(1).sub(seam.mul(0.28)))
    .mul(relief.albedoMod)

  const stripe = float(1)
    .sub(smoothstep(0.06, 0.14, abs(p.z.sub(6))))
    .mul(smoothstep(74, 68, abs(p.x.sub(10))))
  const zoneDiv1 = float(1)
    .sub(smoothstep(0.04, 0.11, abs(p.x.add(15))))
    .mul(smoothstep(5, 0, p.z))
    .mul(smoothstep(-40, -35, p.z))
  const zoneDiv2 = float(1)
    .sub(smoothstep(0.04, 0.11, abs(p.x.sub(34))))
    .mul(smoothstep(5, 0, p.z))
    .mul(smoothstep(-40, -35, p.z))
  const mark = max(stripe, max(zoneDiv1, zoneDiv2))
  col = mix(col, vec3(0.84, 0.64, 0.16), mark.mul(0.9))

  mat.colorNode = col
  mat.roughnessNode = specularAARoughnessNode(
    mix(float(0.86), float(0.76), padMask).add(seam.mul(0.08)).add(relief.roughnessMod).clamp(0.15, 0.98),
    0.32
  )
  mat.normalNode = perturbNormal(relief.bumpHeight, mix(float(0.018), float(0.012), padMask))
  applyMaterialStatesTo(
    mat,
    { wetness: weather.wetness, snow: weather.snow, burn: weather.burn, damage: weather.damage },
    { look }
  )
  const ground = new THREE.Mesh(geo, mat)
  ground.receiveShadow = true
  return ground
}

/** Shared plinth base + brass trim ring materials for scale-model exhibits. */
export function createPlinthMaterials(): {
  plinthMat: THREE.MeshStandardNodeMaterial
  plinthTrimMat: THREE.MeshStandardNodeMaterial
} {
  const plinthRelief = worldMicroReliefNode({
    macroScale: 0.4,
    grainScale: 7.5,
    albedoContrast: 0.08,
    roughnessContrast: 0.08,
    fadeStart: 14,
    fadeEnd: 120
  })
  const plinthBase = new THREE.Color('#24272c')
  const plinthMat = new THREE.MeshStandardNodeMaterial({ color: '#24272c', roughness: 0.68, metalness: 0.15 })
  plinthMat.colorNode = vec3(plinthBase.r, plinthBase.g, plinthBase.b).mul(plinthRelief.albedoMod)
  plinthMat.roughnessNode = clamp(float(0.68).add(plinthRelief.roughnessMod), 0.25, 0.95)
  applyContactAO(plinthMat, {
    height: 0.18,
    strength: 0.4,
    creviceStrength: 0.22,
    baseY: 0,
    space: 'world',
    floor: 0.45
  })
  const plinthTrimMat = new THREE.MeshStandardNodeMaterial({ color: '#c49a2c', roughness: 0.5, metalness: 0.2 })
  return { plinthMat, plinthTrimMat }
}

/** Excludes the studio tarmac, road-train junction loop, tilled tractor field, and smoke test pad from background foliage. */
export function isGallerySurfaceExcluded(x: number, z: number, isTall = false): boolean {
  const pad = isTall ? 14 : 3.5
  if (x >= -330 - pad && x <= 350 + pad && z >= -180 - pad && z <= 440 + pad) return true
  if (
    x >= JUNCTION.min[0] - 12 - pad &&
    x <= JUNCTION.min[0] + JUNCTION.size[0] + 12 + pad &&
    z >= JUNCTION.min[1] - 12 - pad &&
    z <= JUNCTION.min[1] + JUNCTION.size[1] + 12 + pad
  )
    return true
  if (
    x >= FIELD.center[0] - 42 - pad &&
    x <= FIELD.center[0] + 42 + pad &&
    z >= FIELD.center[2] - 50 - pad &&
    z <= FIELD.center[2] + 50 + pad
  )
    return true
  if (Math.hypot(x - SMOKE.center[0], z - SMOKE.center[2]) < 95 + pad) return true
  return false
}
