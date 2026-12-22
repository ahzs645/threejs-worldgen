import { useEffect, useMemo, useRef, useState } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { GraphGrammarModel } from 'threejs-wave-function-collapse/react'
import { applyCleanChromeFromSearch, getDemoLoader } from '../../shared/shared'
import type { DemoWorld as DemoWorldHandle } from '../../shared/demo-world'
import { DemoWorld, View, mount, useHud, type V3 } from '../../shared/r3f-shared'
import {
  WFC_AMBIENT_GRASS,
  WFC_PAD_OFFSET,
  WFC_TERRAIN_CONFIG,
  WFC_TREES_CONFIG,
  trimWfcWorld
} from '../shared/site-scenery'
import {
  GRAMMAR_CAMERA,
  GRAMMAR_CLEAR_RADIUS,
  GRAMMAR_EXPOSURE,
  GRAMMAR_SKY,
  GRAMMAR_TERRAIN_WARMUP_MS,
  applyGrammarShadowRange,
  bindGrammarToolbar,
  createGrammarSite,
  formatGrammarHud,
  frameGrammarCamera,
  getGrammar,
  grammarModelOptions,
  grammarSiteClearBox,
  readGrammarUrlState,
  type GrammarControlsLike,
  type SiteClearBox
} from '../shared/grammar-scene'

/**
 * React Three Fiber version of `../vanilla/grammar.ts` (grid-free graph grammars, ticket 44): same scene, toolbar,
 * HUD and URL params. The package has no React component for `GraphGrammarModel`, so `<GrammarBuilding>` here
 * wraps the imperative model; the toolbar is the three.js page's DOM bar, bound through `bindGrammarToolbar`.
 */

const isClean = applyCleanChromeFromSearch()
const { state, variant, closeup, tilesetUrls } = readGrammarUrlState()
const CAMERA_POSITION: V3 = [...GRAMMAR_CAMERA.position]
const CAMERA_TARGET: V3 = [...GRAMMAR_CAMERA.target]
const FLAT_PAD = { radius: 48, falloff: 115, elevation: WFC_PAD_OFFSET }

interface LoadedGrammar {
  /** First model; owns the asset library every later preset model reuses. */
  readonly base: GraphGrammarModel
  readonly usedFallback: boolean
  readonly clearBox: SiteClearBox
}

function Scene() {
  const camera = useThree((s) => s.camera)
  const controls = useThree((s) => s.controls) as unknown as GrammarControlsLike | null
  const [loaded, setLoaded] = useState<LoadedGrammar | null>(null)
  const [world, setWorld] = useState<DemoWorldHandle | null>(null)
  const [model, setModel] = useState<GraphGrammarModel | null>(null)
  const modelRef = useRef<GraphGrammarModel | null>(null)
  modelRef.current = model

  const site = useMemo(() => createGrammarSite(isClean), [])
  useEffect(() => () => site.dispose(), [site])

  // Load the tileset (or synthetic fallback) and synthesize the initial model before the world, so the
  // vegetation exclusion box fits the preset as on the three.js page.
  useEffect(() => {
    let cancelled = false
    let owned: GraphGrammarModel | null = null
    const task = getDemoLoader().task('grammar', 45, 'Loading architectural grammar assets…')
    GraphGrammarModel.createWithFallback(
      getGrammar(state.preset),
      tilesetUrls,
      grammarModelOptions(state, variant),
      undefined,
      {
        onProgress: (loaded, total, detail) => {
          if (!cancelled) {
            task.update(total > 0 ? loaded / total : 1, detail ?? `Loading grammar tileset (${loaded}/${total})…`)
          }
        }
      }
    )
      .then(({ model: base, usedFallback }) => {
        if (cancelled) {
          base.dispose()
          return
        }
        owned = base
        task.done('Graph grammar synthesized')
        setLoaded({ base, usedFallback, clearBox: grammarSiteClearBox(base) })
        setModel(base)
      })
      .catch((err) => {
        if (!cancelled) getDemoLoader().fail(err)
      })
    return () => {
      cancelled = true
      const current = modelRef.current
      if (current && current !== owned) {
        current.dispose()
        owned?.library.dispose()
      } else owned?.dispose()
      setLoaded(null)
      setModel(null)
    }
  }, [])

  // Once the world is up: frame the camera, then drive the model from the toolbar like the three.js page.
  useEffect(() => {
    if (!loaded || !world || !controls) return
    const rebuildSite = () => {
      const range = modelRef.current && site.rebuild(modelRef.current, loaded.clearBox)
      if (range) applyGrammarShadowRange(world, range)
    }
    const frame = () => {
      if (modelRef.current && frameGrammarCamera(modelRef.current, closeup, camera, controls)) rebuildSite()
    }
    frame()
    return bindGrammarToolbar(state, (partial, change) => {
      const current = modelRef.current
      if (!current) return
      if (change === 'preset') {
        // Reuse the loaded AssetLibrary across preset switches; the base model keeps owning it.
        const next = new GraphGrammarModel(
          getGrammar(state.preset),
          loaded.base.library,
          { ...grammarModelOptions(state, variant), decorationCatalog: loaded.base.options.decorationCatalog },
          undefined,
          false,
          loaded.usedFallback
        )
        if (current === loaded.base) {
          current.object.clear()
          current.view.dispose()
        } else current.dispose()
        modelRef.current = next
        setModel(next)
        frame()
        return
      }
      current.set(partial)
      if (change === 'site') rebuildSite()
      else if (change === 'frame') frame()
    })
  }, [loaded, world, controls, camera, site])

  useHud(() =>
    modelRef.current && loaded
      ? formatGrammarHud(modelRef.current, state, loaded.usedFallback)
      : 'loading grid-free graph grammar…'
  )
  useFrame(() => modelRef.current?.update())

  return (
    <>
      {loaded && (
        <DemoWorld
          omit={[]}
          flatPad={FLAT_PAD}
          clearRadius={GRAMMAR_CLEAR_RADIUS}
          exclude={(x, z) =>
            x >= loaded.clearBox.minX &&
            x <= loaded.clearBox.maxX &&
            z >= loaded.clearBox.minZ &&
            z <= loaded.clearBox.maxZ
          }
          trees={WFC_TREES_CONFIG}
          grass={WFC_AMBIENT_GRASS}
          terrain={WFC_TERRAIN_CONFIG}
          sky={GRAMMAR_SKY}
          sunElevation={GRAMMAR_SKY.elevation}
          sunAzimuth={GRAMMAR_SKY.azimuth}
          extent={GRAMMAR_SKY.shadowRange}
          exposure={GRAMMAR_EXPOSURE}
          terrainWarmupMs={GRAMMAR_TERRAIN_WARMUP_MS}
          onReady={(handle) => {
            trimWfcWorld(handle)
            setWorld(handle)
          }}
        />
      )}
      <View position={CAMERA_POSITION} target={CAMERA_TARGET} />
      <primitive object={site.object} />
      {model && <primitive object={model.object} />}
    </>
  )
}

const startupLoader = getDemoLoader()
startupLoader.task('grammar', 45, 'Loading architectural grammar assets…')
startupLoader.task('world', 60, 'Waiting for grammar model…')

mount(
  <Scene />,
  { fov: GRAMMAR_CAMERA.fov, near: GRAMMAR_CAMERA.near, far: 350_000, position: CAMERA_POSITION },
  { toneMappingExposure: GRAMMAR_EXPOSURE }
)
