/**
 * React Three Fiber entry point: `<Props>` and `<RoadPath>`, plus everything from `threejs-props` (the
 * imperative classes are re-exported as `PropsImpl` and `RoadPathImpl`). Props of the components are the
 * classes' settings; every render calls `set(props)`, and `<Props>` updates in `useFrame`.
 *
 * @module threejs-props/react
 */
import { useEffect, useImperativeHandle, useState, type Ref } from 'react'
import { useFrame } from '@react-three/fiber'
import type { Node } from 'three/webgpu'
import type { StateLook } from 'threejs-weathering'
import { Props as PropsImpl, type PropsInput } from './props.ts'
import { RoadPath as RoadPathImpl, type RoadPathOptions, type RoadSurfaceContext } from './roads.ts'

export * from './index.ts'
/** The imperative {@link PropsImpl | Props} class, renamed because `Props` is the component here. */
export { Props as PropsImpl } from './props.ts'
/** The imperative {@link RoadPathImpl | RoadPath} class, renamed because `RoadPath` is the component here. */
export { RoadPath as RoadPathImpl } from './roads.ts'

/** Props of `<Props>`: every {@link PropsInput} setting plus live inputs (changing those recreates the materials). */
export interface PropsProps extends PropsInput {
  /** Receives the underlying Props (for `states`, `positions`, …). */
  ref?: Ref<PropsImpl | null>
  /** Night as a TSL node, e.g. threejs-sky's `sky.uniforms.night`. */
  nightNode?: Node
  /** Seconds as a TSL node. */
  time?: Node
  /** Weathering look. */
  look?: StateLook
}

/**
 * Street and countryside props, instanced.
 *
 * @example
 * ```tsx
 * const placements = useMemo(() => decorateRoads(city.data()!.roads, world, { seed: 7 }), [city, world])
 * <Props placements={placements} nightNode={sky.uniforms.night} states={{ wetness: rain }} />
 * ```
 */
export function Props({ ref, nightNode, time, look, ...options }: PropsProps): React.JSX.Element | null {
  // Made and disposed by one effect, so a disposed instance is never reused (StrictMode runs effects twice).
  const [props, setProps] = useState<PropsImpl | null>(null)
  useEffect(() => {
    const p = new PropsImpl({ nightNode, time, look })
    setProps(p)
    return () => {
      p.dispose()
      setProps(null)
    }
  }, [nightNode, time, look])
  // Settings are JSON: only re-apply when they changed (placements can be large).
  const key = JSON.stringify(options)
  useEffect(() => {
    props?.reset(options)
  }, [props, key])
  useImperativeHandle(ref, () => props!, [props])
  useFrame(() => props?.update())
  return props && <primitive object={props.object} />
}

/** Props of `<RoadPath>`: every {@link RoadPathOptions} setting plus live inputs. */
export interface RoadPathProps extends Partial<RoadPathOptions>, RoadSurfaceContext {
  /** Receives the underlying RoadPath. */
  ref?: Ref<RoadPathImpl | null>
  /** Ground height `(x, z) => y` to drape on, e.g. `world.height`. */
  height?: (x: number, z: number) => number
}

/**
 * A road, sidewalk or path ribbon following a polyline over the terrain.
 *
 * @example
 * ```tsx
 * <RoadPath points={[[0, 0], [60, 20], [140, 10]]} height={world.height} width={4} surface={{ surface: 'gravel', states: { wetness } }} />
 * ```
 */
export function RoadPath({
  ref,
  height,
  states,
  part,
  halfWidth,
  surfaceIndex,
  coords,
  look,
  time,
  ...options
}: RoadPathProps): React.JSX.Element | null {
  const [path, setPath] = useState<RoadPathImpl | null>(null)
  useEffect(() => {
    const p = new RoadPathImpl({ height, states, part, halfWidth, surfaceIndex, coords, look, time })
    setPath(p)
    return () => {
      p.dispose()
      setPath(null)
    }
  }, [height, states, part, halfWidth, surfaceIndex, coords, look, time])
  const key = JSON.stringify(options)
  useEffect(() => {
    path?.set(options)
  }, [path, key])
  useImperativeHandle(ref, () => path!, [path])
  return path && <primitive object={path.object} />
}
