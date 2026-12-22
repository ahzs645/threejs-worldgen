import { earthLike, World, type HeightModifier, type WorldInput } from 'threejs-biomes'

// The demo globe's world, constants and math without three.js or the sky, so world workers (and node tests) can
// import them too.

/**
 * Shared spherical globe radius for all demos (metres):
 * 4 cm curvature drop at 100 m (nearly flat up close) and ~1.04 m at 500 m,
 * while zooming out reveals a full round planet from space.
 */
export const DEMO_GLOBE_RADIUS = 120_000

/**
 * Curvature drop (metres) of the sphere below local `(x, z)`: how far under the frame's tangent plane the ground of
 * zero elevation sits there, matching `threejs-biomes` `LocalFrame.height(x, z)` (sea level is `seaLevel − globeDrop`).
 */
export function globeDrop(x: number, z: number, radius = DEMO_GLOBE_RADIUS): number {
  if (radius <= 0) return 0
  return radius - Math.sqrt(Math.max(radius * radius - x * x - z * z, 0))
}

/** Optional flat circular stage pad baked into a spherical `World`'s modifiers. */
export interface GlobeFlatPadOptions {
  /** Inner radius (metres) flattened to `elevation`. */
  radius: number
  /** Outer transition ramp (metres) back to natural terrain. */
  falloff?: number
  /** Radial elevation relative to sea level (default `0`). */
  elevation?: number
}

/** Options for {@link createGlobeWorld}. */
export interface GlobeWorldOptions extends WorldInput {
  /** Optional flat pad centered at render origin (north pole `[90, 0]`) for simulation/editor stages. */
  flatPad?: GlobeFlatPadOptions
  /** Use full `earthLike` climate/biome belts rather than temperate local north-pole defaults. */
  planetScale?: boolean
}

/**
 * Creates a spherical `threejs-biomes` `World` centered on the north pole `[90, 0]` (`R = 120 km`) so
 * local Y-up demos sit cleanly at `(0, y, 0)` with subtle curvature up close and full planet sphere on zoom-out.
 */
export function createGlobeWorld(options: GlobeWorldOptions = {}): World {
  const { flatPad, planetScale = false, modifiers: extraModifiers, ...rest } = options
  const radius = rest.radius ?? DEMO_GLOBE_RADIUS
  const modifiers: HeightModifier[] = extraModifiers ? [...extraModifiers] : []

  if (flatPad) {
    modifiers.push({
      type: 'circle',
      center: [0, radius, 0],
      radius: flatPad.radius,
      falloff: flatPad.falloff ?? Math.max(40, flatPad.radius * 1.4),
      height: flatPad.elevation ?? 0
    })
  }

  const input: WorldInput = planetScale
    ? earthLike({
        seed: 7,
        radius,
        origin: [28, -15],
        ...rest,
        modifiers
      })
    : {
        seed: 11,
        surface: 'sphere',
        radius,
        origin: [90, 0],
        climate: {
          poleTemperature: 16,
          equatorTemperature: 28,
          hadleyBelts: 0,
          ...rest.climate
        },
        ...rest,
        seaLevel: rest.seaLevel ?? -12,
        continents: {
          landBias: 0.22,
          ...rest.continents
        },
        modifiers
      }

  return new World(input)
}
