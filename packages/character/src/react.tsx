/**
 * React Three Fiber entry point: `<Character>`, plus everything from `threejs-character` (the class is re-exported
 * as `CharacterImpl`).
 *
 * @module threejs-character/react
 */
import { useRef, type Ref } from 'react'
import { useFrame } from '@react-three/fiber'
import { createHeightSampler, type HeightFn, type Terrain } from 'threejs-heightfield'
import { useInstance, useTerrain, type TerrainProp } from 'threejs-heightfield/react'
import type { RagdollOptions } from 'threejs-ragdoll'
import { Character as CharacterImpl } from './character.ts'
import type { CharacterOptions } from './options.ts'

export * from './index.ts'
/** The imperative {@link CharacterImpl | Character} class, renamed because `Character` is the component here. */
export { Character as CharacterImpl } from './character.ts'

/** Props of `<Character>`: every {@link CharacterOptions} setting plus the ones below. */
export interface CharacterProps extends Partial<CharacterOptions> {
  /** The ground: a mesh, a ref to one, or an `(x, z) => y` height function. Default: flat ground at y = 0. */
  terrain?: TerrainProp
  /** Settings of the ragdoll that draws it and takes over in ragdoll mode (`threejs-ragdoll` options). */
  ragdoll?: Partial<RagdollOptions>
  /** Receives the {@link CharacterImpl} instance (to place it, steer it, hit it or listen to its events). */
  ref?: Ref<CharacterImpl | null>
}

/**
 * An animated character on the terrain. Props are the full truth (`reset` on every render, which leaves live
 * variables alone unless their prop changed); a new `terrain` object rebuilds it, and `update()` runs in `useFrame`.
 * Steer it with the `vars` prop or through `ref`.
 *
 * @example
 * ```tsx
 * <Character ref={setHero} terrain={height} vars={{ speed: 3, turn: 0.5, health: 100 }} />
 * ```
 */
export function Character({
  terrain,
  ragdoll: ragdollOptions,
  ref,
  ...options
}: CharacterProps): React.JSX.Element | null {
  const ground = useTerrain(terrain)
  const latest = useRef({ options, ragdollOptions })
  latest.current = { options, ragdollOptions }
  const character = useInstance(
    () => {
      const c = new CharacterImpl(latest.current.options, { terrain: resolve(ground.source) })
      const rOpts = latest.current.ragdollOptions
      c.ragdoll.reset(rOpts?.appearance ? rOpts : { ...rOpts, appearance: c.options.appearance })
      return c
    },
    {
      dispose: (c) => c.dispose(),
      reset: (c) => {
        c.reset(latest.current.options)
        const rOpts = latest.current.ragdollOptions
        c.ragdoll.reset(rOpts?.appearance ? rOpts : { ...rOpts, appearance: c.options.appearance })
      },
      deps: [ground.key],
      ref
    }
  )
  useFrame((_, dt) => character?.update(dt))
  return character ? <primitive object={character.object} /> : null
}

/** A ref to a terrain mesh may fill after the character mounts: bake it on first use (no ground until then). */
function resolve(source: TerrainProp): Terrain | undefined {
  if (!source || typeof source === 'function' || !('current' in source)) return source
  let height: HeightFn | null = null
  return (x, z) => (height ??= source.current ? createHeightSampler(source.current) : null)?.(x, z) ?? NaN
}
