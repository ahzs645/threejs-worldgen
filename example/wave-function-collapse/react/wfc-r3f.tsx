import { useEffect, useMemo, useRef, useState } from 'react'
import { useThree } from '@react-three/fiber'
import { levaStore, useControls } from 'leva'
import {
  WFCBuilding,
  createSyntheticBuildingAssetLibrary,
  createSyntheticBuildingTileset,
  loadAssetLibrary,
  loadTilesetManifest,
  type AssetLibrary,
  type TilesetManifest,
  type Vec3,
  type WFCModelImpl
} from 'threejs-wave-function-collapse/react'
import { FOOTPRINT_PRESETS, buildFootprintPreset, panels, type FootprintPreset } from '../shared/wfc.panel'
import {
  WFC_AMBIENT_GRASS,
  WFC_PAD_OFFSET,
  WFC_STAGE_Y,
  WFC_TERRAIN_CONFIG,
  WFC_TREES_CONFIG,
  buildCourtyardPerimeterProps,
  trimWfcWorld
} from '../shared/site-scenery'
import { createGlobePatchGeometry } from '../../shared/globe'
import { createPlazaGroundMaterial, getDemoLoader } from '../../shared/shared'
import { DemoWorld, View, mount, useHud, useSpec, type V3 } from '../../shared/r3f-shared'

const spec = panels['threejs-wave-function-collapse']

const params = new URLSearchParams(location.search)
const fpParam = params.get('footprint') as FootprintPreset | null
const initialFootprint: FootprintPreset = fpParam && FOOTPRINT_PRESETS.includes(fpParam) ? fpParam : 'l-shape'
const seedParam = Number(params.get('seed'))
const initialSeed = Number.isInteger(seedParam) && seedParam > 0 ? seedParam : null
const initialVariant = params.get('variant')

const parseVec3Param = (raw: string | null): V3 | null => {
  if (!raw) return null
  const parts = raw.split(',').map(Number)
  return parts.length === 3 && parts.every(Number.isFinite) ? [parts[0], parts[1], parts[2]] : null
}
const initialCamPos: V3 = parseVec3Param(params.get('cam')) ?? [28, 22 + WFC_STAGE_Y, 30]
const initialCamTarget: V3 = parseVec3Param(params.get('target')) ?? [0, 6 + WFC_STAGE_Y, 0]
const WFC_FLAT_PAD = { radius: 56, falloff: 120, elevation: WFC_STAGE_Y + WFC_PAD_OFFSET }
const WFC_EXCLUDE = (x: number, z: number) => Math.max(Math.abs(x), Math.abs(z)) < 22

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const id = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms)
    promise.then(
      (v) => {
        clearTimeout(id)
        resolve(v)
      },
      (err) => {
        clearTimeout(id)
        reject(err)
      }
    )
  })
}

interface LoadedTilesetBundle {
  readonly manifest: TilesetManifest
  readonly library: AssetLibrary
  readonly usedFallback: boolean
  readonly loadedUrl: string | null
}

function resolveTilesetCandidates(): readonly string[] | null {
  const params = new URLSearchParams(location.search)
  const tilesetParam = params.get('tileset')
  if (params.has('synthetic') || tilesetParam === 'synthetic') return null
  if (tilesetParam) return [tilesetParam]
  return ['/assets/wfc/tileset.json']
}

function Scene() {
  const gl = useThree((s) => s.gl)
  const [bundle, setBundle] = useState<LoadedTilesetBundle | null>(null)

  useEffect(() => {
    let cancelled = false
    let ownedLibrary: AssetLibrary | null = null

    async function load() {
      const loader = getDemoLoader()
      const tilesetTask = loader.task('tileset', 35, 'Fetching WFC tileset manifest…')
      const solveTask = loader.task('wfc-solve', 15, 'Waiting for tileset…')
      try {
        const candidates = resolveTilesetCandidates()
        if (candidates) {
          for (const url of candidates) {
            try {
              const manifest = await withTimeout(loadTilesetManifest(url), 20_000, `Fetching ${url}`)
              const baseUrl = url.includes('/') ? url.slice(0, url.lastIndexOf('/') + 1) : ''
              const library = await withTimeout(
                loadAssetLibrary(manifest, {
                  baseUrl,
                  renderer: gl,
                  onProgress: (loaded, total, detail) => {
                    if (!cancelled) {
                      tilesetTask.update(
                        total > 0 ? loaded / total : 1,
                        detail ?? `Loading tileset (${loaded}/${total})…`
                      )
                    }
                  }
                }),
                25_000,
                'Loading WFC GLB tileset'
              )
              if (cancelled) {
                library.dispose()
                return
              }
              ownedLibrary = library
              tilesetTask.done('Tileset loaded')
              solveTask.update(0.25, 'Solving WFC building…')
              setBundle({ manifest, library, usedFallback: false, loadedUrl: url })
              return
            } catch {
              // Try next candidate or fall back to synthetic tileset.
            }
          }
        }
        const manifest = createSyntheticBuildingTileset()
        const library = createSyntheticBuildingAssetLibrary(manifest)
        if (cancelled) {
          library.dispose()
          return
        }
        ownedLibrary = library
        tilesetTask.done('Synthetic tileset ready')
        solveTask.update(0.25, 'Solving WFC building…')
        setBundle({ manifest, library, usedFallback: true, loadedUrl: null })
      } catch (err) {
        if (!cancelled) loader.fail(err)
      }
    }

    void load()
    return () => {
      cancelled = true
      ownedLibrary?.dispose()
      setBundle(null)
    }
  }, [gl])

  const wfc = useSpec('WFCModel', spec.WFCModel)
  const { footprintPreset } = useControls('Sandbox', {
    footprintPreset: { value: initialFootprint, options: [...FOOTPRINT_PRESETS] }
  })

  useEffect(() => {
    if (initialSeed !== null) levaStore.setValueAtPath('WFCModel.seed', initialSeed, false)
    if (initialVariant) levaStore.setValueAtPath('WFCModel.materialVariant', initialVariant, false)
  }, [])

  const size = useMemo<Vec3>(() => {
    const raw = (wfc.size as Vec3 | undefined) ?? [10, 5, 10]
    return [
      Math.max(3, Math.min(20, Math.round(raw[0]))),
      Math.max(2, Math.min(12, Math.round(raw[1]))),
      Math.max(3, Math.min(20, Math.round(raw[2])))
    ]
  }, [wfc.size])

  const footprint = useMemo(() => buildFootprintPreset(footprintPreset, size), [footprintPreset, size])
  const modelRef = useRef<WFCModelImpl | null>(null)

  const formatHud = (m: WFCModelImpl | null, activeBundle: LoadedTilesetBundle | null): string => {
    if (!activeBundle || !m) return 'loading tileset…'
    const s = m.stats()
    const sourceLabel = activeBundle.usedFallback
      ? `synthetic (${activeBundle.manifest.tiles.length} base tiles → ${m.solver.compiled.protoCount} rotated)`
      : `${activeBundle.manifest.name} (real GLBs · ${activeBundle.manifest.tiles.length} base tiles → ${m.solver.compiled.protoCount} rotated)`
    return [
      `threejs-wave-function-collapse · R3F · ${sourceLabel}`,
      `grid ${size[0]}×${size[1]}×${size[2]} · footprint ${footprintPreset} · seed ${wfc.seed} · palette ${s.materialVariant} · status ${s.status}`,
      `solve ${s.solveMs.toFixed(2)} ms · steps ${s.steps} · backtracks ${s.backtracks} · restarts ${s.restarts}`,
      `placements ${s.placements} · draw calls ${s.drawCalls} · instances ${s.instances}`
    ].join('\n')
  }

  useHud(() => formatHud(modelRef.current, bundle))

  const plazaGeo = useMemo(
    () => createGlobePatchGeometry(46, 48, () => WFC_STAGE_Y, { lift: 0, edgeDrop: 0.52, taperStart: 0.41 }),
    []
  )
  const plazaMat = useMemo(() => createPlazaGroundMaterial({ tileScale: 1.25 }), [])
  const plazaProps = useMemo(() => buildCourtyardPerimeterProps(WFC_STAGE_Y, 18, 16.2), [])
  useEffect(
    () => () => {
      plazaGeo.dispose()
      plazaMat.dispose()
    },
    [plazaGeo, plazaMat]
  )

  return (
    <>
      <DemoWorld
        omit={[]}
        exposure={1}
        flatPad={WFC_FLAT_PAD}
        clearRadius={23}
        exclude={WFC_EXCLUDE}
        trees={WFC_TREES_CONFIG}
        grass={WFC_AMBIENT_GRASS}
        terrain={WFC_TERRAIN_CONFIG}
        target={initialCamTarget}
        extent={45}
        sunElevation={34}
        sunAzimuth={220}
        terrainWarmupMs={1200}
        onReady={trimWfcWorld}
      />
      <View position={initialCamPos} target={initialCamTarget} />
      <mesh geometry={plazaGeo} material={plazaMat} receiveShadow />
      <primitive object={plazaProps} />
      <gridHelper
        args={[45, 15, '#444b48', '#606662']}
        position={[0, WFC_STAGE_Y + 0.015, 0]}
        visible={params.has('grid')}
      />
      {bundle && (
        <group position={[0, WFC_STAGE_Y, 0]}>
          <WFCBuilding
            ref={modelRef}
            manifest={bundle.manifest}
            library={bundle.library}
            {...wfc}
            size={size}
            footprint={footprint}
            onReady={(readyModel) => {
              if (readyModel) {
                getDemoLoader().task('wfc-solve', 15).done('Building ready')
                const el = document.getElementById('hud')
                if (el) el.textContent = formatHud(readyModel, bundle)
              }
            }}
          />
        </group>
      )}
    </>
  )
}

const hudEl = document.getElementById('hud')
if (hudEl) hudEl.textContent = 'loading tileset…'

const startupLoader = getDemoLoader()
startupLoader.task('tileset', 35, 'Loading WFC tileset…')
startupLoader.task('wfc-solve', 15, 'Waiting for tileset…')

mount(<Scene />, { fov: 48, near: 0.2, far: 350_000, position: initialCamPos })
