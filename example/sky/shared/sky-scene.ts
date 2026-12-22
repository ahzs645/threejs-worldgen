import * as THREE from 'three/webgpu'
import { pass } from 'three/tsl'
import { bloom } from 'three/addons/tsl/display/BloomNode.js'
import { createSample, type PlanetTextures } from 'threejs-biomes'
import { moonPhaseName, skyRadiance, type Sky, type SkyInput, type SolarSystemInput } from 'threejs-sky'
import { DEMO_GLOBE_ATMOSPHERE, DEMO_GLOBE_CLOUDS, createGlobeWorld, globeDrop } from '../../shared/globe'
import { warmTerrainAsync, yieldToMain, type LoaderTask } from '../../shared/shared'
import type { DemoWorld, DemoWorldOptions } from '../../shared/demo-world'
import { bakePlanetTextures } from '../../shared/planet-bake'

// Shared by the sky sandboxes (sky.ts and sky-r3f.tsx): day/night, moon phases, stars, meteors, clouds and labelled
// altitude shells over hills, zoomable from ant scale out past the moon's apogee; plus the same star system from afar.
export const skyWorld = createGlobeWorld({ seed: 7, seaLevel: 0, continents: { landBias: 0.04 } })
const skySeaAt = (x: number, z: number) => skyWorld.options.seaLevel - globeDrop(x, z)
const skyHeightAt = (x: number, z: number) => skyWorld.height(x, z)
/** Height of the land or sea surface at `(x, z)`. */
export const skySurfaceAt = (x: number, z: number) => Math.max(skySeaAt(x, z), skyHeightAt(x, z))

type V3 = [number, number, number]

// Find a coastal bluff looking WNW over vegetated rolling slopes into an open ocean bay (daylight & sunset glint).
function findGroundView(): { position: V3; target: V3 } {
  const probe = createSample(8)
  let position: V3 = [70, skySurfaceAt(70, 55) + 28, 55]
  let target: V3 = [-90, skySurfaceAt(-90, -15) + 6, -15]
  const dirX = -0.92
  const dirZ = -0.38
  let bestScore = -Infinity
  for (let x = -2400; x <= 2400; x += 120) {
    for (let z = -2400; z <= 2400; z += 120) {
      skyWorld.sample(x, z, probe)
      const rel = probe.elevation - skySeaAt(x, z)
      if (rel < 14 || rel > 48 || probe.river > 0.02) continue
      const r50 = skyHeightAt(x + dirX * 50, z + dirZ * 50) - skySeaAt(x + dirX * 50, z + dirZ * 50)
      const r120 = skyHeightAt(x + dirX * 120, z + dirZ * 120) - skySeaAt(x + dirX * 120, z + dirZ * 120)
      const r220 = skyHeightAt(x + dirX * 220, z + dirZ * 220) - skySeaAt(x + dirX * 220, z + dirZ * 220)
      if (r50 < 4 || r50 >= rel - 1 || r120 < 1 || r220 > -2) continue
      let seaOk = true
      for (const d of [400, 700, 1100, 1600, 2200]) {
        if (skyHeightAt(x + dirX * d, z + dirZ * d) - skySeaAt(x + dirX * d, z + dirZ * d) > -4) {
          seaOk = false
          break
        }
      }
      if (!seaOk) continue
      const score = (rel - r120) * 0.25 - Math.hypot(x, z) * 0.005
      if (score > bestScore) {
        bestScore = score
        position = [x, skySurfaceAt(x, z) + 15, z]
        target = [x + dirX * 260, skySeaAt(x + dirX * 260, z + dirZ * 260) + 6, z + dirZ * 260]
      }
    }
  }
  return { position, target }
}

export const { position: GROUND_CAMERA, target: GROUND_TARGET } = findGroundView()

/** The demo world around the sky: coastal terrain, shrubs and trees, steppe grass, ocean and rivers. */
export const SKY_DEMO_WORLD = {
  omit: ['sky', 'props', 'vehicles'],
  seed: 7,
  world: skyWorld,
  clearCenter: [GROUND_CAMERA[0], GROUND_CAMERA[2]],
  clearRadius: 0,
  exclude: (x: number, z: number) => Math.hypot(x - GROUND_CAMERA[0], z - GROUND_CAMERA[2]) < 18,
  terrain: {
    buildBudget: 40,
    castShadow: false,
    receiveShadow: true,
    material: { detail: 1.65, detailScale: 1.8, detailDistance: 320, bump: 1.6, brightness: 1.15 }
  },
  trees: {
    maxDistance: 340,
    impostors: false,
    species: [
      {
        name: 'sagebrush',
        density: 0.45,
        group: 'shrub',
        spacing: 2.9,
        maxSlope: 0.82,
        cluster: { scale: 42, threshold: 0.36, strength: 0.72 }
      },
      {
        name: 'rabbitbrush',
        density: 0.35,
        group: 'shrub',
        spacing: 2.9,
        maxSlope: 0.82,
        cluster: { scale: 38, threshold: 0.4, strength: 0.7 }
      },
      {
        name: 'creosote',
        density: 0.24,
        group: 'shrub',
        spacing: 3.4,
        maxSlope: 0.8,
        cluster: { scale: 46, threshold: 0.44, strength: 0.68 }
      },
      {
        name: 'yucca',
        density: 0.22,
        group: 'shrub',
        spacing: 3.2,
        maxSlope: 0.8,
        cluster: { scale: 44, threshold: 0.45, strength: 0.7 }
      },
      {
        name: 'savannahGrass',
        density: 0.48,
        group: 'understory',
        spacing: 2.1,
        maxSlope: 0.84,
        cluster: { scale: 28, threshold: 0.36, strength: 0.74 }
      },
      {
        name: 'bunchgrass',
        density: 0.52,
        group: 'understory',
        spacing: 2.0,
        maxSlope: 0.86,
        cluster: { scale: 24, threshold: 0.34, strength: 0.72 }
      },
      {
        name: 'juniper',
        density: 0.28,
        group: 'aridWoodland',
        spacing: 7.5,
        maxSlope: 0.75,
        cluster: { scale: 72, threshold: 0.44, strength: 0.76 }
      },
      {
        name: 'pinyon',
        density: 0.25,
        group: 'aridWoodland',
        spacing: 8.0,
        maxSlope: 0.75,
        cluster: { scale: 78, threshold: 0.46, strength: 0.76 }
      },
      {
        name: 'scrubOak',
        density: 0.28,
        group: 'aridWoodland',
        spacing: 6.5,
        maxSlope: 0.76,
        cluster: { scale: 68, threshold: 0.42, strength: 0.74 }
      },
      {
        name: 'cottonwood',
        density: 0.22,
        group: 'broadleaf',
        spacing: 11.0,
        maxSlope: 0.6,
        cluster: { scale: 95, threshold: 0.46, strength: 0.78 }
      },
      {
        name: 'oak',
        density: 0.26,
        group: 'broadleaf',
        spacing: 11.0,
        maxSlope: 0.65,
        cluster: { scale: 110, threshold: 0.42, strength: 0.8 }
      },
      {
        name: 'olive',
        density: 0.26,
        group: 'broadleaf',
        spacing: 11.0,
        maxSlope: 0.68,
        cluster: { scale: 85, threshold: 0.44, strength: 0.75 }
      },
      {
        name: 'spruce',
        density: 0.28,
        group: 'conifer',
        spacing: 10.5,
        maxSlope: 0.72,
        cluster: { scale: 120, threshold: 0.45, strength: 0.8 }
      },
      { name: 'boulder', density: 0.14 },
      { name: 'rock', density: 0.18 }
    ]
  },
  grass: {
    preset: 'utahSteppe',
    type: 'blades',
    detail: 'ambient',
    maxBladeHeight: 0.34,
    cameraClearance: 2.6,
    maxDistance: 130,
    lods: [
      { distance: 18, density: 1, segments: 3 },
      { distance: 45, density: 0.4, segments: 2 },
      { distance: 85, density: 0.16, segments: 1 },
      { distance: 130, density: 0.05, segments: 1 }
    ],
    minAltitude: -Infinity,
    frame: skyWorld.frame,
    origin: skyWorld.frame.origin
  },
  water: { ocean: true, rivers: true }
} satisfies DemoWorldOptions

/** The sky's settings on top of `DEFAULT_SKY`. */
export const SKY_INPUT: SkyInput = {
  clock: { date: '2026-08-12T08:30:00Z', dayLength: 240 },
  observer: { latitude: 47, longitude: 8 },
  shootingStars: { rate: 40, shower: 120 },
  atmosphere: DEMO_GLOBE_ATMOSPHERE,
  lighting: { fogDensity: 0.00022, autoExposure: true, environmentIntensity: 0.65 },
  clouds: { ...DEMO_GLOBE_CLOUDS, coverage: 0.35 },
  shells: { enabled: true }
}

/** The system view's settings on top of `DEFAULT_SOLAR_SYSTEM`. */
export const SOLAR_INPUT: SolarSystemInput = { exaggerateSizes: 300, origin: 'sun', scale: 1e-6 }

/** Where the system view's camera starts. */
export const SYSTEM_CAMERA: V3 = [0, 9e4, 2.4e5]

/** `base` with `values` merged in (nested objects merge, anything else replaces): panel values over the full settings. */
export function withValues<T extends object>(base: T, values: object): T {
  type Obj = Record<string, unknown>
  const isObj = (x: unknown): x is Obj => !!x && typeof x === 'object' && !Array.isArray(x)
  const walk = (o: Obj, v: Obj) => {
    for (const [k, x] of Object.entries(v)) {
      const at = o[k]
      if (isObj(x) && isObj(at)) walk(at, x)
      else o[k] = x
    }
  }
  const out = structuredClone(base)
  walk(out as Obj, values as Obj)
  return out
}

export const VIEWS = ['ground', 'tenk', 'karman', 'orbit', 'moon', 'system'] as const
export type SkyView = (typeof VIEWS)[number]

/** Whether the sky picks its own exposure in `view` (from orbit its average is mostly black space). */
export const autoExposureIn = (view: SkyView) => view === 'ground' || view === 'tenk'

/**
 * Shows what `view` needs and moves the camera there (the caller swaps the controls). Ground: coastal WorldTerrain +
 * Ocean. 4 km / 12 km: level flight to grade the atmosphere into space. Orbit: 220 km up, the 120 km-radius planet,
 * its limb and the shells. Moon: looking down from past the apogee shell.
 */
export function applyView(view: SkyView, sky: Sky, env: DemoWorld, camera: THREE.Camera, target: THREE.Vector3) {
  if (env.terrain) env.terrain.object.visible = view !== 'system' && view !== 'moon'
  if (env.ocean) env.ocean.object.visible = view === 'ground'
  if (env.rivers) env.rivers.object.visible = view === 'ground'
  if (env.scatter) env.scatter.object.visible = view === 'ground'
  if (env.grass) env.grass.object.visible = view === 'ground'
  sky.shells.object.visible = view !== 'ground'
  sky.set({ lighting: { autoExposure: autoExposureIn(view) } })
  if (!autoExposureIn(view)) env.renderer.toneMappingExposure = 0.6
  if (view === 'ground') {
    camera.position.set(...GROUND_CAMERA)
    target.set(...GROUND_TARGET)
    return
  }
  const at = {
    tenk: [0, 4_000, 40, 4_000],
    karman: [0, 12_000, 40, 12_000],
    orbit: [0, 220_000, 100, 0],
    moon: [0, 1.4e9, 1e7, 0],
    system: null
  }[view]
  if (at) {
    camera.position.set(at[0], at[1], at[2])
    target.set(0, at[3], 0)
  }
}

/** Post: renders `scene` with bloom on the sun, the moon and meteors. */
export function bloomPipeline(renderer: THREE.WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera) {
  const p = new THREE.RenderPipeline(renderer)
  const color = pass(scene, camera).getTextureNode('output')
  p.outputNode = color.add(bloom(color, 0.22, 0.4, 9.0))
  return p
}

/** Streams the terrain under the camera and bakes the planet maps the far terrain and the sky's ground share. */
export async function prepareSky(sky: Sky, env: DemoWorld, task: LoaderTask, cancelled = () => false) {
  const { terrain, world } = env
  if (!terrain || !world) return task.done()
  const deadline = performance.now() + 4500
  while (terrain.stats.queued + terrain.stats.building > 0 && performance.now() < deadline) {
    terrain.update(14)
    task.update(0.75, 'Streaming coastal sky terrain…')
    await yieldToMain()
    if (cancelled()) return
  }
  await warmTerrainAsync(terrain, 250, (f, d) => task.update(0.75 + f * 0.15, d))
  // One whole-planet bake feeds both the far terrain (past ~120 m/px) and the sky's ground fallback (past the
  // streamed patch), so zooming out never drops to a flat colour and both show the same continents.
  // A 512×256 preview first; the 2048×1024 maps replace it in the background.
  let maps: PlanetTextures | null = null
  const { final: fullMaps } = await bakePlanetTextures(world, {
    stale: cancelled,
    onProgress: (f, d) => task.update(0.9 + f * 0.08, d),
    apply: (tex) => {
      terrain.setPlanetMaps({ albedoMap: tex.albedoMap, surfaceMaskMap: tex.surfaceMaskMap })
      sky.setGroundMap(tex.albedoMap)
      maps?.albedoMap.dispose()
      maps?.surfaceMaskMap.dispose()
      maps = tex
    }
  })
  await fullMaps
  if (cancelled()) {
    const last = maps as PlanetTextures | null // assigned inside `apply`, which TS can't see
    last?.albedoMap.dispose()
    last?.surfaceMaskMap.dispose()
    return
  }
  task.done('Sky ready')
}

/** Ant to apogee: clip planes from the height above the terrain/water under the camera; shells past 600 m. */
export function beforeSkyUpdate(view: SkyView, sky: Sky, camera: THREE.PerspectiveCamera) {
  const above =
    view === 'ground' ? camera.position.y - skySurfaceAt(camera.position.x, camera.position.z) : sky.state.altitude
  ;[camera.near, camera.far] = sky.clipPlanes(above)
  camera.updateProjectionMatrix()
  sky.shells.object.visible = view !== 'ground' || sky.state.altitude > 600
}

/** Syncs the world to the updated sky: ocean fade, lighting, terrain streaming, fill light and water colours. */
export function afterSkyUpdate(view: SkyView, sky: Sky, env: DemoWorld, skyFill: THREE.HemisphereLight) {
  const { ocean, rivers } = env
  if (view === 'ground' && ocean) {
    // Past 10-20 km the planet maps carry the sea on the terrain; the wave mesh would only alias.
    ocean.uniforms.opacity.value = 1 - THREE.MathUtils.smoothstep(sky.state.altitude, 10_000, 20_000)
    ocean.object.visible = ocean.uniforms.opacity.value > 0.005
  }
  env.syncLighting(sky.sun, sky.state.sunDirection)
  env.terrain?.update()
  skyFill.intensity = 0.28 * (1 - sky.state.night * 0.9)
  if (view === 'ground' && sky.lighting) {
    const s = sky.state
    const zen = skyRadiance(sky.atmosphere, s.planetRadius, s.cameraToPlanet, s.up, s.sunDirection)
    const fog = sky.lighting.fogColor
    for (const w of [ocean?.uniforms, rivers?.uniforms]) {
      if (!w) continue
      w.skyColor.value.setRGB(Math.min(0.85, zen[0]), Math.min(0.9, zen[1]), Math.min(1.0, zen[2]))
      w.horizonColor.value.setRGB(Math.min(0.9, fog[0]), Math.min(0.92, fog[1]), Math.min(0.96, fog[2]))
    }
  }
}

const km = (m: number) =>
  m < 1 ? `${(m * 100).toFixed(1)} cm` : m < 1000 ? `${m.toFixed(1)} m` : `${(m / 1000).toFixed(m < 1e5 ? 1 : 0)} km`

/** The HUD: date, solar time, sun and moon, layer and altitude, clip planes, cloud cover and exposure. */
export function describe(sky: Sky, camera: THREE.PerspectiveCamera) {
  const s = sky.state
  return [
    `${sky.clock.date.toISOString().replace('T', ' ').slice(0, 16)} UTC`,
    `solar time ${s.solarTime.toFixed(2)} h   night ${s.night.toFixed(2)}`,
    `sun  el ${s.sunElevation.toFixed(1)}°  az ${s.sunAzimuth.toFixed(1)}°`,
    `moon el ${s.moonElevation.toFixed(1)}°  ${moonPhaseName(s.moonPhase)} (${(s.moonIllumination * 100).toFixed(0)}% lit)`,
    `${s.layer}, ${km(Math.max(0, s.altitude))} up (Kármán line ${km(sky.layers.karman)})   near ${km(camera.near)} far ${km(camera.far)}`,
    `cloud cover here ${(sky.cloudCover(camera.position.x, 0, camera.position.z) * 100).toFixed(0)}%   exposure ${sky.exposure.toFixed(2)}`
  ].join('\n')
}
