/**
 * React Three Fiber entry point: `<Tree>` (one generated tree, for hero placement) and `<Forest>` (species scattered
 * over terrain with LODs and impostors), plus everything from `threejs-trees`.
 *
 * @module threejs-trees/react
 */
import { useEffect, useRef, useState } from 'react'
import { useFrame, useThree, type ThreeElements } from '@react-three/fiber'
import type { DirectionalLight, Renderer } from 'three/webgpu'
import { disposeLayers, type ScatterLayer } from 'threejs-scatter'
import { Scatter, type ScatterProps } from 'threejs-scatter/react'
import { bakeVegetationImpostors, createVegetationLayers, type VegetationOptions } from './layers.ts'
import {
  createBarkMaterial,
  createFruitMaterial,
  createLeafMaterial,
  setTreeEnvironment,
  type TreeEnvironment,
  type WeatherInputs
} from './materials.ts'
import { species as presets, type SpeciesName, type TreeParams } from './species.ts'
import { generateTree } from './tree.ts'

export * from './index.ts'

/** Props of `<Tree>`: which tree to generate, plus any `<group>` prop (position, rotation, scale, …). */
export type TreeProps = Omit<ThreeElements['group'], 'children'> & {
  /** Species preset to start from. */
  species?: SpeciesName
  /** Overrides on top of the preset. */
  params?: Partial<TreeParams>
  /** Variant seed: same seed, same tree. */
  seed?: number
  /** 1 = full detail; lower = fewer segments and leaves. */
  detail?: number
  /** Whether the tree casts shadows. */
  castShadow?: boolean
  /** Whether the tree receives shadows. */
  receiveShadow?: boolean
  /** Weather inputs for its materials (read when the tree is generated); defaults follow the global `treeUniforms`. */
  weather?: WeatherInputs
}

/**
 * One generated tree, for hero placement. Regenerates when `species`, `params`, `seed` or `detail` change.
 *
 * @example
 * ```tsx
 * <Tree species="oak" seed={7} position={[0, 0, -10]} />
 * ```
 */
export function Tree({
  species = 'oak',
  params,
  seed = 1,
  detail = 1,
  castShadow = true,
  receiveShadow = true,
  weather,
  ...group
}: TreeProps): React.JSX.Element | null {
  const key = JSON.stringify([species, params, seed, detail])
  const latest = useRef({ species, params, seed, detail, weather })
  latest.current = { species, params, seed, detail, weather }
  const [built, setBuilt] = useState<{
    parts: { geometry: ReturnType<typeof generateTree>['trunk']; material: ReturnType<typeof createBarkMaterial> }[]
    materials: ReturnType<typeof createBarkMaterial>[]
  } | null>(null)
  useEffect(() => {
    const { species: sp, params: pa, seed: sd, detail: dt, weather: w } = latest.current
    const p = { ...presets[sp], ...pa }
    const o = { weather: w }
    // One single-material mesh per part (bark / leaves / fruit). Not one mesh with a material array: three.js shadow
    // passes key render objects by object, so the parts would share one and rebuild its GPU bindings every frame.
    const tree = generateTree(p, sd, { detail: dt })
    const materials = [createBarkMaterial(p, o), createLeafMaterial(p, o), createFruitMaterial(p, o)]
    const made = {
      parts: [tree.trunk, tree.leaves, tree.fruit].flatMap((geometry, i) =>
        geometry ? [{ geometry, material: materials[i] }] : []
      ),
      materials
    }
    setBuilt(made)
    return () => {
      for (const part of made.parts) part.geometry.dispose()
      for (const m of made.materials) m.dispose()
      setBuilt(null)
    }
  }, [key])
  if (!built) return null
  return (
    <group {...group}>
      {built.parts.map((part, i) => (
        <mesh
          key={i}
          geometry={part.geometry}
          material={part.material}
          castShadow={castShadow}
          receiveShadow={receiveShadow}
        />
      ))}
    </group>
  )
}

/** Props of `<Forest>`: the vegetation set plus every `<Scatter>` prop except `layers`. */
export type ForestProps = Omit<ScatterProps, 'layers'> &
  Omit<VegetationOptions, 'renderer'> & {
    /** Octahedral impostors for far levels, baked with the R3F renderer once the forest has drawn (WebGPURenderer). */
    impostors?: boolean
    /** Wind for all tree materials. The sun defaults to the first DirectionalLight in the scene. */
    environment?: TreeEnvironment
  }

/**
 * Species scattered over terrain around the camera: wraps `createVegetationLayers` and `<Scatter>`. `seed` drives both
 * the variants' shapes and their placement. Changing the species list regenerates the layers; other props apply live.
 *
 * @example
 * ```tsx
 * <Forest terrain={ground} species={[{ name: 'spruce', density: 0.7 }, { name: 'birch', density: 0.2 }]} />
 * ```
 */
export function Forest({
  species,
  variants,
  seed,
  density,
  lodDistances,
  farTriangles,
  crossfade,
  simplifiedDetail,
  impostor,
  castShadow,
  weather,
  impostors = true,
  environment,
  ...scatter
}: ForestProps): React.JSX.Element | null {
  const gl = useThree((s) => s.gl)
  const scene = useThree((s) => s.scene)
  const [layers, setLayers] = useState<ScatterLayer[] | null>(null)
  const latest = useRef({ species, density })
  latest.current = { species, density }
  const key = JSON.stringify([
    species,
    variants,
    seed,
    lodDistances,
    farTriangles,
    crossfade,
    simplifiedDetail,
    impostor,
    castShadow,
    impostors,
    !!density
  ])

  useEffect(() => {
    let cancelled = false
    let made: ScatterLayer[] | null = null
    const userDensity = latest.current.density
    const bakeWith =
      impostors && (gl as unknown as { isWebGPURenderer?: boolean }).isWebGPURenderer
        ? (gl as unknown as Renderer)
        : null
    createVegetationLayers({
      species: latest.current.species,
      variants,
      seed,
      // A function is read through `latest`, so a new one applies without rebuilding; a rule spec is data.
      density:
        typeof userDensity === 'function'
          ? (name, x, z) => {
              const d = latest.current.density
              return (typeof d === 'function' ? d : userDensity)(name, x, z)
            }
          : (userDensity ?? null),
      lodDistances,
      farTriangles,
      crossfade,
      simplifiedDetail,
      impostor,
      castShadow,
      weather
    }).then(async (l) => {
      if (cancelled) return disposeLayers(l)
      made = l
      setLayers(l)
      if (!bakeWith) return
      // Impostors are baked once the forest has drawn, so they never delay it (common 105).
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      if (!cancelled && (await bakeVegetationImpostors(l, bakeWith, () => cancelled)) && !cancelled) setLayers([...l])
    })
    return () => {
      cancelled = true
      if (made) disposeLayers(made)
      setLayers(null)
    }
  }, [key, gl])

  const sun = useRef<DirectionalLight | null>(null)
  useFrame(() => {
    if (!environment?.sun && !sun.current)
      scene.traverse((o) => {
        if (!sun.current && (o as DirectionalLight).isDirectionalLight) sun.current = o as DirectionalLight
      })
    setTreeEnvironment({ ...environment, sun: environment?.sun ?? sun.current })
  })

  return layers ? <Scatter {...scatter} seed={seed} layers={layers} /> : null
}
