import { Suspense, useCallback, useEffect, useMemo, useRef } from 'react'
import { useThree } from '@react-three/fiber'
import { button, useControls } from 'leva'
import {
  Building,
  BuildingColliders,
  Carve,
  ConfigSet,
  Fill,
  Volume,
  WFCBuilding,
  applyTextureFilteringToLibrary,
  useVolume,
  type ConfigSetResource,
  type VolumeBuildingHandle,
  type VolumeController,
  type VolumePickMode
} from 'threejs-wave-function-collapse/react'
import { createGlobePatchGeometry } from '../../shared/globe'
import { createPlazaGroundMaterial, getDemoLoader } from '../../shared/shared'
import { DemoWorld, View, mount, useHud } from '../../shared/r3f-shared'
import {
  WFC_AMBIENT_GRASS,
  WFC_PAD_OFFSET,
  WFC_STAGE_Y,
  WFC_TERRAIN_CONFIG,
  WFC_TREES_CONFIG,
  trimWfcWorld
} from '../shared/site-scenery'

const STAGE_Y = WFC_STAGE_Y
const VOL_FLAT_PAD = { radius: 74, falloff: 140, elevation: STAGE_Y + WFC_PAD_OFFSET }
const VOL_CLEAR_CENTER: [number, number] = [6, 0]
const VOL_TARGET: [number, number, number] = [4, 7 + STAGE_Y, 0]
const VOL_EXCLUDE = (x: number, z: number) => Math.max(Math.abs(x - 6), Math.abs(z)) < 48

const NEIGHBOR_LOT: readonly (readonly [number, number])[] = [
  [0, 0],
  [21, 0],
  [21, 18],
  [0, 18]
]

const params = new URLSearchParams(location.search)
const configSetUrl = params.get('configset')

/** Core R3F voxel editor (~25 lines of JSX): click faces to add, Shift+click to carve, hover highlights via aTint. */
function VolumeEditorBuilding({
  seed,
  variant,
  tool,
  animateCollapse,
  showColliders,
  buildingRef,
  onStatusChange
}: {
  readonly seed: number
  readonly variant: string
  readonly tool: VolumePickMode
  readonly animateCollapse: boolean
  readonly showColliders: boolean
  readonly buildingRef: React.RefObject<VolumeBuildingHandle | null>
  readonly onStatusChange?: (status: string, progress: number) => void
}) {
  const volume = useVolume()
  return (
    <>
      <WFCBuilding
        ref={buildingRef}
        seed={seed}
        variant={variant}
        pickMode={tool}
        animateCollapse={animateCollapse}
        onPointPick={(p) => volume.toggle(p)}
        onStatusChange={(status, progress) => onStatusChange?.(status, progress)}
      />
      <BuildingColliders debug={showColliders} />
    </>
  )
}

function Scene() {
  const gl = useThree((s) => s.gl)
  const volumeRef = useRef<VolumeController | null>(null)
  const buildingRef = useRef<VolumeBuildingHandle | null>(null)
  const plazaMaterial = useMemo(() => createPlazaGroundMaterial({ tileScale: 1.35, streetZ: [11.5, 17.5] }), [])
  const plazaGeometry = useMemo(
    () => createGlobePatchGeometry(100, 48, () => STAGE_Y, { lift: 0, edgeDrop: 0.62, taperStart: 0.45 }),
    []
  )
  useEffect(
    () => () => {
      plazaGeometry.dispose()
      plazaMaterial.dispose()
    },
    [plazaGeometry, plazaMaterial]
  )
  const showGrid = params.has('grid')

  const configSetLoaderOptions = useMemo(
    () => ({
      renderer: gl,
      onProgress: (loaded: number, total: number, detail?: string) => {
        getDemoLoader()
          .task('configset', 35)
          .update(total > 0 ? loaded / total : 1, detail ?? `Loading configset (${loaded}/${total})…`)
      }
    }),
    [gl]
  )
  const handleConfigSetReady = useCallback(
    (resource: ConfigSetResource) => {
      applyTextureFilteringToLibrary(resource.library, gl)
      const loader = getDemoLoader()
      loader.task('configset', 35).done('ConfigSet ready')
      loader.task('volume-solve', 15).update(0.25, 'Solving volumetric building…')
    },
    [gl]
  )

  const { seed, variant, tool, animateCollapse, showColliders } = useControls(
    'Volume Editor',
    {
      tool: { value: 'auto' as VolumePickMode, options: ['auto', 'add', 'remove'] },
      seed: { value: 7, min: 1, max: 999, step: 1 },
      variant: {
        value: 'auto',
        options: ['auto', 'default', 'brownstone', 'limestone', 'industrial', 'concrete', 'slate']
      },
      animateCollapse: false,
      showColliders: false,
      Undo: button(() => void volumeRef.current?.undo()),
      Redo: button(() => void volumeRef.current?.redo()),
      Reset: button(() => void volumeRef.current?.reset())
    },
    { collapsed: true }
  )

  useHud(() => {
    const h = buildingRef.current
    if (!h) return 'threejs-wave-function-collapse · R3F volume editor · initializing…'
    const s = h.stats
    return [
      `threejs-wave-function-collapse · R3F volume editor (click add · shift+click carve · hover aTint)`,
      `status ${s.status} · progress ${(s.progress * 100).toFixed(0)}% · seed ${seed} · variant ${variant}`,
      `solve ${s.elapsedMs.toFixed(2)} ms · wfc spots ${s.wfcSpots} · pre-collapsed ${s.preCollapsedSpots} · multi-blocks ${s.multiBlocksPlaced}`,
      `occupied ${s.occupiedPoints} pts · colliders ${s.colliders} boxes · draw calls ${s.drawCalls} · instances ${s.instances}`
    ].join('\n')
  })

  return (
    <>
      <DemoWorld
        omit={[]}
        flatPad={VOL_FLAT_PAD}
        clearCenter={VOL_CLEAR_CENTER}
        clearRadius={50}
        exclude={VOL_EXCLUDE}
        trees={WFC_TREES_CONFIG}
        grass={WFC_AMBIENT_GRASS}
        terrain={WFC_TERRAIN_CONFIG}
        target={VOL_TARGET}
        extent={55}
        sunElevation={34}
        sunAzimuth={220}
        terrainWarmupMs={250}
        onReady={trimWfcWorld}
      />
      <View position={[38, 28 + STAGE_Y, 42]} target={[6, 7.5 + STAGE_Y, 0]} />

      <mesh position={[6, 0, 0]} receiveShadow geometry={plazaGeometry} material={plazaMaterial} />
      <mesh position={[6, STAGE_Y + 0.08, 11.35]} castShadow receiveShadow>
        <boxGeometry args={[90, 0.16, 0.34]} />
        <meshStandardMaterial color="#8d8a82" roughness={0.85} metalness={0.04} />
      </mesh>
      <mesh position={[6, STAGE_Y + 0.08, 17.65]} castShadow receiveShadow>
        <boxGeometry args={[90, 0.16, 0.34]} />
        <meshStandardMaterial color="#8d8a82" roughness={0.85} metalness={0.04} />
      </mesh>
      <gridHelper args={[72, 24, '#5a5f63', '#73787c']} position={[6, STAGE_Y + 0.015, 0]} visible={showGrid} />

      <Suspense fallback={null}>
        <ConfigSet src={configSetUrl} loaderOptions={configSetLoaderOptions} onReady={handleConfigSetReady}>
          <Volume ref={volumeRef} cell={[3, 3.2, 3]} dims={[16, 10, 16]} seed={seed} origin={[-8, STAGE_Y, 0]}>
            <Fill
              box={[
                [3, 0, 3],
                [12, 4, 12]
              ]}
            />
            <Carve
              box={[
                [6, 0, 6],
                [9, 4, 9]
              ]}
            />
            <Fill
              box={[
                [3, 5, 3],
                [12, 6, 5]
              ]}
            />
            <Fill
              box={[
                [3, 5, 6],
                [5, 5, 10]
              ]}
            />
            <Carve
              box={[
                [3, 0, 11],
                [4, 6, 12]
              ]}
            />
            <VolumeEditorBuilding
              seed={seed}
              variant={variant}
              tool={tool as VolumePickMode}
              animateCollapse={animateCollapse}
              showColliders={showColliders}
              buildingRef={buildingRef}
              onStatusChange={(status, progress) => {
                const task = getDemoLoader().task('volume-solve', 15)
                if (status === 'solved' || status === 'contradiction' || status === 'exhausted' || status === 'error') {
                  task.done('Building ready')
                } else if (status === 'solving') {
                  task.update(Math.max(0.25, progress), `Solving volumetric building (${Math.round(progress * 100)}%)…`)
                }
              }}
            />
          </Volume>

          <Building lot={NEIGHBOR_LOT} style="limestone" floors={[3, 6]} seed={seed + 2} origin={[26, STAGE_Y, -2]} />
        </ConfigSet>
      </Suspense>
    </>
  )
}

const hudEl = document.getElementById('hud')
if (hudEl) hudEl.textContent = 'threejs-wave-function-collapse · R3F volume editor · initializing…'

const startupLoader = getDemoLoader()
startupLoader.task('configset', 35, 'Loading volumetric configset…')
startupLoader.task('volume-solve', 15, 'Waiting for volumetric solver…')

mount(<Scene />, { fov: 44, near: 0.2, far: 350_000, position: [38, 28 + STAGE_Y, 42] })
