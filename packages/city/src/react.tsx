/**
 * React Three Fiber entry point: `<City>` (one settlement), `<Settlements>` (every settlement of a
 * population), `usePopulation` and `<PopulationOverlay>`, plus everything from `threejs-city` (the classes
 * are re-exported as `CityImpl`, `SettlementsImpl`, `PopulationOverlayImpl` and `GdBuildingImpl`), plus `<GdBuilding>`.
 *
 * @module threejs-city/react
 */
import { useEffect, useMemo, useRef, type Ref } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import type { Camera } from 'three/webgpu'
import type { LocalFrame, World } from 'threejs-biomes'
import { useInstance } from 'threejs-heightfield/react'
import { City as CityImpl } from './city.ts'
import type { CityInput } from './options.ts'
import { Population } from './population.ts'
import type { PopulationInput } from './population-model.ts'
import { PopulationOverlay as PopulationOverlayImpl, type OverlayInput } from './population-overlay.ts'
import { Settlements as SettlementsImpl, type SettlementsOptions } from './settlements.ts'

export * from './index.ts'
/** The imperative {@link CityImpl | City} class, renamed because `City` is the component here. */
export { City as CityImpl } from './city.ts'
/** The imperative {@link SettlementsImpl | Settlements} class, renamed because `Settlements` is the component here. */
export { Settlements as SettlementsImpl } from './settlements.ts'
/** The imperative {@link PopulationOverlayImpl | PopulationOverlay} class, renamed because `PopulationOverlay` is the component here. */
export { PopulationOverlay as PopulationOverlayImpl } from './population-overlay.ts'

/** Props of `<City>`: every {@link CityInput} setting plus the objects below. */
export interface CityProps extends CityInput {
  /** The world to build on. */
  world: World
  /** Layout frame (`world.frame` by default). Changing it rebuilds the city. */
  frame?: LocalFrame
  /** Floating origin subtracted when positioning the city in render space. */
  origin?: [number, number, number]
  /** LOD camera; defaults to the R3F camera. */
  camera?: Camera
  /** Receives the underlying City (for `graph`, `data()`, `buildingAt`, `stats`, …). */
  ref?: Ref<CityImpl | null>
}

/**
 * One procedural settlement. Props are its settings: looks update instantly, layout changes
 * regenerate it. Needs a WebGPURenderer.
 *
 * @example
 * ```tsx
 * <City world={world} size="village" center={[200, -50]} facade={{ night }} />
 * ```
 */
export function City({ world, frame, origin, camera, ref, ...options }: CityProps): React.JSX.Element | null {
  const { camera: defaultCamera } = useThree()
  const latest = useRef(options)
  latest.current = options
  const city = useInstance(() => new CityImpl({ world, frame, origin, ...latest.current }), {
    dispose: (c) => c.dispose(),
    reset: (c) => c.reset(latest.current),
    deps: [world, frame],
    ref
  })

  useEffect(() => {
    if (city && origin) city.setOrigin(origin)
  }, [city, origin?.[0], origin?.[1], origin?.[2]])

  useFrame(() => {
    if (!city) return
    city.camera = camera ?? defaultCamera
    city.update()
  })
  return city ? <primitive object={city.object} /> : null
}

/** Props of `<Settlements>`: every {@link SettlementsOptions} setting plus the objects below. */
export interface SettlementsProps extends Partial<SettlementsOptions> {
  /** The world to populate. */
  world: World
  /** Layout frame (`world.frame` by default). */
  frame?: LocalFrame
  /** LOD camera; defaults to the R3F camera. */
  camera?: Camera
  /** Receives the underlying Settlements group. */
  ref?: Ref<SettlementsImpl | null>
}

/**
 * Every settlement of a population: placed and sized by the population model, one city each.
 *
 * @example
 * ```tsx
 * <Settlements world={world} population={{ radius: 8000, totalPopulation: 300_000 }} city={{ facade: { night } }} />
 * ```
 */
export function Settlements({ world, frame, camera, ref, ...options }: SettlementsProps): React.JSX.Element | null {
  const { camera: defaultCamera } = useThree()
  const latest = useRef(options)
  latest.current = options
  const group = useInstance(() => new SettlementsImpl({ world, frame, ...latest.current }), {
    dispose: (s) => s.dispose(),
    reset: (s) => s.reset(latest.current),
    deps: [world, frame],
    ref
  })

  useFrame(() => {
    if (!group) return
    group.setCamera(camera ?? defaultCamera)
    group.update()
  })
  return group ? <primitive object={group.object} /> : null
}

/**
 * A {@link Population} on `world` that follows `input` declaratively: created once per world, then
 * `reset(input)` whenever the settings change (compared by value, so inline objects are fine).
 * Changes apply at once by default. Pass `debounce` ms (e.g. `150`) to wait for the settings to settle, so dragging
 * a slider does not recompute the whole population model on every frame; until then the population holds the
 * previous settings, so read it from `population.onChange` rather than from an effect keyed on `input`.
 */
export function usePopulation(world: World, input: PopulationInput = {}, debounce = 0): Population {
  const population = useMemo(() => new Population(world, input), [world])
  const key = JSON.stringify(input)
  // The settings the population holds: its constructor's at first, then the last reset's.
  const applied = useRef<{ population: Population; key: string } | null>(null)

  useEffect(() => {
    if (applied.current?.population !== population) {
      applied.current = { population, key } // just constructed with this input
      return
    }
    if (applied.current.key === key) return
    const apply = () => {
      applied.current = { population, key }
      population.reset(input)
    }
    if (debounce <= 0) return apply()
    const id = setTimeout(apply, debounce)
    return () => clearTimeout(id)
  }, [population, key, debounce])
  useEffect(() => population.follow(), [population])
  return population
}

/** Props of `<PopulationOverlay>`: every overlay setting plus the ones below. */
export interface PopulationOverlayProps extends OverlayInput {
  /** The population to draw (see {@link usePopulation}). */
  population: Population
  /** Receives the underlying overlay instance. */
  ref?: Ref<PopulationOverlayImpl | null>
  /** Camera for `resolution: 'auto'`. Defaults to the R3F default camera. */
  camera?: Camera
}

/**
 * Hex choropleth of population (and its networks) over the terrain. Props are the full truth: removing a
 * prop reverts it.
 *
 * @example
 * ```tsx
 * function Scene() {
 *   const world = useWorld({ seed: 'meadow' })
 *   const population = usePopulation(world, { totalPopulation: 900_000 })
 *   return <PopulationOverlay population={population} mode="lights" extrude={0} />
 * }
 * ```
 */
export function PopulationOverlay({
  population,
  ref,
  camera,
  ...options
}: PopulationOverlayProps): React.JSX.Element | null {
  const { camera: defaultCamera } = useThree()
  const activeCamera = camera ?? defaultCamera
  const latest = useRef(options)
  latest.current = options

  const overlay = useInstance(
    () => new PopulationOverlayImpl({ population, camera: activeCamera, ...latest.current }),
    { dispose: (o) => o.dispose(), deps: [population], ref }
  )

  useEffect(() => {
    if (overlay) overlay.camera = activeCamera
  }, [overlay, activeCamera])

  const key = JSON.stringify(options)
  useEffect(() => {
    overlay?.reset(options)
  }, [overlay, key])

  useFrame(() => overlay?.update())
  return overlay ? <primitive object={overlay.object} /> : null
}
export {
  GdBuilding,
  GdBuildingImpl,
  type GdBuildingAssetsState,
  type GdBuildingProps,
  useGdBuildingAssets
} from './gd-building-react.tsx'
