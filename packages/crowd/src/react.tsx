/**
 * React Three Fiber entry point: `<Crowd>`, plus everything from `threejs-crowd` (the class is re-exported as
 * `CrowdImpl`).
 *
 * @module threejs-crowd/react
 */
import { useRef, type Ref } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { createHeightSampler, type HeightFn, type Terrain } from 'threejs-heightfield'
import { useInstance, useTerrain, type TerrainProp } from 'threejs-heightfield/react'
import type { ColliderSet } from 'threejs-ragdoll'
import { Crowd as CrowdImpl } from './crowd.ts'
import type { CrowdOptions } from './options.ts'
import type { RoadNetwork } from './roads.ts'

export * from './index.ts'
/** The imperative {@link CrowdImpl | Crowd} class, renamed because `Crowd` is the component here. */
export { Crowd as CrowdImpl } from './crowd.ts'

/** Props of `<Crowd>`: every {@link CrowdOptions} setting plus the ones below. */
export interface CrowdProps extends Partial<CrowdOptions> {
  /** The ground: a mesh, a ref to one, or an `(x, z) => y` height function. Default: flat ground at y = 0. */
  terrain?: TerrainProp
  /** Props and trunks the agents steer around and their ragdolls hit. A new set spawns the crowd again. */
  colliders?: ColliderSet | null
  /** Streets to walk (a `threejs-city` road graph fits). A new network spawns the crowd again. */
  roads?: RoadNetwork | null
  /** Where agents may spawn and wander; read live, so an inline function is fine. */
  walkable?: (x: number, z: number) => boolean
  /** Receives the {@link CrowdImpl} instance (to hit agents, read them, or hand its interactors to grass). */
  ref?: Ref<CrowdImpl | null>
}

/**
 * A crowd on the terrain. Props are the full truth (`reset` on every render: only the spawning options spawn it
 * again); a new `terrain`, `colliders` or `roads` builds a new crowd. It updates in `useFrame` with the R3F camera as its
 * {@link CrowdImpl.camera} (animation LOD and grass interactors).
 *
 * @example
 * ```tsx
 * <Crowd ref={setCrowd} terrain={height} colliders={props} count={150} radius={40} maxRagdolls={6} />
 * ```
 */
export function Crowd({ terrain, colliders, roads, walkable, ref, ...options }: CrowdProps): React.JSX.Element | null {
  const ground = useTerrain(terrain)
  const camera = useThree((s) => s.camera)
  const latest = useRef({ options, walkable })
  latest.current = { options, walkable }
  const crowd = useInstance(
    () =>
      new CrowdImpl(latest.current.options, {
        terrain: resolve(ground.source),
        colliders,
        roads,
        walkable: (x, z) => latest.current.walkable?.(x, z) ?? true
      }),
    {
      dispose: (c) => c.dispose(),
      reset: (c) => c.reset(latest.current.options),
      deps: [ground.key, colliders, roads],
      ref
    }
  )
  useFrame((_, dt) => {
    if (!crowd) return
    crowd.camera = camera
    crowd.update(dt)
  })
  return crowd ? <primitive object={crowd.object} /> : null
}

/** A ref to a terrain mesh may fill after the crowd mounts: bake it on first use (no ground until then). */
function resolve(source: TerrainProp): Terrain | undefined {
  if (!source || typeof source === 'function' || !('current' in source)) return source
  let height: HeightFn | null = null
  return (x, z) => (height ??= source.current ? createHeightSampler(source.current) : null)?.(x, z) ?? NaN
}
