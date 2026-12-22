import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Frustum, type InstancedMesh, Matrix4, type Mesh, PerspectiveCamera, Sphere } from 'three/webgpu'
import { World, isPlausible } from 'threejs-biomes'
import { FINISH, MeshBuilder, paint, rgb, type MeshData } from '../src/mesh.ts'
import { CAR_GLASS, CLEAR_GLASS, GLASS, HEAD_LENS, TAIL_LENS } from '../src/kit.ts'
import { createVehicleMaterial, createVehicleUniforms } from '../src/material.ts'
import {
  buildVehicle,
  defaultParams,
  VEHICLE_TYPES,
  VEHICLE_KINDS,
  type VehicleModel,
  type VehicleParams,
  type VehicleParamsOf,
  type VehicleType
} from '../src/models.ts'
import { CAR_REFERENCES, LOOKALIKE_STYLES, type CarDimensions } from '../src/cars.ts'
import { FULL_SIZE_DIMENSIONS, pickupReference } from '../src/pickups.ts'
import { TRAFFIC_POOLS, Traffic, edgePool, laneAt, trafficGroups } from '../src/traffic.ts'
import { TRAILER_KINDS, TRUCK_LIMITS } from '../src/trucks.ts'
import { TRACTOR_FAMILIES, TRACTOR_IMPLEMENTS, WheelInteractors, fieldRoute, wheelFootprints } from '../src/tractor.ts'
import {
  DEFAULT_EXHAUST,
  VehicleExhaust,
  condensation,
  createExhaustBuffers,
  createExhaustState,
  exhaustSources,
  type ExhaustSettings
} from '../src/exhaust.ts'
import { DEFAULT_VEHICLE, Fleet, type VehicleSettingsOf } from '../src/fleet.ts'
import { MOTION_STRIDE, SOURCE_STRIDE, spawnRate } from 'threejs-particles'
import { Path, RoadNavigator, circlePoints, type RoadNetwork } from '../src/paths.ts'
import {
  DEFAULT_FLEET,
  FleetSim,
  groupVehicleCount,
  rocketAt,
  type FleetGroup,
  type FleetGroupOf,
  type FleetSettings
} from '../src/sim.ts'
import { planRoute, vehicleAssets, VEHICLE_PLACEMENT } from '../src/placement.ts'

const settings = (groups: FleetGroup[], extra: Partial<FleetSettings> = {}): FleetSettings => ({
  ...structuredClone(DEFAULT_FLEET),
  groups,
  ...extra
})

function checkMesh(m: MeshData, label: string) {
  const nv = m.position.length / 3
  assert.ok(nv > 0, `${label}: empty`)
  for (const v of m.position) assert.ok(Number.isFinite(v), `${label}: non-finite position`)
  for (let i = 0; i < nv; i++)
    assert.ok(
      Math.abs(Math.hypot(m.normal[i * 3], m.normal[i * 3 + 1], m.normal[i * 3 + 2]) - 1) < 1e-4,
      `${label}: normal not unit`
    )
  for (const i of m.index) assert.ok(i < nv, `${label}: index out of range`)
  assert.equal(m.color.length, nv * 3)
  assert.equal(m.style.length, nv * 3)
}

// Expected size ranges (x width, y height, z length) in metres, loose enough for seeded variety.
const SIZES: Record<VehicleType, [number, number][]> = {
  car: [
    [1.5, 2.8],
    [1.2, 3.4],
    [3.4, 12.5]
  ],
  bicycle: [
    [0.3, 0.7],
    [1.0, 2.0],
    [1.4, 2.0]
  ],
  train: [
    [2.8, 3.4],
    [3.8, 5],
    [16, 22]
  ],
  pickup: [
    [1.7, 2.6],
    [1.4, 2.4],
    [4.8, 6.6]
  ],
  truck: [
    [2.4, 3.4],
    [3, TRUCK_LIMITS.height],
    [5.5, 10]
  ],
  tractor: [
    [2.3, 3.6],
    [2.6, 3.6],
    [4.2, 7.5]
  ],
  'fishing-boat': [
    [3, 14],
    [5, 14],
    [10, 16]
  ],
  'cruise-liner': [
    [20, 32],
    [35, 60],
    [180, 220]
  ],
  speedboat: [
    [2, 3],
    [1.5, 3],
    [6.5, 8.5]
  ],
  hovercraft: [
    [7, 11],
    [4, 7],
    [18, 22]
  ],
  'aircraft-carrier': [
    [50, 80],
    [40, 70],
    [280, 320]
  ],
  airplane: [
    [30, 40],
    [7, 12],
    [34, 42]
  ],
  'fighter-jet': [
    [7, 12],
    [3, 6],
    [14, 19]
  ],
  rocket: [
    [3, 30],
    [55, 75],
    [3, 30]
  ]
}

test('every vehicle: valid geometry with sane bounds', () => {
  for (const type of VEHICLE_TYPES)
    for (const seed of [1, 2, 3]) {
      const m = buildVehicle(type, {}, seed)
      for (const part of m.parts) checkMesh(part.mesh, `${type}/${part.name}`)
      SIZES[type].forEach(([lo, hi], k) =>
        assert.ok(
          m.size[k] >= lo && m.size[k] <= hi,
          `${type} seed ${seed}: size[${k}] = ${m.size[k].toFixed(2)} not in ${lo}…${hi}`
        )
      )
      assert.ok(m.palette.every((c) => /^#[0-9a-f]{6}$/i.test(c)))
    }
  // Every style of car and train car.
  for (const style of ['sedan', 'hatchback', 'suv', 'truck', 'van', 'bus'])
    assert.equal(buildVehicle('car', { style }).style, style)
  for (const freight of ['boxcar', 'tank', 'hopper', 'container'])
    assert.equal(buildVehicle('train', { car: 'freight', freight }).style, freight)
  assert.equal(buildVehicle('train', { car: 'passenger' }).style, 'passenger')
  assert.equal(buildVehicle('airplane', { style: 'light' }).parts[1].name, 'propeller')
  assert.equal(buildVehicle('rocket', { stages: 3 }).stages, 3)
})

test('builder primitives face outwards', () => {
  const b = new MeshBuilder()
  const p = paint('#808080')
  b.box([0, 0, 0], [2, 1, 3], p, [0.7, 0.8], 0.2)
  b.cylinder('x', [0, 0, 0], 1, 2, p, 9, 0.5)
  b.cylinder('y', [0, 0, 0], 1, 2, p, 7)
  b.ellipsoid([0, 0, 0], [1, 2, 3], p, 8, 5)
  b.loft(
    [
      { z: -2, w: 1, top: 1, bottom: -1, round: 0.3, keel: 0.5 },
      { z: 2, w: 0.6, top: 1.2, bottom: -0.5, round: 0.8 }
    ],
    p,
    10
  )
  const m = b.build()
  for (let i = 0; i < m.index.length; i += 3) {
    const [a, c, d] = [m.index[i], m.index[i + 1], m.index[i + 2]]
    const cx = (m.position[a * 3] + m.position[c * 3] + m.position[d * 3]) / 3
    const cy = (m.position[a * 3 + 1] + m.position[c * 3 + 1] + m.position[d * 3 + 1]) / 3
    const cz = (m.position[a * 3 + 2] + m.position[c * 3 + 2] + m.position[d * 3 + 2]) / 3
    // Every primitive is centred on the origin and convex, so outward means away from it (loft: from its axis).
    const dot = m.normal[a * 3] * cx + m.normal[a * 3 + 1] * cy + m.normal[a * 3 + 2] * cz
    assert.ok(dot > -1e-6, `face ${i / 3} points inwards`)
    // Winding agrees with the normal (front faces are counter-clockwise).
    const ux = m.position[c * 3] - m.position[a * 3],
      uy = m.position[c * 3 + 1] - m.position[a * 3 + 1],
      uz = m.position[c * 3 + 2] - m.position[a * 3 + 2]
    const vx = m.position[d * 3] - m.position[a * 3],
      vy = m.position[d * 3 + 1] - m.position[a * 3 + 1],
      vz = m.position[d * 3 + 2] - m.position[a * 3 + 2]
    const w =
      (uy * vz - uz * vy) * m.normal[a * 3] +
      (uz * vx - ux * vz) * m.normal[a * 3 + 1] +
      (ux * vy - uy * vx) * m.normal[a * 3 + 2]
    assert.ok(w >= -1e-9, `face ${i / 3} wound against its normal`)
  }
})

test('deterministic: same seed same meshes and motion, other seed differs', () => {
  for (const type of ['car', 'fishing-boat', 'fighter-jet'] as VehicleType[]) {
    assert.deepEqual(buildVehicle(type, {}, 5).parts[0].mesh.position, buildVehicle(type, {}, 5).parts[0].mesh.position)
    assert.notDeepEqual(
      buildVehicle(type, {}, 5).parts[0].mesh.position,
      buildVehicle(type, {}, 6).parts[0].mesh.position
    )
  }
  const groups: FleetGroup[] = [{ type: 'car', count: 12, route: { kind: 'circle', center: [0, 0, 0], radius: 50 } }]
  const run = (seed: number) => {
    const sim = new FleetSim(settings(groups, { seed }))
    for (let i = 0; i < 30; i++) sim.step(1 / 30)
    return [...sim.pose]
  }
  assert.deepEqual(run(3), run(3))
  assert.notDeepEqual(run(3), run(4))
})

test('paths: arc length, positions on the curve, ping-pong', () => {
  const circle = new Path(circlePoints([10, 2, -5], 40, 128), true, 1)
  assert.ok(Math.abs(circle.length - 2 * Math.PI * 40) / (2 * Math.PI * 40) < 0.002)
  for (let s = 0; s < 600; s += 37) {
    const p = circle.sample(s)
    assert.ok(Math.abs(Math.hypot(p.x - 10, p.z + 5) - 40) < 0.1)
    assert.equal(p.y, 2)
    assert.ok(Math.abs(Math.hypot(p.tx, p.ty, p.tz) - 1) < 1e-9)
    assert.ok(Math.abs(p.tx * (p.x - 10) + p.tz * (p.z + 5)) / 40 < 0.03, 'tangent along the circle')
  }
  const line = new Path(
    [
      [0, 0, 0],
      [100, 0, 0]
    ],
    false,
    1
  )
  assert.equal(line.length, 100)
  assert.equal(line.sample(30).x, 30)
  const back = line.sample(130)
  assert.equal(back.x, 70)
  assert.equal(back.tx, -1)
  const spline = new Path(
    [
      [0, 0, 0],
      [50, 0, 0],
      [50, 0, 50],
      [0, 0, 50]
    ],
    true,
    8
  )
  assert.ok(spline.length > 150 && spline.length < 250)
})

// A 4×4 street grid, 60 m blocks, plus a dead end.
function grid(): RoadNetwork {
  const nodes: { x: number; y: number; z: number; edges: number[] }[] = []
  const edges: { a: number; b: number; width: number }[] = []
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) nodes.push({ x: i * 60, y: NaN, z: j * 60, edges: [] })
  const link = (a: number, b: number) => {
    edges.push({ a, b, width: 8 })
    nodes[a].edges.push(edges.length - 1)
    nodes[b].edges.push(edges.length - 1)
  }
  for (let j = 0; j < 4; j++)
    for (let i = 0; i < 4; i++) {
      if (i < 3) link(j * 4 + i, j * 4 + i + 1)
      if (j < 3) link(j * 4 + i, (j + 1) * 4 + i)
    }
  nodes.push({ x: -50, y: NaN, z: 0, edges: [] })
  link(0, 16)
  return { nodes, edges }
}

function distToEdge(net: RoadNetwork, x: number, z: number): number {
  let best = Infinity
  for (const e of net.edges) {
    const a = net.nodes[e.a],
      b = net.nodes[e.b]
    const dx = b.x - a.x,
      dz = b.z - a.z,
      l2 = dx * dx + dz * dz
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / l2))
    best = Math.min(best, Math.hypot(x - a.x - dx * t, z - a.z - dz * t))
  }
  return best
}

test('road navigator: stays in lane on the graph, turns at junctions, deterministic', () => {
  const net = grid()
  const nav = new RoadNavigator(net, 20, 7)
  nav.height = () => 3
  for (let i = 0; i < 20; i++) assert.ok(nav.place(i))
  const seen = new Set<number>()
  let prev: number[] = []
  for (let step = 0; step < 600; step++) {
    const now: number[] = []
    for (let i = 0; i < 20; i++) {
      nav.advance(i, 0.5)
      const p = nav.pose(i)
      seen.add(nav.edge[i])
      assert.ok(Number.isFinite(p.x) && Number.isFinite(p.z) && Number.isFinite(p.yaw))
      assert.equal(p.y, 3)
      // Lane centre (width/4 = 2 m off the centreline), corners cut by at most the corner radius.
      assert.ok(distToEdge(net, p.x, p.z) < 2 + 0.01 + nav.maxCorner * 0.3, `vehicle ${i} left the road`)
      now.push(p.x, p.z)
    }
    // Continuous motion: no teleports (except the lane swap of a dead-end U-turn).
    if (prev.length)
      for (let i = 0; i < 20; i++)
        assert.ok(Math.hypot(now[i * 2] - prev[i * 2], now[i * 2 + 1] - prev[i * 2 + 1]) < 4.5)
    prev = now
  }
  assert.ok(seen.size > 12, `only ${seen.size} edges visited`)
  // Right-hand traffic: heading +x with y up, the right-hand side is +z.
  const one = new RoadNavigator(
    {
      nodes: [
        { x: 0, y: 0, z: 0, edges: [0] },
        { x: 100, y: 0, z: 0, edges: [0] }
      ],
      edges: [{ a: 0, b: 1, width: 8 }]
    },
    1,
    1
  )
  one.edge[0] = 0
  one.from[0] = 0
  one.u[0] = 50
  one.next[0] = 0
  assert.equal(one.pose(0).z, 2)
  one.leftHand = true
  assert.equal(one.pose(0).z, -2)
  // Same seed, same walk.
  const a = new RoadNavigator(net, 3, 9),
    b = new RoadNavigator(net, 3, 9)
  for (let i = 0; i < 3; i++) {
    a.place(i)
    b.place(i)
  }
  for (let s = 0; s < 200; s++)
    for (let i = 0; i < 3; i++) {
      a.advance(i, 1.3)
      b.advance(i, 1.3)
    }
  assert.deepEqual([...a.edge, ...a.u], [...b.edge, ...b.u])
})

test('fleet on roads: cars follow the graph', () => {
  const net = grid()
  const sim = new FleetSim(settings([{ type: 'car', count: 30, route: { kind: 'roads' } }]), net)
  for (let i = 0; i < 120; i++) sim.step(1 / 20)
  for (let v = 0; v < sim.count; v++) assert.ok(distToEdge(net, sim.pose[v * 8], sim.pose[v * 8 + 2]) < 4.5)
  assert.ok([...sim.travel].every((d) => d > 20))
})

test('trains: wagons follow the locomotive along the rails', () => {
  const rail = circlePoints([0, 0, 0], 300, 64)
  const g: FleetGroup = {
    type: 'train',
    count: 1,
    params: { wagons: 6, cargo: 'mixed' },
    route: { kind: 'path', points: rail }
  }
  assert.equal(groupVehicleCount(g), 7)
  const sim = new FleetSim(settings([g]))
  for (let i = 0; i < 60; i++) sim.step(1 / 10)
  assert.equal(sim.count, 7)
  assert.equal(sim.models[sim.model[0]].style, 'locomotive')
  for (let v = 1; v < 7; v++) {
    const gap = Math.hypot(sim.pose[v * 8] - sim.pose[v * 8 - 8], sim.pose[v * 8 + 2] - sim.pose[v * 8 - 6])
    const expected = sim.models[sim.model[v]].size[2] / 2 + sim.models[sim.model[v - 1]].size[2] / 2 + 0.8
    assert.ok(Math.abs(gap - expected) < 1, `wagon ${v}: gap ${gap.toFixed(2)} vs ${expected.toFixed(2)}`)
    assert.ok(Math.abs(Math.hypot(sim.pose[v * 8], sim.pose[v * 8 + 2]) - 300) < 1, 'on the rails')
    assert.equal(sim.speed[v], sim.speed[0])
  }
})

test('rockets: gravity turn, stage separation, falling stages', () => {
  const f = { accel: 9, turn: 5000 }
  let prev = rocketAt(0, f)
  assert.equal(prev.altitude, 0)
  for (let t = 1; t < 120; t++) {
    const s = rocketAt(t, f)
    assert.ok(
      s.altitude > prev.altitude && s.downrange >= prev.downrange && s.tilt >= prev.tilt && s.tilt < Math.PI / 2
    )
    prev = s
  }
  const sim = new FleetSim(
    settings(
      [
        {
          type: 'rocket',
          count: 1,
          params: { stages: 3 },
          route: { kind: 'pad', position: [0, 5, 0], period: 200, countdown: 10 }
        }
      ],
      { rocket: { accel: 9, turn: 5000, separation: [30, 60], fallTime: 40 } }
    )
  )
  sim.step(5)
  assert.ok(sim.flightTime[0] < 0 && sim.pose[1] === 5, 'on the pad during the countdown')
  sim.step(10) // t = 5 s
  assert.ok(sim.pose[1] > 5 && sim.activeStage(0) === 0)
  sim.step(30) // t = 35 s
  assert.equal(sim.activeStage(0), 1)
  const out = { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0, hidden: false }
  assert.equal(sim.stageState(0, 1, out), null)
  sim.step(25) // t = 60 s: stage 0 past the top of its arc
  const y1 = sim.stageState(0, 0, out)!.y
  sim.step(5) // t = 65 s: stage 1 gone too
  assert.equal(sim.activeStage(0), 2)
  const y2 = sim.stageState(0, 0, out)!.y
  assert.ok(y2 < y1, 'spent stage falls')
  assert.ok(sim.pose[1] > y2 + 5000, 'rocket climbs away from it')
  // Pad stays put.
  assert.deepEqual([...sim.anchor.subarray(0, 3)], [0, 5, 0])
})

test('boats bob on waves; planes bank; jets park on the carrier', () => {
  const sim = new FleetSim(
    settings(
      [
        { type: 'aircraft-carrier', count: 1, route: { kind: 'circle', center: [0, 0, 0], radius: 2000 } },
        { type: 'fishing-boat', count: 2, route: { kind: 'circle', center: [0, 0, 0], radius: 300 } },
        { type: 'airplane', count: 1, route: { kind: 'circle', center: [0, 500, 0], radius: 1500 } },
        { type: 'fighter-jet', count: 4, route: { kind: 'host', group: 0 } }
      ],
      {
        waves: {
          count: 8,
          seed: 2,
          amplitude: 1.2,
          wavelength: [4, 60],
          direction: [1, 0.3],
          spread: 0.5,
          choppiness: 0.6,
          speed: 1
        }
      }
    )
  )
  const ys: number[] = []
  for (let i = 0; i < 80; i++) {
    sim.step(1 / 10)
    ys.push(sim.pose[1 * 8 + 1])
    const roll = sim.pose[1 * 8 + 5]
    assert.ok(Math.abs(roll) < 0.6, 'boat roll stays sane')
  }
  assert.ok(Math.max(...ys) - Math.min(...ys) > 0.2, 'boat heaves')
  // Counter-clockwise circle seen from above (+y) turns left: the plane banks into the turn.
  const plane = 3,
    roll = sim.pose[plane * 8 + 5]
  assert.ok(Math.abs(roll) > 0.02 && Math.abs(roll) < 1.2, `plane bank ${roll}`)
  const carrier = sim.models[sim.model[0]]
  const deck = sim.pose[1] + carrier.hosts[0].position[1]
  for (let v = 4; v < 8; v++) {
    const d = Math.hypot(sim.pose[v * 8] - sim.pose[0], sim.pose[v * 8 + 2] - sim.pose[2])
    assert.ok(d < carrier.size[2] / 2, 'jet on the carrier')
    assert.ok(Math.abs(sim.pose[v * 8 + 1] - deck) < 4, 'jet on the deck')
  }
})

test('weather exposure: rain wets, snow sheds at speed, fire burns and stops', () => {
  const sim = new FleetSim(
    settings(
      [
        { type: 'car', count: 2, speed: [0, 0], route: { kind: 'static', position: [0, 0, 0] } },
        { type: 'car', count: 2, speed: [25, 25], route: { kind: 'circle', center: [0, 0, 0], radius: 200 } }
      ],
      { exposure: { ...DEFAULT_FLEET.exposure, rain: 1, snowfall: 1 } }
    )
  )
  for (let i = 0; i < 100; i++) sim.step(0.5)
  const st = sim.states
  assert.ok(st.value(0, 'wetness') > 0.9, 'parked car soaked')
  assert.ok(st.value(0, 'snow') > 0.5, 'parked car snowy')
  assert.ok(st.value(2, 'snow') < 0.05, 'fast car sheds snow')
  // A wildfire under the moving cars.
  const env = { fire: { heatAt: () => 1 } }
  for (let i = 0; i < 60; i++) sim.step(0.5, env)
  assert.ok(sim.heat[2] > 0 && st.value(2, 'burn') > 0.3 && st.value(2, 'damage') > 0.3)
  assert.ok(sim.speed[2] < 1, 'burning car stopped')
})

test('placement: plausible routes for boats, planes, roads and pads', () => {
  const world = new World({ seed: 1 })
  const frame = world.frame
  const plausible = (x: number, z: number, rule: Parameters<typeof isPlausible>[4]) =>
    isPlausible(world, frame, x, z, rule, 2)
  const boat = planRoute('speedboat', world, frame, {
    center: [-8250, -8300],
    radius: 300,
    seed: 3,
    points: 8,
    plausible
  })
  assert.ok(boat && boat.kind === 'path', 'found a loop on the water')
  if (boat?.kind === 'path')
    for (const [x, , z] of boat.points) assert.ok(isPlausible(world, frame, x, z, VEHICLE_PLACEMENT.speedboat, 2))
  const air = planRoute('airplane', world, frame, { center: [0, 0], radius: 2000, seed: 1, points: 8 })
  assert.ok(air && air.kind === 'path')
  if (air?.kind === 'path') for (const [x, y, z] of air.points) assert.ok(y - frame.height(x, z) >= 300)
  const car = planRoute('car', world, frame, { center: [0, 0], radius: 150, seed: 2, points: 8, attempts: 12 })
  if (car?.kind === 'path')
    for (const [x, y, z] of car.points) {
      assert.ok(isPlausible(world, frame, x, z, VEHICLE_PLACEMENT.car, 2))
      assert.ok(Math.abs(y - frame.height(x, z)) < 0.2)
    }
  // Every rule is a valid threejs-biomes PlacementRule (re-exported by threejs-worldgen).
  for (const type of VEHICLE_TYPES)
    assert.equal(typeof isPlausible(world, frame, 0, 0, VEHICLE_PLACEMENT[type]), 'boolean')
})

test('assets: one AssetDef per type, defaults in range', () => {
  const defs = vehicleAssets()
  assert.equal(defs.length, VEHICLE_TYPES.length)
  assert.equal(new Set(defs.map((d) => d.id)).size, defs.length)
  for (const d of defs) {
    assert.equal(d.category, 'vehicle')
    assert.ok(d.id.startsWith('vehicles/') && d.tags.length > 2)
    for (const [k, p] of Object.entries(d.params)) {
      if (p.type === 'number') assert.ok(p.default >= p.min && p.default <= p.max, `${d.id}.${k}`)
      if (p.type === 'choice') assert.ok(p.options.includes(p.default), `${d.id}.${k}`)
    }
    assert.deepEqual(Object.keys(d.params), Object.keys(VEHICLE_KINDS[d.id.slice(9) as VehicleType].params))
  }
})

/**
 * Overall size of a model as published figures measure it: length and height of the whole vehicle,
 * body width without mirrors (widest body point below 60 % of the height, where mirrors never are) and
 * the wheelbase.
 */
function measure(m: VehicleModel): CarDimensions {
  const b = m.parts[0].mesh
  let w = 0
  for (let i = 0; i < b.position.length; i += 3)
    if (b.position[i + 1] < 0.6 * m.size[1]) w = Math.max(w, Math.abs(b.position[i]))
  return { length: m.size[2], width: 2 * w, height: m.size[1], wheelBase: m.wheelBase }
}

function within(label: string, got: CarDimensions, ref: CarDimensions, tol = 0.05) {
  for (const k of ['length', 'width', 'height', 'wheelBase'] as const) {
    assert.ok(
      Math.abs(got[k] / ref[k] - 1) <= tol,
      `${label} ${k}: ${got[k].toFixed(3)} vs ${ref[k]} (${((got[k] / ref[k] - 1) * 100).toFixed(1)} %)`
    )
  }
}

test('car lookalikes: within 5 % of the reference cars, distinct, deterministic, smooth', () => {
  const sizes = new Set<string>()
  for (const style of LOOKALIKE_STYLES)
    for (const seed of [1, 7]) {
      const m = buildVehicle('car', { style }, seed)
      assert.equal(m.style, style)
      for (const part of m.parts) checkMesh(part.mesh, `${style}/${part.name}`)
      within(style, measure(m), CAR_REFERENCES[style])
      sizes.add(m.size.map((v) => v.toFixed(2)).join())
      // Wheels: four, two of them steered, spinning with distance.
      const wheels = m.parts.find((p) => p.name === 'wheel')!
      assert.equal(wheels.mounts.length, 4)
      assert.equal(wheels.mounts.filter((t) => t.steer).length, 2)
      // Same seed, same car (geometry, colours and trims).
      const again = buildVehicle('car', { style }, seed)
      m.parts.forEach((p, i) => {
        assert.deepEqual(p.mesh.position, again.parts[i].mesh.position)
        assert.deepEqual(p.mesh.color, again.parts[i].mesh.color)
      })
      // Smooth bodywork: most body vertices share their position with others whose normals nearly agree.
      const b = m.parts[0].mesh,
        seen = new Map<string, number[]>()
      for (let i = 0; i < b.position.length / 3; i++) {
        const key = [0, 1, 2].map((k) => b.position[i * 3 + k].toFixed(4)).join()
        const list = seen.get(key) ?? []
        list.push(i)
        seen.set(key, list)
      }
      let shared = 0,
        smooth = 0
      for (const list of seen.values())
        for (let a = 1; a < list.length; a++) {
          shared++
          const i = list[0],
            j = list[a]
          if (
            b.normal[i * 3] * b.normal[j * 3] +
              b.normal[i * 3 + 1] * b.normal[j * 3 + 1] +
              b.normal[i * 3 + 2] * b.normal[j * 3 + 2] >
            0.999
          )
            smooth++
        }
      assert.ok(smooth / shared > 0.6, `${style}: only ${((smooth / shared) * 100).toFixed(0)} % smooth vertices`)
    }
  assert.equal(sizes.size, LOOKALIKE_STYLES.length, 'every style has its own proportions')
  // Seeded colours and trims: the palette is the style's own, and seeds pick different trims.
  const trims = new Set(
    Array.from({ length: 6 }, (_, s) =>
      buildVehicle('car', { style: 'compact' }, s + 1)
        .parts[1].mesh.color.slice(-3)
        .join()
    )
  )
  assert.ok(trims.size > 1, 'seeded wheel trims')
  // In the asset parameters (and so the mixed traffic pool) and with exhaust vents, except the electric saloon.
  for (const style of LOOKALIKE_STYLES) {
    assert.ok((VEHICLE_KINDS.car.params.style as { options: string[] }).options.includes(style))
    const vents = buildVehicle('car', { style }).vents
    if (style === 'electricSaloon') assert.equal(vents.length, 0)
    else assert.ok(vents.length > 0 && vents.every((v) => v.kind === 'tailpipe' && v.position[2] < 0), style)
  }
})

test('pickups: full-size cabs and beds, utes and the angular one match their references', () => {
  const variants: Record<string, string | number | boolean>[] = []
  for (const key of Object.keys(FULL_SIZE_DIMENSIONS)) {
    const [cab, bed] = key.split('/')
    variants.push({ style: 'fullSize', cab, bed })
  }
  variants.push({ style: 'ute', ute: 'coupe' }, { style: 'ute', ute: 'tray' }, { style: 'angular' })
  for (const params of variants) {
    const m = buildVehicle('pickup', params, 3)
    for (const part of m.parts) checkMesh(part.mesh, `pickup ${JSON.stringify(params)}`)
    within(`pickup ${JSON.stringify(params)}`, measure(m), pickupReference({ ...params, ute: params.ute ?? 'coupe' }))
    assert.deepEqual(
      m.parts[0].mesh.position,
      buildVehicle('pickup', params, 3).parts[0].mesh.position,
      'deterministic'
    )
    if (params.style === 'angular') assert.equal(m.vents.length, 0, 'electric: no exhaust')
    else assert.ok(m.vents.length > 0 && m.vents.every((v) => v.kind === 'tailpipe'))
  }
  // Longer cabs and beds are longer; a lift raises it; a hitch reaches behind the bumper; a load adds to the bed.
  const len = (p: Record<string, string | number | boolean>) => buildVehicle('pickup', { style: 'fullSize', ...p }).size
  assert.ok(len({ cab: 'crew', bed: 'long' })[2] > len({ cab: 'crew', bed: 'short' })[2])
  assert.ok(len({ cab: 'regular', bed: 'short' })[2] < len({ cab: 'crew', bed: 'short' })[2])
  assert.ok(len({ lift: 0.25 })[1] > len({})[1] + 0.2)
  assert.ok(len({ hitch: true })[2] > len({})[2] + 0.1)
  const verts = (p: Record<string, string | number | boolean>) =>
    buildVehicle('pickup', { style: 'fullSize', ...p }).parts[0].mesh.position.length
  for (const load of ['crates', 'hay', 'gravel']) assert.ok(verts({ load }) > verts({}), load)
  // The angular body is brushed stainless unless painted.
  const finish = (m: VehicleModel, f: number) => {
    const st = m.parts[0].mesh.style
    let n = 0
    for (let i = 2; i < st.length; i += 3) if (st[i] === f) n++
    return n / (st.length / 3)
  }
  assert.ok(finish(buildVehicle('pickup', { style: 'angular' }), 3) > 0.5, 'brushed steel')
  assert.equal(finish(buildVehicle('pickup', { style: 'angular', painted: true }), 3), 0)
  // The car style `truck` is now a full-size pickup body.
  assert.ok(buildVehicle('car', { style: 'truck' }).size[2] > 5.5)
})

test('traffic pools: counts add up, deterministic, pickups weigh into rural and dirt roads', () => {
  const route = { kind: 'roads' } as const
  for (const pool of Object.keys(TRAFFIC_POOLS) as (keyof typeof TRAFFIC_POOLS)[])
    for (const n of [0, 1, 7, 100]) {
      const groups = trafficGroups(pool, n, route)
      assert.equal(
        groups.reduce((a, g) => a + g.count, 0),
        n
      )
      assert.deepEqual(groups, trafficGroups(pool, n, route))
    }
  const share = (pool: keyof typeof TRAFFIC_POOLS) =>
    trafficGroups(pool, 1000, route)
      .filter((g) => g.type === 'pickup')
      .reduce((a, g) => a + g.count, 0) / 1000
  assert.ok(share('rural') > 2 * share('urban') && share('dirtRoad') > share('rural'))
  // Every entry builds.
  for (const pool of Object.values(TRAFFIC_POOLS))
    for (const e of pool) assert.ok(buildVehicle(e.type, e.params, 1).parts.length > 0)
})

test('trucks: every cab and trailer within road-legal sizes, rigs couple up, deterministic', () => {
  // Width of everything below `below` metres (wheels at their mounts, mirrors left out above it) and the height.
  const span = (m: VehicleModel, below = Infinity) => {
    let w = 0
    for (const part of m.parts)
      for (const mt of part.mounts) {
        const pos = part.mesh.position
        for (let i = 0; i < pos.length; i += 3)
          if (mt.position[1] + pos[i + 1] <= below) w = Math.max(w, Math.abs(mt.position[0]) + Math.abs(pos[i]))
      }
    return { width: 2 * w, height: m.size[1] }
  }
  for (const cab of ['conventional', 'cabOver'])
    for (const sleeper of [true, false])
      for (const body of ['tractor', 'rigid'])
        for (const axles of [2, 3, 4])
          for (const stacks of [true, false]) {
            const params = { cab, sleeper, body, axles, stacks }
            const m = buildVehicle('truck', params, 5)
            for (const part of m.parts) checkMesh(part.mesh, `truck ${JSON.stringify(params)}`)
            // Mirrors stick out past the legal width (as they may); everything below them stays inside it.
            assert.ok(
              span(m, 1.95).width <= TRUCK_LIMITS.width + 1e-6,
              `${JSON.stringify(params)} width ${span(m, 1.95).width}`
            )
            assert.ok(m.size[1] <= TRUCK_LIMITS.height, `${JSON.stringify(params)} height ${m.size[1]}`)
            assert.ok(
              m.size[2] > 5.5 && m.size[2] < (body === 'rigid' ? 12 : 9.5),
              `${JSON.stringify(params)} length ${m.size[2]}`
            )
            assert.equal(m.vents.length, stacks ? 2 : 1)
            assert.ok(m.vents.every((v) => v.kind === 'stack'))
            if (body === 'tractor')
              assert.ok(m.hitch?.coupling !== undefined && m.hitch.coupling < 0, 'fifth wheel behind the cab')
            // Wheels: steer axle(s) single, the rest duals, all spinning with distance.
            const wheels = m.parts
              .filter((p) => p.name === 'wheel' || p.name === 'dual')
              .reduce((a, p) => a + p.mounts.length, 0)
            assert.equal(
              wheels,
              axles === 4 && body === 'rigid' ? 2 * 4 : 2 * Math.min(axles, body === 'rigid' ? 3 : 4)
            )
          }
  for (const trailer of TRAILER_KINDS)
    for (const trailers of [1, 2, 3])
      for (let slot = 0; slot < trailers; slot++) {
        const params = { piece: 'trailer', trailer, trailers, slot, load: 'mixed' }
        const m = buildVehicle('truck', params, 9)
        for (const part of m.parts) checkMesh(part.mesh, `trailer ${JSON.stringify(params)}`)
        const s = span(m)
        assert.ok(
          s.width <= TRUCK_LIMITS.width + 1e-6 && s.height <= TRUCK_LIMITS.height && m.size[2] <= TRUCK_LIMITS.trailer,
          `${JSON.stringify(params)} ${s.width} ${s.height} ${m.size[2]}`
        )
        assert.ok(
          m.hitch &&
            m.hitch.kingpin !== undefined &&
            m.hitch.kingpin > 0 &&
            m.hitch.axle !== undefined &&
            m.hitch.axle < 0,
          'kingpin ahead, axles behind'
        )
        assert.equal(m.hitch?.coupling !== undefined, slot < trailers - 1, 'lead trailers carry the next fifth wheel')
        assert.equal(m.vents.length, 0)
        assert.deepEqual(m.parts[0].mesh.position, buildVehicle('truck', params, 9).parts[0].mesh.position)
      }
  // Flatbed loads differ; container trailers carry ISO boxes.
  const verts = (load: string) =>
    buildVehicle('truck', { piece: 'trailer', trailer: 'flatbed', trailers: 1, load } as VehicleParams, 1).parts[0].mesh
      .position.length
  assert.ok(verts('lumber') > verts('empty') && verts('pipes') > verts('empty') && verts('machinery') > verts('empty'))
  // A whole rig: one unit of tractor + trailers, within the longest road-train length.
  const g: FleetGroup = {
    type: 'truck',
    count: 1,
    params: { trailers: 3, trailer: 'mixed' },
    route: { kind: 'static', position: [0, 0, 0] }
  }
  assert.equal(groupVehicleCount(g), 4)
  assert.equal(groupVehicleCount({ ...g, params: { body: 'rigid', trailers: 3 } }), 1)
  const rig = new FleetSim(settings([g]))
  let front = -Infinity,
    back = Infinity
  for (let v = 0; v < rig.count; v++) {
    const m = rig.models[rig.model[v]],
      z = rig.pose[v * 8 + 2]
    front = Math.max(front, z + m.size[2] / 2)
    back = Math.min(back, z - m.size[2] / 2)
  }
  assert.ok(front - back < TRUCK_LIMITS.rig && front - back > 30, `rig length ${(front - back).toFixed(1)}`)
})

test('truck articulation: trailers stay coupled, follow the tractor and off-track inside on curves', () => {
  const g: FleetGroup = {
    type: 'truck',
    count: 1,
    params: { trailers: 3, trailer: 'box' },
    speed: [12, 12],
    route: { kind: 'circle', center: [0, 0, 0], radius: 40 }
  }
  const sim = new FleetSim(settings([g]))
  const world = (v: number, z: number) => [
    sim.pose[v * 8] + Math.sin(sim.pose[v * 8 + 3]) * z,
    sim.pose[v * 8 + 2] + Math.cos(sim.pose[v * 8 + 3]) * z
  ]
  for (let i = 0; i < 400; i++) {
    sim.step(1 / 30)
    for (let v = 1; v < sim.count; v++) {
      const prev = sim.models[sim.model[v - 1]],
        m = sim.models[sim.model[v]]
      const [cx, cz] = world(v - 1, prev.hitch!.coupling!),
        [kx, kz] = world(v, m.hitch!.kingpin!)
      assert.ok(Math.hypot(cx - kx, cz - kz) < 1e-3, `trailer ${v} uncoupled by ${Math.hypot(cx - kx, cz - kz)}`)
      assert.ok(Number.isFinite(sim.pose[v * 8 + 3]))
    }
  }
  // Steady turn: each trailer's axles run on a smaller circle than the hitch it follows.
  let last = Infinity
  for (let v = 1; v < sim.count; v++) {
    const m = sim.models[sim.model[v]],
      [ax, az] = world(v, m.hitch!.axle!),
      r = Math.hypot(ax, az)
    const prev = sim.models[sim.model[v - 1]],
      [hx, hz] = world(v - 1, prev.hitch!.coupling!)
    const rh = Math.hypot(hx, hz),
      len = m.hitch!.kingpin! - m.hitch!.axle!
    assert.ok(r < rh && r < last, `trailer ${v} cuts inside (${r.toFixed(2)} < ${rh.toFixed(2)})`)
    assert.ok(
      Math.abs(r - Math.sqrt(rh * rh - len * len)) < 0.5,
      `trailer ${v} at the tractrix radius (${r.toFixed(2)} vs ${Math.sqrt(rh * rh - len * len).toFixed(2)})`
    )
    last = r
  }
  // On a straight they line up again; same seed, same motion.
  const run = () => {
    const s = new FleetSim(
      settings([
        {
          ...g,
          route: {
            kind: 'path',
            points: [
              [0, 0, 0],
              [0, 0, 300],
              [200, 0, 300]
            ],
            closed: false
          }
        }
      ])
    )
    for (let i = 0; i < 300; i++) s.step(1 / 20)
    return [...s.pose]
  }
  assert.deepEqual(run(), run())
})

test('tractors: plausible wheels and track, implements, footprints that match the wheels, deterministic', () => {
  for (const cab of ['cab', 'rops'])
    for (const implement of TRACTOR_IMPLEMENTS)
      for (const family of ['green', 'red', 'blue', 'orange']) {
        const m = buildVehicle('tractor', { cab, implement, family }, 2)
        for (const part of m.parts) checkMesh(part.mesh, `tractor ${cab} ${implement}`)
        const rear = m.parts.find((p) => p.name === 'wheel')!,
          front = m.parts.find((p) => p.name === 'frontWheel')!
        const rR = rear.mesh.bounds[4],
          rF = front.mesh.bounds[4]
        // A mid-size row-crop tractor: 1.8–2.1 m rear tyres, front ones 70–85 % of that, a 1.5–2.3 m track.
        assert.ok(
          rR > 0.85 && rR < 1.06 && rF / rR > 0.65 && rF / rR < 0.9,
          `wheel radii ${rR.toFixed(2)} / ${rF.toFixed(2)}`
        )
        const track = 2 * Math.abs(rear.mounts[0].position[0])
        assert.ok(track > 1.5 && track < 2.3, `track ${track}`)
        assert.ok(m.wheelBase > 2.2 && m.wheelBase < 3.2)
        assert.ok(front.mounts.every((t) => t.steer) && rear.mounts.every((t) => !t.steer), 'front wheels steer')
        assert.equal(m.vents.length, 1)
        assert.equal(m.vents[0].kind, 'stack')
        assert.ok(m.vents[0].position[1] > 2.8, 'stack above the cab line')
        assert.ok(m.palette.every((c) => /^#[0-9a-f]{6}$/i.test(c)))
        assert.equal(m.hitch?.coupling !== undefined, implement === 'trailer')
        assert.deepEqual(
          m.parts[0].mesh.position,
          buildVehicle('tractor', { cab, implement, family }, 2).parts[0].mesh.position
        )
      }
  const plain = buildVehicle('tractor', { family: 'green' }).parts[0].mesh.position.length
  assert.ok(buildVehicle('tractor', { family: 'green', implement: 'plough' }).parts[0].mesh.position.length > plain)
  assert.ok(buildVehicle('tractor', { family: 'green', implement: 'seeder' }).parts[0].mesh.position.length > plain)
  // The trailer implement is a towed, articulated vehicle.
  const towing: FleetGroup = {
    type: 'tractor',
    count: 1,
    params: { implement: 'trailer' },
    route: fieldRoute([0, 0, 0], 4, 8, 50)
  }
  assert.equal(groupVehicleCount(towing), 2)
  const sim = new FleetSim(
    settings([
      towing,
      {
        type: 'tractor',
        count: 1,
        params: { family: 'red' },
        route: { kind: 'circle', center: [100, 0, 0], radius: 20 }
      }
    ])
  )
  for (let i = 0; i < 300; i++) sim.step(1 / 20)
  assert.equal(sim.models[sim.model[1]].style, 'trailer')
  // Footprints: one per wheel, at the wheels' ground contact, radius matching the tyre width.
  const v = 2,
    prints = wheelFootprints(sim, v),
    m = sim.models[sim.model[v]]
  assert.equal(prints.length, 4)
  const yaw = sim.pose[v * 8 + 3]
  const wheels = m.parts
    .filter((p) => p.name === 'wheel' || p.name === 'frontWheel')
    .flatMap((p) => p.mounts.map((mt) => ({ mt, width: p.mesh.bounds[3] - p.mesh.bounds[0] })))
  wheels.forEach(({ mt, width }, i) => {
    const x = sim.pose[v * 8] + Math.cos(yaw) * mt.position[0] + Math.sin(yaw) * mt.position[2]
    const z = sim.pose[v * 8 + 2] - Math.sin(yaw) * mt.position[0] + Math.cos(yaw) * mt.position[2]
    assert.ok(Math.hypot(prints[i].position[0] - x, prints[i].position[2] - z) < 1e-4, 'footprint under its wheel')
    assert.ok(Math.abs(prints[i].position[1] - sim.pose[v * 8 + 1]) < 1e-6, 'on the ground')
    assert.ok(
      prints[i].radius > width * 0.45 && prints[i].radius < width * 0.75,
      `radius ${prints[i].radius} for a ${width} m tyre`
    )
    assert.ok(prints[i].strength > 0 && prints[i].strength <= 1)
  })
  // The big rear tyres press hardest.
  assert.ok(prints[0].strength > prints[3].strength)
  // Field routes: closed, rows the given spacing apart.
  const route = fieldRoute([10, 0, 20], 6, 5, 40)
  assert.ok(route.kind === 'path' && route.closed && route.points.length > 12)
})

test('exhaust: emitters on every vent, none for electric vehicles, budget and distance respected', () => {
  const at = (x: number): FleetGroup['route'] => ({ kind: 'static', position: [x, 0, 0] })
  const groups: FleetGroup[] = [
    ...(['sedan', 'bus', ...LOOKALIKE_STYLES] as string[]).map(
      (style, i): FleetGroup => ({ type: 'car', count: 1, params: { style }, speed: [0, 0], route: at(i * 8) })
    ),
    ...(['fullSize', 'ute', 'angular'] as string[]).map(
      (style, i): FleetGroup => ({ type: 'pickup', count: 1, params: { style }, speed: [0, 0], route: at(100 + i * 8) })
    ),
    { type: 'truck', count: 1, params: { trailers: 1 }, speed: [0, 0], route: at(130) },
    { type: 'tractor', count: 1, speed: [0, 0], route: at(140) },
    ...(['steam', 'diesel', 'electric'] as string[]).map(
      (traction, i): FleetGroup => ({
        type: 'train',
        count: 1,
        params: { traction, wagons: 0 },
        speed: [0, 0],
        route: at(160 + i * 10)
      })
    )
  ]
  const sim = new FleetSim(settings(groups))
  const s: ExhaustSettings = {
    ...structuredClone(DEFAULT_EXHAUST),
    temperature: -5,
    humidity: 0.9,
    maxVents: 500,
    maxDistance: 1000
  }
  const out = createExhaustBuffers(500),
    state = createExhaustState(sim.count)
  const n = exhaustSources(sim, { x: 90, y: 2, z: 30 }, s, state, 1 / 30, out)
  for (let v = 0; v < sim.count; v++) {
    const m = sim.models[sim.model[v]]
    const mine = Array.from({ length: n }, (_, k) => k).filter((k) => out.vehicle[k] === v)
    const electric =
      m.style === 'electricSaloon' || m.style === 'angular' || m.style === 'electric' || m.style.startsWith('trailer')
    if (electric) {
      assert.equal(mine.length, 0, `${m.type}/${m.style} emits`)
      continue
    }
    assert.ok(m.vents.length > 0, `${m.type}/${m.style} has vents`)
    assert.equal(mine.length, m.vents.length, `${m.type}/${m.style}: one emitter per vent`)
    m.vents.forEach((vent, i) => {
      const k = mine[i],
        o = v * 8,
        yaw = sim.pose[o + 3]
      const x = sim.pose[o] + Math.cos(yaw) * vent.position[0] + Math.sin(yaw) * vent.position[2]
      const z = sim.pose[o + 2] - Math.sin(yaw) * vent.position[0] + Math.cos(yaw) * vent.position[2]
      assert.ok(
        Math.hypot(out.sources[k * SOURCE_STRIDE] - x, out.sources[k * SOURCE_STRIDE + 2] - z) < 1e-4,
        'at the vent'
      )
      assert.ok(Math.abs(out.sources[k * SOURCE_STRIDE + 1] - sim.pose[o + 1] - vent.position[1]) < 1e-4)
      assert.ok(out.sources[k * SOURCE_STRIDE + 3] > 0, 'weighted')
      const opacity = out.motion[k * MOTION_STRIDE + 3]
      assert.ok(opacity > 0 && opacity <= 1)
    })
  }
  // Moving vehicles hand their velocity to the particles.
  const moving = new FleetSim(
    settings([
      {
        type: 'car',
        count: 1,
        params: { style: 'sedan' },
        speed: [10, 10],
        route: {
          kind: 'path',
          points: [
            [0, 0, 0],
            [0, 0, 500]
          ],
          closed: false
        }
      }
    ])
  )
  for (let i = 0; i < 60; i++) moving.step(1 / 30)
  const one = createExhaustBuffers(4)
  exhaustSources(moving, { x: 0, y: 2, z: 0 }, s, createExhaustState(1), 1 / 30, one)
  assert.ok(
    Math.abs(one.motion[2] - (10 - s.kinds.tailpipe.speed)) < 0.2,
    `forward speed inherited, minus the gas blown back (${one.motion[2]})`
  )
  // Budget: the nearest `maxVents` vents of 200 cars, and nothing past maxDistance.
  const crowd = new FleetSim(
    settings([
      {
        type: 'car',
        count: 200,
        params: { style: 'sedan' },
        variants: 1,
        speed: [0, 0],
        route: { kind: 'static', position: [0, 0, 0], spacing: 6 }
      }
    ])
  )
  const small = createExhaustBuffers(64)
  const count = exhaustSources(
    crowd,
    { x: 0, y: 2, z: 0 },
    { ...s, maxVents: 64, maxDistance: 600 },
    createExhaustState(crowd.count),
    1 / 30,
    small
  )
  assert.equal(count, 64)
  const used = new Set(small.vehicle.subarray(0, count))
  for (let v = 0; v < 64; v++) assert.ok(used.has(v), 'nearest first')
  const near = exhaustSources(
    crowd,
    { x: 0, y: 2, z: 0 },
    { ...s, maxVents: 500, maxDistance: 300 },
    createExhaustState(crowd.count),
    1 / 30,
    createExhaustBuffers(500)
  )
  assert.ok(near > 0 && near <= 51, `only vehicles within 300 m (${near})`)
  let total = 0
  for (let k = 0; k < count; k++) total += small.sources[k * SOURCE_STRIDE + 3]
  assert.ok(
    spawnRate(1, total, s.capacity, (s.life[0] + s.life[1]) / 2) <= s.capacity / ((s.life[0] + s.life[1]) / 2) + 1e-6,
    'the pool never overruns'
  )
  // Condensation shows in cold, humid air; warm dry air hides it.
  assert.ok(condensation(-5, 0.9) > 0.8 && condensation(25, 0.3) < 0.05)
})

test('exhaust: steam chuffs with the wheels, engines smoke harder pulling away', () => {
  const s = structuredClone(DEFAULT_EXHAUST)
  const loco = new FleetSim(
    settings([
      {
        type: 'train',
        count: 1,
        params: { traction: 'steam', wagons: 0 },
        speed: [3, 3],
        route: { kind: 'path', points: circlePoints([0, 0, 0], 200, 64), closed: true }
      }
    ])
  )
  const weights: number[] = []
  const state = createExhaustState(1),
    buf = createExhaustBuffers(4)
  for (let i = 0; i < 120; i++) {
    loco.step(1 / 60)
    exhaustSources(loco, { x: 0, y: 0, z: 0 }, s, state, 1 / 60, buf)
    weights.push(buf.sources[3])
  }
  assert.ok(Math.max(...weights) > 2 * Math.min(...weights), 'beats at low speed')
  // A truck: idling, then pulling away (cruise speed set), smokes more and darker while accelerating.
  const truck = new FleetSim(
    settings([
      {
        type: 'truck',
        count: 1,
        params: { trailers: 1 },
        speed: [0, 0],
        route: {
          kind: 'path',
          points: [
            [0, 0, 0],
            [0, 0, 1000]
          ],
          closed: false
        }
      }
    ])
  )
  const st = createExhaustState(truck.count),
    b = createExhaustBuffers(8)
  for (let i = 0; i < 30; i++) {
    truck.step(1 / 30)
    exhaustSources(truck, { x: 0, y: 0, z: 0 }, s, st, 1 / 30, b)
  }
  const idle = b.sources[3],
    idleAlpha = b.motion[3]
  truck.unitCruise[0] = 20
  for (let i = 0; i < 30; i++) {
    truck.step(1 / 30)
    exhaustSources(truck, { x: 0, y: 0, z: 0 }, s, st, 1 / 30, b)
  }
  assert.ok(
    b.sources[3] > 2 * idle && b.motion[3] > idleAlpha,
    `pulling away: ${b.sources[3].toFixed(1)} vs ${idle.toFixed(1)}`
  )
})

test('truck articulation on open (back and forth) paths: trailers stay behind their hitch on every leg', () => {
  for (const trailers of [1, 2]) {
    const sim = new FleetSim(
      settings([
        {
          type: 'truck',
          count: 1,
          params: { trailers },
          route: {
            kind: 'path',
            points: [
              [0, 0, 0],
              [0, 0, 200]
            ],
            closed: false
          }
        }
      ])
    )
    let legs = 0,
      lastDir = 0
    for (let i = 0; i < 1200; i++) {
      sim.step(0.1)
      const dir = Math.sign(Math.cos(sim.pose[3]))
      if (dir !== lastDir) {
        legs++
        lastDir = dir
      }
      for (let v = 1; v < sim.count; v++) {
        const prev = sim.models[sim.model[v - 1]],
          m = sim.models[sim.model[v]]
        const py = sim.pose[(v - 1) * 8 + 3],
          ty = sim.pose[v * 8 + 3]
        const hx = sim.pose[(v - 1) * 8] + Math.sin(py) * prev.hitch!.coupling!,
          hz = sim.pose[(v - 1) * 8 + 2] + Math.cos(py) * prev.hitch!.coupling!
        const ax = sim.pose[v * 8] + Math.sin(ty) * m.hitch!.axle!,
          az = sim.pose[v * 8 + 2] + Math.cos(ty) * m.hitch!.axle!
        const lead = sim.pose[3]
        // Along the tractor's heading, every trailer's axle trails its hitch, and it points the same way.
        assert.ok(
          (hx - ax) * Math.sin(lead) + (hz - az) * Math.cos(lead) > 0,
          `step ${i}: trailer ${v} axle ahead of its hitch`
        )
        assert.ok(
          Math.cos(ty - lead) > 0.5,
          `step ${i}: trailer ${v} yaw ${ty.toFixed(2)} vs tractor ${lead.toFixed(2)}`
        )
      }
    }
    assert.ok(legs >= 4, `drove ${legs} legs`)
  }
})

test('exhaust: the GPU source table follows maxVents, selection buffers are reused', () => {
  const fleet = new Fleet({
    groups: [{ type: 'car', count: 3, params: { style: 'sedan' }, route: { kind: 'static', position: [0, 0, 0] } }]
  })
  const exhaust = new VehicleExhaust(fleet, { maxVents: 8 })
  assert.equal(exhaust.particles.sources.cdf.length, 8)
  const before = exhaust.particles
  exhaust.set({ temperature: -3 })
  assert.equal(exhaust.particles, before, 'live settings keep the pool')
  exhaust.set({ maxVents: 40.4 })
  assert.equal(exhaust.particles.sources.cdf.length, 40, 'raising maxVents resizes the source table')
  assert.notEqual(exhaust.particles, before)
  exhaust.dispose()
  fleet.dispose()
  // The per-frame selection reuses the state's buffers.
  const sim = new FleetSim(
    settings([
      {
        type: 'car',
        count: 50,
        params: { style: 'sedan' },
        variants: 1,
        speed: [0, 0],
        route: { kind: 'static', position: [0, 0, 0], spacing: 6 }
      }
    ])
  )
  const state = createExhaustState(sim.count),
    out = createExhaustBuffers(16)
  exhaustSources(sim, { x: 0, y: 0, z: 0 }, { ...DEFAULT_EXHAUST, maxVents: 16 }, state, 1 / 30, out)
  const bufs = [state.dist, state.pick]
  const first = [...out.vehicle]
  exhaustSources(sim, { x: 0, y: 0, z: 0 }, { ...DEFAULT_EXHAUST, maxVents: 16 }, state, 1 / 30, out)
  assert.equal(state.dist, bufs[0])
  assert.equal(state.pick, bufs[1])
  assert.deepEqual([...out.vehicle], first)
  assert.deepEqual(
    first,
    Array.from({ length: 16 }, (_, i) => i),
    'the nearest 16, nearest first'
  )
  // Seen from the far end, and with ties (all at one spot: lowest index first).
  exhaustSources(sim, { x: 400, y: 0, z: 0 }, { ...DEFAULT_EXHAUST, maxVents: 16 }, state, 1 / 30, out)
  assert.deepEqual(
    [...out.vehicle],
    Array.from({ length: 16 }, (_, i) => 49 - i)
  )
  const pile = new FleetSim(
    settings([
      {
        type: 'car',
        count: 30,
        params: { style: 'sedan' },
        variants: 1,
        speed: [0, 0],
        route: { kind: 'static', position: [0, 0, 0], spacing: 1e-9 }
      }
    ])
  )
  const few = createExhaustBuffers(10)
  exhaustSources(
    pile,
    { x: 5, y: 0, z: 5 },
    { ...DEFAULT_EXHAUST, maxVents: 10 },
    createExhaustState(pile.count),
    1 / 30,
    few
  )
  assert.deepEqual(
    [...few.vehicle],
    Array.from({ length: 10 }, (_, i) => i)
  )
})

test("tractors: colour families are a body colour with neutral trim, not a maker's signature scheme", () => {
  // Saturation of a linear RGB colour (0 grey … 1 pure hue); near-black counts as neutral whatever its tinge.
  const sat = (r: number, g: number, b: number) => {
    const hi = Math.max(r, g, b),
      lo = Math.min(r, g, b)
    return hi - lo < 0.02 ? 0 : (hi - lo) / hi
  }
  for (const [family, fam] of Object.entries(TRACTOR_FAMILIES)) {
    const [r, g, b] = rgb(fam.rim)
    assert.ok(sat(r, g, b) < 0.15, `${family}: rims ${fam.rim} must be grey or black`)
    for (const seed of [1, 2, 3, 4, 5])
      for (const implement of TRACTOR_IMPLEMENTS) {
        const m = buildVehicle('tractor', { family, implement }, seed)
        // Nothing yellow anywhere (green-and-yellow is a defended trade dress), and no second livery colour:
        // every own (unpainted) colour on the tractor is neutral, lamps and glass aside.
        for (const part of m.parts) {
          const c = part.mesh.color,
            st = part.mesh.style
          for (let i = 0; i < c.length / 3; i++) {
            if (st[i * 3] > 0.5 || st[i * 3 + 1] > 0 || st[i * 3 + 2] === 1) continue // body paint, lamps, glass
            if (implement !== 'none' && part.name === 'body') continue // implements have their own colours
            assert.ok(
              sat(c[i * 3], c[i * 3 + 1], c[i * 3 + 2]) < 0.35,
              `${family} ${part.name}: coloured trim ${[...c.slice(i * 3, i * 3 + 3)].map((v) => v.toFixed(2))}`
            )
          }
        }
      }
  }
})

test('wheel interactors: follow the wheels without per-frame garbage', () => {
  const fleet = new Fleet({
    groups: [{ type: 'tractor', count: 2, speed: [4, 4], route: { kind: 'circle', center: [0, 0, 0], radius: 30 } }]
  })
  const prints = new WheelInteractors(fleet)
  assert.equal(prints.interactors.length, 8)
  const list = prints.interactors,
    objects = list.map((i) => i.object)
  fleet.update(0.1)
  prints.update()
  assert.equal(prints.interactors, list, 'same array')
  assert.deepEqual(
    prints.interactors.map((i) => i.object),
    objects,
    'same objects'
  )
  assert.ok(objects.every((o) => o.parent === fleet.object))
  const capped = new WheelInteractors(fleet, { max: 5 })
  assert.equal(capped.interactors.length, 5)
  capped.dispose()
  assert.equal(capped.interactors.length, 0)
  assert.ok(
    objects.every((o) => o.parent === fleet.object),
    'the other set is untouched'
  )
  fleet.dispose()
})

/** A square grid of roads (rows of nodes `spacing` apart), every edge `width(r, c)` metres wide. */
function gridRoads(cols: number, spacing: number, width: (r: number, c: number) => number): RoadNetwork {
  const nodes = Array.from({ length: cols * cols }, (_, i) => ({
    x: (i % cols) * spacing,
    y: 0,
    z: Math.floor(i / cols) * spacing,
    edges: [] as number[]
  }))
  const edges: { a: number; b: number; width: number }[] = []
  const link = (a: number, b: number, w: number) => {
    edges.push({ a, b, width: w })
    nodes[a].edges.push(edges.length - 1)
    nodes[b].edges.push(edges.length - 1)
  }
  for (let r = 0; r < cols; r++)
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c
      if (c + 1 < cols) link(i, i + 1, width(r, c))
      if (r + 1 < cols) link(i, i + cols, width(r, c))
    }
  return { nodes, edges }
}

test('ambient traffic: spawns off screen in the ring, retires out of view, never over max', () => {
  const roads = gridRoads(7, 80, () => 10)
  const traffic = new Traffic(
    { seed: 9, max: 12, innerRadius: 100, outerRadius: 260, spawnRate: 40, population: 0.8 },
    { roads }
  )
  const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 1500)
  const frustum = new Frustum(),
    m = new Matrix4(),
    sphere = new Sphere()
  const view = (f: number) => {
    const a = f * 0.02
    camera.position.set(240 + Math.cos(a) * 120, 8, 240 + Math.sin(a) * 120)
    camera.lookAt(240 + Math.cos(a + 1) * 120, 8, 240 + Math.sin(a + 1) * 120)
    camera.updateMatrixWorld()
    frustum.setFromProjectionMatrix(m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
  }
  const sim = traffic.fleet.sim
  const before = new Uint8Array(sim.count)
  let spawns = 0,
    busiest = 0
  for (let f = 0; f < 180; f++) {
    view(f)
    before.set(sim.active)
    traffic.update(1 / 30, camera)
    for (let v = 0; v < sim.count; v++) {
      if (!sim.active[v] || before[v]) continue
      spawns++
      const x = sim.pose[v * 8],
        y = sim.pose[v * 8 + 1],
        z = sim.pose[v * 8 + 2]
      const d = Math.hypot(x - camera.position.x, y - camera.position.y, z - camera.position.z)
      assert.ok(d >= 100 - 1e-6 && d <= 260 + 1e-6, `spawn ${spawns}: ${d.toFixed(1)} m from the camera`)
      sphere.center.set(x, y + 1, z)
      sphere.radius = 6
      assert.ok(!frustum.intersectsSphere(sphere), `spawn ${spawns} landed on screen`)
    }
    busiest = Math.max(busiest, traffic.count)
  }
  assert.ok(spawns > 5, `only ${spawns} spawns`)
  assert.ok(busiest <= 12, `${busiest} vehicles alive, max is 12`)
  assert.ok(traffic.count <= 12, 'the pool never grows past max')
  // As the camera leaves the network, everything it had out is retired: no traffic where there is no road.
  camera.position.set(4000, 8, 4000)
  camera.lookAt(5000, 8, 5000)
  for (let f = 0; f < 90; f++) traffic.update(1 / 30, camera)
  assert.equal(traffic.count, 0, 'traffic follows the roads, and none are near this camera')
  traffic.dispose()
})

test('ambient traffic: the same seed and camera path give the same traffic, another seed differs', () => {
  const run = (seed: number) => {
    const traffic = new Traffic(
      { seed, max: 10, innerRadius: 90, outerRadius: 300, spawnRate: 50, population: 0.5 },
      { roads: gridRoads(6, 80, () => 9) }
    )
    const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 1200)
    for (let f = 0; f < 90; f++) {
      const a = f * 0.03
      camera.position.set(200 + Math.cos(a) * 60, 6, 200 + Math.sin(a) * 60)
      camera.lookAt(200 + Math.cos(a + 1.5) * 60, 6, 200 + Math.sin(a + 1.5) * 60)
      traffic.update(1 / 30, camera)
    }
    const out = { active: [...traffic.fleet.sim.active], pose: [...traffic.fleet.sim.pose] }
    traffic.dispose()
    return out
  }
  const a = run(3),
    b = run(3),
    c = run(4)
  assert.deepEqual(a.active, b.active)
  assert.deepEqual(a.pose, b.pose)
  assert.ok(a.active.filter(Boolean).length > 0, 'it spawned something')
  assert.notDeepEqual(a.pose, c.pose)
})

test('ambient traffic: roads choose their pool by width and population; spawn poses are the lane pose', () => {
  assert.equal(edgePool(14, 0), 'highway')
  assert.equal(edgePool(9, 0), 'urban')
  assert.equal(edgePool(7, 0.9), 'urban', 'a narrow street in a town is residential')
  assert.equal(edgePool(7, 0), 'rural')
  assert.equal(edgePool(5, 0), 'dirtRoad')
  // The pose a spawn is checked at is exactly where the navigator then puts it (straight part of the edge).
  const roads = gridRoads(3, 90, () => 10)
  const nav = new RoadNavigator(roads, 1, 5)
  const e = 0,
    from = roads.edges[e].a,
    u = Math.min(12, nav.length(e) / 2)
  assert.ok(nav.placeAt(0, e, from, u) === undefined)
  const pose = nav.pose(0)
  const lane = laneAt(roads, e, from, u, false)
  for (const k of ['x', 'y', 'z', 'yaw', 'pitch'] as const)
    assert.ok(Math.abs(pose[k] - lane[k]) < 1e-9, `${k}: ${pose[k]} vs ${lane[k]}`)
  // A rebuild (a new pool size) swaps the vehicles but not the object you added to the scene.
  const traffic = new Traffic({ max: 4 }, { roads })
  const object = traffic.object
  traffic.set({ max: 6 })
  assert.equal(traffic.object, object)
  assert.equal(object.children.length, 1)
  assert.equal(object.children[0], traffic.fleet.object)
  traffic.dispose()
})

// The negative cases below are compile-time: `tsc` fails if `@ts-expect-error` lands on a line that is accepted.
test('parameters are typed per kind: unknown keys and wrong value types are compile errors', () => {
  assert.equal(buildVehicle('truck', { axles: 3, trailer: 'flatbed', sleeper: false }).type, 'truck')
  // @ts-expect-error a string where the definition declares a number
  buildVehicle('truck', { axles: 'three' })
  // @ts-expect-error a key the truck kind does not declare
  buildVehicle('truck', { ladders: 2 })
  // @ts-expect-error a number where the definition declares a boolean
  buildVehicle('pickup', { hitch: 1 })
  const train: VehicleParamsOf<'train'> = { wagons: 4, cargo: 'mixed' }
  assert.equal(buildVehicle('train', train).type, 'train')
  const group: FleetGroupOf<'pickup'> = {
    type: 'pickup',
    count: 1,
    params: { lift: 0.1 },
    route: { kind: 'static', position: [0, 0, 0] }
  }
  const rejectedGroup: FleetGroupOf<'pickup'> = {
    type: 'pickup',
    count: 1,
    // @ts-expect-error a key the pickup kind does not declare
    params: { decks: 4 },
    route: { kind: 'static', position: [0, 0, 0] }
  }
  const settings: VehicleSettingsOf<'car'> = { ...DEFAULT_VEHICLE, type: 'car', params: { style: 'suv' } }
  // @ts-expect-error a boolean where the definition declares a number
  const rejectedSettings: VehicleSettingsOf<'car'> = { ...DEFAULT_VEHICLE, type: 'car', params: { size: true } }
  assert.equal(groupVehicleCount(group), 1)
  assert.equal(group.params?.lift, 0.1)
  assert.equal(settings.params.style, 'suv')
  assert.ok(rejectedGroup && rejectedSettings)
})

test('every kind resolves missing parameters to its declared defaults', () => {
  for (const type of VEHICLE_TYPES) {
    const declared = Object.fromEntries(Object.entries(VEHICLE_KINDS[type].params).map(([k, d]) => [k, d.default]))
    assert.deepEqual(
      Object.keys(defaultParams(type)).sort(),
      Object.keys(declared).sort(),
      `${type}: every defined parameter has a default`
    )
    // No parameters and every declared default spelled out build the same model.
    const missing = JSON.stringify(buildVehicle(type, {}))
    assert.equal(
      missing,
      JSON.stringify(buildVehicle(type, declared)),
      `${type}: missing parameters resolve to their defaults`
    )
    assert.equal(missing, JSON.stringify(buildVehicle(type, defaultParams(type))), `${type}: defaultParams matches`)
  }
})

test('rocket FX: 1-stage rocket at t = 0.5 s emits pad spill plumes and main plume above y = 1.0 without overflow', () => {
  const fleet = new Fleet({
    groups: [
      {
        type: 'rocket',
        count: 1,
        params: { stages: 1, pad: true },
        route: { kind: 'pad', position: [0, 0, 0], heading: 0, period: 120, countdown: 0 }
      }
    ]
  })
  fleet.update(0.5)
  const fx = fleet.object.getObjectByName('vehicle-fx') as InstancedMesh
  assert.ok(fx, 'vehicle-fx mesh exists')
  assert.ok(fx.instanceMatrix.count >= 4, `expected fx capacity >= 4, got ${fx.instanceMatrix.count}`)
  assert.ok(fx.count >= 3, `expected fx.count >= 3 at t = 0.5 s, got ${fx.count}`)
  const arr = fx.instanceMatrix.array as Float32Array
  for (let i = 0; i < fx.count; i++) {
    const py = arr[i * 16 + 13]
    assert.ok(py > 1.0, `FX instance ${i} y=${py.toFixed(3)} buried inside launchpad`)
  }
  fleet.dispose()
})

test('legacy MIXED_CARS (sedan, hatchback, suv, van, bus): smooth lofted bodies, smoothWheel arches, bounds', () => {
  for (const style of ['sedan', 'hatchback', 'suv', 'van', 'bus']) {
    for (const seed of [1, 2, 3, 4, 5]) {
      const m = buildVehicle('car', { style }, seed)
      assert.equal(m.style, style)
      for (const part of m.parts) checkMesh(part.mesh, `${style}/${part.name}`)
      SIZES.car.forEach(([lo, hi], k) =>
        assert.ok(
          m.size[k] >= lo && m.size[k] <= hi,
          `${style} seed ${seed}: size[${k}] = ${m.size[k].toFixed(2)} not in ${lo}..${hi}`
        )
      )
      const wheels = m.parts.find((p) => p.name === 'wheel')!
      assert.equal(wheels.mounts.length, 4)
      assert.equal(wheels.mounts.filter((t) => t.steer).length, 2)
      const b = m.parts[0].mesh
      const seen = new Map<string, number[]>()
      for (let i = 0; i < b.position.length / 3; i++) {
        const key = [0, 1, 2].map((k) => b.position[i * 3 + k].toFixed(4)).join()
        const list = seen.get(key) ?? []
        list.push(i)
        seen.set(key, list)
      }
      let shared = 0,
        smooth = 0
      for (const list of seen.values())
        for (let a = 1; a < list.length; a++) {
          shared++
          const i = list[0],
            j = list[a]
          if (
            b.normal[i * 3] * b.normal[j * 3] +
              b.normal[i * 3 + 1] * b.normal[j * 3 + 1] +
              b.normal[i * 3 + 2] * b.normal[j * 3 + 2] >
            0.999
          )
            smooth++
        }
      assert.ok(smooth / shared > 0.6, `${style}: only ${((smooth / shared) * 100).toFixed(0)} % smooth vertices`)
    }
  }
})

test('land vehicles project headlight and taillight road pools when uniforms.lights > 0; wakes pitch on waves', () => {
  const fleet = new Fleet({
    groups: [
      {
        type: 'car',
        count: 2,
        params: { style: 'sedan' },
        speed: [8, 8],
        route: { kind: 'circle', center: [0, 0, 0], radius: 40 }
      },
      { type: 'speedboat', count: 1, speed: [14, 14], route: { kind: 'circle', center: [100, 0, 0], radius: 60 } }
    ],
    waves: {
      count: 6,
      seed: 2,
      amplitude: 0.8,
      wavelength: [8, 40],
      direction: [1, 0.3],
      spread: 0.5,
      choppiness: 0.6,
      speed: 1
    }
  })
  fleet.update(0.1)
  const pools = fleet.object.getObjectByName('vehicle-light-pools') as InstancedMesh
  assert.ok(pools, 'vehicle-light-pools mesh exists')
  assert.equal(pools.count, 0, 'lights off during day')
  fleet.set({ lights: 1 })
  fleet.update(0.1)
  assert.equal(pools.count, 4, '2 cars emit 2 headlight + 2 taillight pools')
  const wakes = fleet.object.getObjectByName('vehicle-wakes') as InstancedMesh
  assert.ok(wakes && wakes.count === 1)
  // Wake matrix y-axis (elements 4, 5, 6) tilts away from pure [0, 1, 0] on waves.
  const wa = wakes.instanceMatrix.array as Float32Array
  const upTilt = Math.hypot(wa[4], wa[6])
  assert.ok(upTilt > 1e-4, `wake normal tilts with wave slope (${upTilt})`)
  fleet.dispose()
})

test('traffic collision avoidance: zero overlapping vehicles after 30 s on a town grid', () => {
  const roads = gridRoads(7, 75, (r, c) => (r === 3 || c === 3 ? 12 : 8))
  const traffic = new Traffic(
    { seed: 1, max: 140, innerRadius: 5, outerRadius: 1000, spawnRate: 180, population: 0.85, parked: 0.12 },
    { roads }
  )
  const warmup = new PerspectiveCamera(50, 16 / 9, 0.1, 3000)
  warmup.position.set(-400, 60, -400)
  warmup.lookAt(-900, 20, -900)
  for (let f = 0; f < 120; f++) traffic.update(1 / 30, warmup)
  traffic.set({ innerRadius: 40, outerRadius: 2000, spawnRate: 40 })

  const cam = new PerspectiveCamera(50, 16 / 9, 0.1, 3000)
  cam.position.set(225, 110, 480)
  cam.lookAt(225, 0, 225)
  for (let f = 0; f < 900; f++) traffic.update(1 / 30, cam) // 30 s

  const sim = traffic.fleet.sim
  assert.ok(traffic.count > 20, `expected busy town traffic, got ${traffic.count}`)
  const overlapsOBB = (a: number, b: number): boolean => {
    const ma = sim.models[sim.model[a]],
      mb = sim.models[sim.model[b]]
    const ax = sim.pose[a * 8],
      az = sim.pose[a * 8 + 2],
      ay = sim.pose[a * 8 + 3]
    const bx = sim.pose[b * 8],
      bz = sim.pose[b * 8 + 2],
      by = sim.pose[b * 8 + 3]
    const dx = bx - ax,
      dz = bz - az
    const hwA = ma.size[0] * 0.48,
      hlA = ma.size[2] * 0.48
    const hwB = mb.size[0] * 0.48,
      hlB = mb.size[2] * 0.48
    if (Math.hypot(dx, dz) >= Math.hypot(hwA, hlA) + Math.hypot(hwB, hlB)) return false
    const axes: [number, number][] = [
      [Math.sin(ay), Math.cos(ay)],
      [Math.cos(ay), -Math.sin(ay)],
      [Math.sin(by), Math.cos(by)],
      [Math.cos(by), -Math.sin(by)]
    ]
    for (const [ux, uz] of axes) {
      const dist = Math.abs(dx * ux + dz * uz)
      const projA =
        Math.abs(Math.sin(ay) * ux + Math.cos(ay) * uz) * hlA + Math.abs(Math.cos(ay) * ux - Math.sin(ay) * uz) * hwA
      const projB =
        Math.abs(Math.sin(by) * ux + Math.cos(by) * uz) * hlB + Math.abs(Math.cos(by) * ux - Math.sin(by) * uz) * hwB
      if (dist >= projA + projB) return false
    }
    return true
  }
  const active: number[] = []
  for (let v = 0; v < sim.count; v++) if (sim.active[v]) active.push(v)
  let overlaps = 0
  for (let i = 0; i < active.length; i++)
    for (let j = i + 1; j < active.length; j++) {
      const a = active[i],
        b = active[j]
      if (sim.unit[a] === sim.unit[b]) continue
      if (overlapsOBB(a, b)) overlaps++
    }
  assert.equal(overlaps, 0, `found ${overlaps} overlapping vehicle pairs after 30 s`)
  traffic.dispose()
})

test('aircraftCarrier and rocket pad: enriched structural parts stay within bounds and have valid geometry', () => {
  const carrier = buildVehicle('aircraft-carrier', { angledDeck: true, spots: 8 }, 1)
  for (const part of carrier.parts) checkMesh(part.mesh, `carrier/${part.name}`)
  assert.ok(carrier.parts[0].mesh.position.length / 3 > 400, 'carrier deck/catapult/wire/island detail present')
  assert.equal(carrier.hosts.length, 8)
  const rocket = buildVehicle('rocket', { stages: 2, pad: true }, 1)
  for (const part of rocket.parts) checkMesh(part.mesh, `rocket/${part.name}`)
  const pad = rocket.parts.find((p) => p.name === 'pad')!
  assert.ok(pad && pad.mesh.position.length / 3 > 400, '4-sided tower, flame trench & lightning masts present')
  SIZES.rocket.forEach(([lo, hi], k) =>
    assert.ok(rocket.size[k] >= lo && rocket.size[k] <= hi, `rocket size[${k}] = ${rocket.size[k]}`)
  )
})

test('photoreal cars and tractors: smooth sculpted bodies, glass lenses, cab interiors, plough and hay trailer', () => {
  const smoothRatio = (b: MeshData) => {
    const seen = new Map<string, number[]>()
    for (let i = 0; i < b.position.length / 3; i++) {
      const key = [0, 1, 2].map((k) => b.position[i * 3 + k].toFixed(4)).join()
      const list = seen.get(key) ?? []
      list.push(i)
      seen.set(key, list)
    }
    let shared = 0,
      smooth = 0
    for (const list of seen.values())
      for (let a = 1; a < list.length; a++) {
        shared++
        const i = list[0],
          j = list[a]
        if (
          b.normal[i * 3] * b.normal[j * 3] +
            b.normal[i * 3 + 1] * b.normal[j * 3 + 1] +
            b.normal[i * 3 + 2] * b.normal[j * 3 + 2] >
          0.999
        )
          smooth++
      }
    return shared ? smooth / shared : 0
  }
  const hasFinish = (b: MeshData, f: number) => {
    for (let i = 2; i < b.style.length; i += 3) if (Math.round(b.style[i]) === f) return true
    return false
  }
  const maxGlow = (b: MeshData) => {
    let g = 0
    for (let i = 1; i < b.style.length; i += 3) g = Math.max(g, b.style[i])
    return g
  }

  for (const style of ['sedan', 'hatchback', 'suv', 'van'] as const) {
    const m = buildVehicle('car', { style }, 5)
    const bodyMesh = m.parts[0].mesh
    const wheelMesh = m.parts.find((p) => p.name === 'wheel')!.mesh
    assert.ok(bodyMesh.index.length / 3 > 10000, `${style}: sculpted body`)
    assert.ok(wheelMesh.index.length / 3 > 1000, `${style}: smooth tyres and rims`)
    assert.ok(smoothRatio(bodyMesh) > 0.6, `${style}: smooth normals`)
    assert.ok(hasFinish(bodyMesh, FINISH.glass), `${style}: glass finish`)
    assert.ok(hasFinish(bodyMesh, FINISH.chrome), `${style}: chrome reflectors/trim`)
    assert.ok(hasFinish(wheelMesh, FINISH.rubber), `${style}: rubber tyres`)
    assert.ok(maxGlow(bodyMesh) <= 0.5, `${style}: lenses use glass finish, not daytime glow`)
    // Deterministic per seed, different seeds vary.
    assert.deepEqual(bodyMesh.position, buildVehicle('car', { style }, 5).parts[0].mesh.position)
    assert.notDeepEqual(bodyMesh.position, buildVehicle('car', { style }, 12).parts[0].mesh.position)
  }

  for (const style of ['compact', 'retroWagon', 'vintage'] as const) {
    const m = buildVehicle('car', { style }, 6)
    const bodyMesh = m.parts[0].mesh
    assert.ok(hasFinish(bodyMesh, FINISH.glass), `${style}: glass finish`)
    assert.ok(maxGlow(bodyMesh) <= 0.5, `${style}: non-glowing daytime lenses`)
  }

  // Tractor: cab has interior geometry inside the cabin, plough adds substantial multi-bottom geometry, hay trailer loads hay.
  const cab = buildVehicle('tractor', { cab: 'cab', implement: 'none' }, 3)
  const ploughT = buildVehicle('tractor', { cab: 'cab', implement: 'plough' }, 7)
  const hayTrailer = buildVehicle('tractor', { piece: 'trailer', load: 'hay' } as VehicleParams, 11)
  const emptyTrailer = buildVehicle('tractor', { piece: 'trailer', load: 'none' } as VehicleParams, 11)
  assert.ok(hasFinish(cab.parts[0].mesh, FINISH.glass), 'tractor cab glass finish')
  assert.ok(maxGlow(cab.parts[0].mesh) <= 0.5, 'tractor lenses use glass finish')
  assert.ok(
    ploughT.parts[0].mesh.index.length / 3 - cab.parts[0].mesh.index.length / 3 > 2500,
    'multi-bottom mouldboard plough geometry'
  )
  assert.ok(hayTrailer.hitch?.kingpin !== undefined && hayTrailer.hitch.kingpin > 0, 'hay trailer kingpin')
  assert.ok(
    hayTrailer.parts[0].mesh.index.length / 3 > emptyTrailer.parts[0].mesh.index.length / 3,
    'hay trailer carries hay bales'
  )
})

test('car silhouettes and proportions: distinct envelopes, sedan trunk step, tall raised SUV, short hatch and compact', () => {
  type Envelope = {
    length: [number, number]
    height: [number, number]
    roof: [number, number]
    ride: [number, number]
    maxOverhang?: number
    minWheelRadius?: number
  }
  const envelopes: Record<'sedan' | 'hatchback' | 'suv' | 'van' | 'compact', Envelope> = {
    sedan: { length: [4.5, 4.82], height: [1.4, 1.49], roof: [1.4, 1.49], ride: [0.13, 0.18] },
    hatchback: { length: [3.85, 4.12], height: [1.44, 1.54], roof: [1.44, 1.54], ride: [0.13, 0.18] },
    suv: {
      length: [4.55, 4.92],
      height: [1.74, 1.88],
      roof: [1.72, 1.82],
      ride: [0.2, 0.28],
      minWheelRadius: 0.38
    },
    van: { length: [5.15, 5.55], height: [2.25, 2.42], roof: [2.25, 2.42], ride: [0.18, 0.25] },
    compact: {
      length: [3.65, 3.92],
      height: [1.38, 1.49],
      roof: [1.38, 1.49],
      ride: [0.13, 0.18],
      maxOverhang: 0.72
    }
  }
  const probe = (style: keyof typeof envelopes, seed: number) => {
    const m = buildVehicle('car', { style }, seed)
    const bm = m.parts[0].mesh
    const wm = m.parts.find((p) => p.name === 'wheel')!
    const wheelRadius = (wm.mesh.bounds[4] - wm.mesh.bounds[1]) / 2
    const wheelWidth = wm.mesh.bounds[3] - wm.mesh.bounds[0]
    const zf = Math.max(...wm.mounts.map((mt) => mt.position[2]))
    const zr = Math.min(...wm.mounts.map((mt) => mt.position[2]))
    const zMin = bm.bounds[2],
      zMax = bm.bounds[5],
      L = zMax - zMin
    let ride = Infinity,
      roof = -Infinity,
      rearDeck = -Infinity
    for (let i = 0; i < bm.position.length; i += 3) {
      const x = bm.position[i],
        y = bm.position[i + 1],
        z = bm.position[i + 2]
      if (z > zr + wheelRadius * 1.25 && z < zf - wheelRadius * 1.25) ride = Math.min(ride, y)
      if (Math.abs(x) < 0.2) roof = Math.max(roof, y)
      const u = (z - zMin) / L
      if (u > 0.05 && u < 0.16 && Math.abs(x) < 0.4) rearDeck = Math.max(rearDeck, y)
    }
    return {
      model: m,
      length: m.size[2],
      height: m.size[1],
      roof,
      ride,
      trunkStep: roof - rearDeck,
      frontOverhang: zMax - zf,
      rearOverhang: zr - zMin,
      wheelRadius,
      wheelWidth
    }
  }

  const seeds = [1, 3, 5, 8, 12, 19]
  const inRange = (val: number, [lo, hi]: [number, number], label: string) =>
    assert.ok(val >= lo && val <= hi, `${label}: ${val.toFixed(3)} not in ${lo}..${hi}`)

  let maxSedanRoof = -Infinity,
    maxSedanRide = -Infinity,
    minSuvRoof = Infinity,
    minSuvRide = Infinity
  for (const [style, env] of Object.entries(envelopes) as [keyof typeof envelopes, Envelope][]) {
    for (const seed of seeds) {
      const p = probe(style, seed)
      inRange(p.length, env.length, `${style} seed ${seed} length`)
      inRange(p.height, env.height, `${style} seed ${seed} height`)
      inRange(p.roof, env.roof, `${style} seed ${seed} roof`)
      inRange(p.ride, env.ride, `${style} seed ${seed} ride`)
      if (env.maxOverhang !== undefined) {
        assert.ok(p.frontOverhang <= env.maxOverhang, `${style} front overhang ${p.frontOverhang.toFixed(2)}`)
        assert.ok(p.rearOverhang <= env.maxOverhang, `${style} rear overhang ${p.rearOverhang.toFixed(2)}`)
      }
      if (env.minWheelRadius !== undefined)
        assert.ok(p.wheelRadius >= env.minWheelRadius, `${style} wheel radius ${p.wheelRadius.toFixed(3)}`)
      if (style === 'sedan') {
        assert.ok(p.trunkStep >= 0.38, `sedan seed ${seed} visible trunk step ${p.trunkStep.toFixed(3)}`)
        maxSedanRoof = Math.max(maxSedanRoof, p.roof)
        maxSedanRide = Math.max(maxSedanRide, p.ride)
      }
      if (style === 'hatchback') {
        assert.ok(p.trunkStep <= 0.12, `hatchback seed ${seed} steep tailgate (step ${p.trunkStep.toFixed(3)})`)
      }
      if (style === 'suv') {
        minSuvRoof = Math.min(minSuvRoof, p.roof)
        minSuvRide = Math.min(minSuvRide, p.ride)
      }
    }
    // Deterministic per seed.
    assert.deepEqual(
      buildVehicle('car', { style }, 7).parts[0].mesh.position,
      buildVehicle('car', { style }, 7).parts[0].mesh.position,
      `${style} deterministic`
    )
  }
  // SUV roofline sits at least 0.25 m above sedan's across all seeds, with higher ground clearance and chunkier tyres.
  assert.ok(
    minSuvRoof - maxSedanRoof >= 0.25,
    `SUV roof (${minSuvRoof.toFixed(3)}) must be >= 0.25 m above sedan (${maxSedanRoof.toFixed(3)})`
  )
  assert.ok(
    minSuvRide - maxSedanRide >= 0.06,
    `SUV ride (${minSuvRide.toFixed(3)}) must be clearly higher than sedan (${maxSedanRide.toFixed(3)})`
  )
  assert.ok(probe('suv', 5).wheelWidth > probe('sedan', 3).wheelWidth + 0.03, 'SUV tyres wider than sedan tyres')
  // Hatchback is clearly shorter than sedan; compact overhangs are shorter than sedan overhangs.
  assert.ok(probe('sedan', 3).length - probe('hatchback', 8).length >= 0.45, 'hatchback clearly shorter than sedan')
  assert.ok(
    probe('compact', 6).frontOverhang < probe('sedan', 3).frontOverhang - 0.15 &&
      probe('compact', 6).rearOverhang < probe('sedan', 3).rearOverhang - 0.2,
    'compact has shorter overhangs than sedan'
  )
})

test('glazing paints use dark glass base without opaque chalk white while preserving lamp lenses', () => {
  const lum = (c: readonly [number, number, number]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
  for (const [label, p] of [
    ['CLEAR_GLASS', CLEAR_GLASS],
    ['CAR_GLASS', CAR_GLASS],
    ['GLASS', GLASS]
  ] as const) {
    assert.equal(p.finish, FINISH.glass, `${label}: FINISH.glass`)
    assert.ok(lum(p.color) < 0.05, `${label}: linear luminance ${lum(p.color).toFixed(4)} must be dark glass`)
  }
  assert.equal(HEAD_LENS.finish, FINISH.glass)
  assert.ok(HEAD_LENS.color[0] > 0.5, 'HEAD_LENS preserves clear lens brightness')
  assert.equal(TAIL_LENS.finish, FINISH.glass)
  assert.ok(TAIL_LENS.color[0] > 0.25 && TAIL_LENS.color[2] < 0.05, 'TAIL_LENS preserves ruby red lens color')
})

test('createVehicleMaterial wires glass Fresnel color, specular AA roughness, micro-relief normal, and contact AO', () => {
  const mat = createVehicleMaterial(createVehicleUniforms())
  assert.ok(mat.colorNode !== null, 'colorNode populated')
  assert.ok(mat.roughnessNode !== null, 'roughnessNode populated')
  assert.ok(mat.normalNode !== null, 'normalNode populated')
  assert.ok(mat.aoNode !== null, 'aoNode populated')
  mat.dispose()
})

test('Fleet contactShadow option attaches and updates ContactShadowDecal meshes for land vehicles', () => {
  const plainFleet = new Fleet({
    groups: [{ type: 'car', count: 2, route: { kind: 'static', position: [0, 0, 0] } }]
  })
  assert.equal(
    plainFleet.object.children.filter((o) => o.name === 'ContactShadowDecal').length,
    0,
    'default Fleet creates no contact shadow decals'
  )
  plainFleet.dispose()

  const shadowedFleet = new Fleet(
    {
      groups: [
        {
          type: 'truck',
          count: 1,
          params: { trailers: 2, trailer: 'box' },
          speed: [8, 8],
          route: { kind: 'circle', center: [0, 0, 0], radius: 40 }
        },
        {
          type: 'speedboat',
          count: 1,
          route: { kind: 'circle', center: [100, 0, 0], radius: 40 }
        }
      ]
    },
    { contactShadow: true }
  )
  const decals = shadowedFleet.object.children.filter((o) => o.name === 'ContactShadowDecal') as Mesh[]
  assert.equal(decals.length, 3, 'creates 1 tractor + 2 trailer decals, skipping sea vessels')
  for (const d of decals) {
    assert.equal(d.castShadow, false)
    assert.equal(d.receiveShadow, false)
  }
  assert.ok(shadowedFleet.drawCalls >= 3, 'drawCalls includes contact shadow decals')
  shadowedFleet.update(0.5)
  for (let v = 0; v < 3; v++) {
    const info = shadowedFleet.vehicle(v)
    assert.ok(Math.abs(decals[v].position.x - info.position[0]) < 1e-4)
    assert.ok(Math.abs(decals[v].position.z - info.position[2]) < 1e-4)
    assert.ok(Math.abs(decals[v].rotation.y - info.heading) < 1e-4)
  }
  shadowedFleet.dispose()
  assert.equal(shadowedFleet.object.children.length, 0, 'dispose removes contact shadow decals')
})

test('painted front fender panels around wheel arches shade smoothly on all lofted cars', () => {
  for (const [style, seed] of [
    ['sedan', 3],
    ['sedan', 12],
    ['hatchback', 8],
    ['suv', 5],
    ['van', 2],
    ['compact', 6]
  ] as const) {
    const m = buildVehicle('car', { style }, seed)
    const { position: pos, normal: nor, style: st, index: idx } = m.parts[0].mesh
    const wm = m.parts.find((p) => p.name === 'wheel')!
    const wheelR = (wm.mesh.bounds[4] - wm.mesh.bounds[1]) / 2
    const zFront = Math.max(...wm.mounts.map((mt) => mt.position[2]))
    const halfW = m.size[0] * 0.5
    let archSmeared = 0
    for (let t = 0; t < idx.length; t += 3) {
      const i0 = idx[t],
        i1 = idx[t + 1],
        i2 = idx[t + 2]
      if (st[i0 * 3] < 0.5) continue
      const x = (pos[i0 * 3] + pos[i1 * 3] + pos[i2 * 3]) / 3
      const y = (pos[i0 * 3 + 1] + pos[i1 * 3 + 1] + pos[i2 * 3 + 1]) / 3
      const z = (pos[i0 * 3 + 2] + pos[i1 * 3 + 2] + pos[i2 * 3 + 2]) / 3
      // Painted flank around front wheel arch (outside nose fillet and below beltline shoulder).
      if (Math.abs(x) > halfW * 0.8 && Math.abs(z - zFront) < wheelR * 1.35 && y > wheelR * 0.9 && y < wheelR * 2.3) {
        const nx = (nor[i0 * 3] + nor[i1 * 3] + nor[i2 * 3]) / 3
        const nz = (nor[i0 * 3 + 2] + nor[i1 * 3 + 2] + nor[i2 * 3 + 2]) / 3
        if (Math.abs(nz) > 0.45 || (y > wheelR * 1.15 && Math.sign(x) * nx < 0.6)) archSmeared++
      }
    }
    assert.equal(
      archSmeared,
      0,
      `${style} seed ${seed}: found ${archSmeared} smeared painted triangles near front wheel arch`
    )
  }
})

test('fleet reuses one pose per active vehicle across parts and leaves empty effects clean', () => {
  const fleet = new Fleet({
    groups: [{ type: 'car', count: 3, params: { style: 'sedan' }, route: { kind: 'static', position: [0, 0, 0] } }],
    exhaust: false
  })
  const fx = fleet.object.getObjectByName('vehicle-fx') as InstancedMesh
  const version = fx.instanceMatrix.version
  const parts = fleet.object.children.filter((m) => m.name.startsWith('car:')) as InstancedMesh[]
  assert.ok(parts.length > 1)
  const before = parts.map((m) => m.instanceMatrix.getX(0))
  const poses = fleet['poses'].slice()
  fleet.update(1 / 60)
  for (let i = 0; i < poses.length; i++) assert.equal(fleet['poses'][i], poses[i])
  assert.deepEqual(
    parts.map((m) => m.instanceMatrix.getX(0)),
    before
  )
  assert.equal(fx.count, 0)
  assert.equal(fx.instanceMatrix.version, version)
  fleet.dispose()
})

test('a __proto__ key in options leaves the resolved prototype alone', () => {
  const fleet = new Fleet(JSON.parse('{"__proto__": {"polluted": 1}}'))
  assert.equal(Object.getPrototypeOf(fleet.settings), Object.prototype)
  assert.equal(({} as Record<string, unknown>).polluted, undefined)
  fleet.dispose()
})
