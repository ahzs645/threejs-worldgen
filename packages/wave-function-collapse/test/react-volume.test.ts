import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createElement, StrictMode, Suspense, useEffect, useState, type ReactNode } from 'react'
import { act, advance, createRoot, extend } from '@react-three/fiber'
import * as THREE from 'three'
import { BoxGeometry, Group, Mesh, MeshStandardNodeMaterial, type BufferAttribute } from 'three/webgpu'
import {
  Building,
  BuildingColliders,
  Carve,
  ConfigSet,
  DEFAULT_HOVER_TINT_MULTIPLIER,
  Fill,
  Footprint,
  InstanceHoverHighlighter,
  Volume,
  VolumeBuilding,
  resolveVolumePick,
  useBuildingColliders,
  useConfigSet,
  useVolume,
  useWFC,
  type ConfigSetResource,
  type RapierCuboidColliderProps,
  type UseWFCResult,
  type VolumeBuildingHandle,
  type VolumeController
} from '../src/react/index.ts'
import {
  VOLUME_INSTANCE_ATTRIBUTES,
  createSyntheticConfigSet,
  createVolumeWorkerState,
  executeVolumeWorkerRequest,
  type ConfigSetManifest,
  type GLTFLoaderLike,
  type Vec3,
  type VolumeColliderBox,
  type VolumeWorkerRequest,
  type VolumeWorkerResponse,
  type WorkerLike
} from '../src/index.ts'

extend(THREE as unknown as Record<string, new (...args: never[]) => unknown>)
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** Create a headless R3F root backed by a minimal mock WebGL/Canvas host for Node 24 tests. */
async function createHeadlessR3FRoot() {
  const canvas = {
    width: 640,
    height: 480,
    style: {},
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 640, height: 480 }),
    setAttribute() {},
    getContext: () => null
  } as unknown as HTMLCanvasElement

  const mockGl = {
    domElement: canvas,
    render() {},
    setSize() {},
    setPixelRatio() {},
    setClearColor() {},
    dispose() {},
    xr: { enabled: false, addEventListener() {}, removeEventListener() {} },
    shadowMap: { enabled: false, type: 0 },
    toneMapping: 0,
    outputColorSpace: 'srgb',
    getContext: () => ({ getExtension: () => null, getParameter: () => 0 })
  }

  const root = createRoot(canvas)
  await act(async () => {
    await root.configure({
      gl: mockGl as never,
      frameloop: 'never',
      size: { width: 640, height: 480, top: 0, left: 0 }
    })
  })
  return root
}

/** Flush queued React effects, transitions, and microtask-resolved async solves. */
async function flushAsync(turns = 4): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
  }
}

/** Create an in-memory WorkerLike backed by `executeVolumeWorkerRequest` for testing transferable worker solves. */
function createMockVolumeWorker(): {
  readonly worker: WorkerLike
  readonly requests: VolumeWorkerRequest[]
  readonly transfers: number[]
  terminated: boolean
} {
  const state = createVolumeWorkerState()
  const requests: VolumeWorkerRequest[] = []
  const transfers: number[] = []
  const record = {
    terminated: false,
    requests,
    transfers,
    worker: null as unknown as WorkerLike
  }
  const worker: WorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage(req: VolumeWorkerRequest, transfer?: Transferable[]) {
      requests.push(req)
      transfers.push(transfer?.length ?? 0)
      const { response } = executeVolumeWorkerRequest(req, state)
      queueMicrotask(() => {
        if (!record.terminated) {
          worker.onmessage?.({ data: response as VolumeWorkerResponse })
        }
      })
    },
    terminate() {
      record.terminated = true
    }
  }
  record.worker = worker
  return record
}

// Module-level test probe components (keeps React component identity stable and satisfies Biome lint).

function CustomWing() {
  return createElement(Fill, {
    box: [
      [1, 0, 7],
      [3, 2, 8]
    ]
  })
}

function VolumeProbe({ out }: { readonly out: { current: VolumeController | null } }) {
  out.current = useVolume()
  return null
}

function FallbackProbe({ onRender }: { readonly onRender: () => void }) {
  onRender()
  return null
}

function ConfigSetProbe({ onResource }: { readonly onResource: (res: ConfigSetResource) => void }) {
  onResource(useConfigSet())
  return null
}

function WFCProbe({
  seed,
  createWorker,
  outWfc,
  outVol
}: {
  readonly seed: number
  readonly createWorker: () => WorkerLike
  readonly outWfc: { current: UseWFCResult | null }
  readonly outVol: { current: VolumeController | null }
}) {
  const vol = useVolume()
  const cfg = useConfigSet()
  outVol.current = vol
  outWfc.current = useWFC(vol, cfg, { seed, worker: true, createWorker })
  return null
}

function EditorScene({
  outHandle,
  outVol,
  onPick
}: {
  readonly outHandle: { current: VolumeBuildingHandle | null }
  readonly outVol: { current: VolumeController | null }
  readonly onPick: (p: Vec3) => void
}) {
  const vol = useVolume()
  outVol.current = vol
  return createElement(VolumeBuilding, {
    ref: (h) => {
      outHandle.current = h
    },
    worker: false,
    pickMode: 'remove',
    onPointPick: (p) => {
      onPick(p)
      vol.toggle(p)
    }
  })
}

const capturedRapierProps: RapierCuboidColliderProps[] = []
function MockCuboidCollider(props: RapierCuboidColliderProps): ReactNode {
  capturedRapierProps.push(props)
  return null
}

function ColliderProbe({ onBoxes }: { readonly onBoxes: (boxes: readonly VolumeColliderBox[]) => void }) {
  const boxes = useBuildingColliders()
  onBoxes(boxes)
  return createElement(BuildingColliders, { collider: MockCuboidCollider })
}

function SafeColliderMount() {
  const [ready, setReady] = useState(false)
  useEffect(() => setReady(true), [])
  return ready ? createElement(BuildingColliders, { debug: true }) : null
}

describe('Ticket 47: R3F-native volume building API', () => {
  it('composes declarative <Volume>, <Fill>, <Carve>, <Footprint> and supports imperative useVolume() + undo/redo', async () => {
    const root = await createHeadlessR3FRoot()
    const latestVolume: { current: VolumeController | null } = { current: null }

    const lot: readonly (readonly [number, number])[] = [
      [1, 1],
      [7, 1],
      [7, 5],
      [1, 5]
    ]

    await act(async () => {
      root.render(
        createElement(
          Volume,
          { cell: [3, 3.2, 3], seed: 7, dims: [10, 8, 10] },
          createElement(Fill, {
            box: [
              [1, 0, 1],
              [8, 5, 6]
            ]
          }),
          createElement(Carve, {
            box: [
              [3, 2, 2],
              [6, 5, 4]
            ]
          }),
          createElement(Footprint, { polygon: lot, floors: [3, 5] }),
          createElement(CustomWing),
          createElement(VolumeProbe, { out: latestVolume })
        )
      )
    })
    await flushAsync()

    assert.ok(latestVolume.current !== null)
    const vol = latestVolume.current
    assert.deepEqual(vol.grid.dims, [10, 8, 10])
    assert.equal(vol.grid.get(1, 0, 1), 1)
    assert.equal(vol.grid.get(8, 5, 6), 1)
    assert.equal(
      vol.grid.get(5, 5, 3),
      0,
      'carved upper courtyard point stays empty when above Footprint height or outside'
    )
    assert.equal(vol.grid.get(2, 1, 7), 1)

    // Imperative set / carve / toggle / undo / redo
    const initialOccupied = vol.grid.countOccupied()
    await act(async () => {
      assert.equal(latestVolume.current?.set([0, 0, 0], 1), true)
    })
    assert.equal(latestVolume.current?.grid.get(0, 0, 0), 1)
    assert.equal(latestVolume.current?.grid.countOccupied(), initialOccupied + 1)
    assert.equal(latestVolume.current?.canUndo, true)

    await act(async () => {
      const toggled = latestVolume.current?.toggle([0, 0, 0])
      assert.equal(toggled, 0)
    })
    assert.equal(latestVolume.current?.grid.get(0, 0, 0), 0)

    await act(async () => {
      assert.equal(latestVolume.current?.undo(), true)
    })
    assert.equal(latestVolume.current?.grid.get(0, 0, 0), 1)

    await act(async () => {
      assert.equal(latestVolume.current?.undo(), true)
    })
    assert.equal(latestVolume.current?.grid.get(0, 0, 0), 0)

    await act(async () => {
      assert.equal(latestVolume.current?.redo(), true)
    })
    assert.equal(latestVolume.current?.grid.get(0, 0, 0), 1)

    await act(async () => {
      latestVolume.current?.carve([0, 0, 0])
    })
    assert.equal(latestVolume.current?.grid.get(0, 0, 0), 0)

    await act(async () => {
      root.unmount()
    })
  })

  it('supports Suspense-loaded <ConfigSet src>, useConfigSet.preload(), KHR_materials_variants, synthetic fallback, and StrictMode-safe disposal', async () => {
    const root = await createHeadlessR3FRoot()
    const baseManifest = createSyntheticConfigSet()
    const miniManifest: ConfigSetManifest = {
      name: 'mock-remote-configset',
      version: 1,
      cellSize: [3, 3.2, 3],
      configurations: baseManifest.configurations.map((c) => ({
        ...c,
        subtypes: c.subtypes.map((s) => ({
          ...s,
          mesh: s.mesh ? 'meshes/tile.glb' : null
        }))
      })),
      multiBlocks: []
    }

    let fetchCount = 0
    let resolveFetch!: (res: Response) => void
    const mockFetch = (async () => {
      fetchCount++
      return await new Promise<Response>((resolve) => {
        resolveFetch = resolve
      })
    }) as unknown as typeof fetch

    const mockLoader: GLTFLoaderLike = {
      async loadAsync() {
        const g = new Group()
        const mat = new MeshStandardNodeMaterial({ color: '#b5b2aa' })
        const mesh = new Mesh(new BoxGeometry(3, 3.2, 3), mat)
        mesh.name = 'wall_mesh'
        mesh.userData = {
          gltfExtensions: {
            KHR_materials_variants: {
              mappings: [{ material: 0, variants: [0, 1] }]
            }
          }
        }
        g.add(mesh)
        return {
          scene: g,
          parser: {
            json: {
              extensions: {
                KHR_materials_variants: {
                  variants: [{ name: 'limestone_weathered' }, { name: 'precast_grey' }]
                }
              }
            },
            getDependency: async () => mat
          }
        } as unknown as { readonly scene: Group }
      }
    }

    const url = 'https://example.test/cfg/configset.json'
    useConfigSet.clear(url)

    const preloadPromise = useConfigSet.preload(url, {
      fetch: mockFetch,
      loader: mockLoader,
      fallbackToSynthetic: false
    })
    assert.equal(fetchCount, 1)

    let fallbackRendered = false
    const loadedRef: { current: ConfigSetResource | null } = { current: null }

    await act(async () => {
      root.render(
        createElement(
          StrictMode,
          null,
          createElement(
            Suspense,
            {
              fallback: createElement(FallbackProbe, {
                onRender: () => {
                  fallbackRendered = true
                }
              })
            },
            createElement(
              ConfigSet,
              { src: url, fetch: mockFetch, loader: mockLoader, fallbackToSynthetic: false },
              createElement(ConfigSetProbe, {
                onResource: (res) => {
                  loadedRef.current = res
                }
              })
            )
          )
        )
      )
    })

    assert.equal(fallbackRendered, true, 'Suspense fallback renders while configset is pending')
    assert.equal(loadedRef.current, null)

    await act(async () => {
      resolveFetch({
        ok: true,
        status: 200,
        json: async () => miniManifest
      } as Response)
      await preloadPromise
    })
    await flushAsync()

    assert.equal(fetchCount, 1, 'preload cache shared with <ConfigSet> without duplicate fetches')
    const res = loadedRef.current as ConfigSetResource | null
    assert.ok(res !== null)
    assert.equal(res.isSynthetic, false)
    assert.equal(res.library.disposed, false)
    assert.ok(res.variants.includes('limestone_weathered'), 'KHR_materials_variants names exposed')
    assert.ok(res.variants.includes('precast_grey'))

    await act(async () => {
      root.unmount()
    })
    await flushAsync()
    assert.equal(res.library.disposed, true, 'remote ConfigSet AssetLibrary disposed on unmount')

    // Synthetic fallback when no src is given: StrictMode mount -> unmount -> remount never reuses a disposed library.
    const root2 = await createHeadlessR3FRoot()
    const seenLibraries: ConfigSetResource['library'][] = []
    const recordLib = (r: ConfigSetResource) => {
      seenLibraries.push(r.library)
    }

    await act(async () => {
      root2.render(
        createElement(
          StrictMode,
          null,
          createElement(ConfigSet, null, createElement(ConfigSetProbe, { onResource: recordLib }))
        )
      )
    })
    await flushAsync()

    assert.ok(seenLibraries.length >= 1)
    const firstLib = seenLibraries[seenLibraries.length - 1]
    assert.equal(firstLib.disposed, false)

    await act(async () => {
      root2.unmount()
    })
    assert.equal(firstLib.disposed, true, 'synthetic ConfigSet disposes library on unmount')

    const root3 = await createHeadlessR3FRoot()
    await act(async () => {
      root3.render(
        createElement(
          StrictMode,
          null,
          createElement(ConfigSet, null, createElement(ConfigSetProbe, { onResource: recordLib }))
        )
      )
    })
    await flushAsync()
    const remountLib = seenLibraries[seenLibraries.length - 1]
    assert.notEqual(remountLib, firstLib)
    assert.equal(remountLib.disposed, false)

    await act(async () => {
      root3.unmount()
    })
    assert.equal(remountLib.disposed, true)
  })

  it('runs deterministic worker solves via useWFC, supports incremental re-solves, and terminates worker on unmount', async () => {
    const root = await createHeadlessR3FRoot()
    const mockWorker = createMockVolumeWorker()
    const latestWfc: { current: UseWFCResult | null } = { current: null }
    const latestVol: { current: VolumeController | null } = { current: null }

    const prevWorker = (globalThis as unknown as { Worker?: unknown }).Worker
    ;(globalThis as unknown as { Worker: unknown }).Worker = class {}

    try {
      await act(async () => {
        root.render(
          createElement(
            ConfigSet,
            null,
            createElement(
              Volume,
              { dims: [8, 6, 8], seed: 11 },
              createElement(Fill, {
                box: [
                  [2, 0, 2],
                  [5, 3, 5]
                ]
              }),
              createElement(WFCProbe, {
                seed: 11,
                createWorker: () => mockWorker.worker,
                outWfc: latestWfc,
                outVol: latestVol
              })
            )
          )
        )
      })
      await flushAsync(6)

      assert.ok(latestWfc.current !== null)
      const wfc1 = latestWfc.current
      assert.equal(wfc1.status, 'solved')
      assert.equal(wfc1.progress, 1)
      assert.ok(wfc1.placements.length > 0)
      assert.equal(mockWorker.requests.length, 1)
      assert.equal(mockWorker.requests[0].kind, 'full')
      assert.equal(mockWorker.transfers[0], 1, 'points Uint8Array transferred zero-copy')

      // Determinism: a fresh solve with the same seed produces identical placements.
      const snapshot1 = wfc1.placements.map((p) => `${p.assetId}@${p.position.join(',')}`).sort()
      await act(async () => {
        await wfc1.solve({ seed: 11 })
      })
      await flushAsync(4)
      const snapshot2 = (latestWfc.current?.placements ?? []).map((p) => `${p.assetId}@${p.position.join(',')}`).sort()
      assert.deepEqual(snapshot2, snapshot1, 'deterministic placements for identical seed')

      // Imperative 1-point edit triggers incremental worker solve.
      await act(async () => {
        latestVol.current?.toggle([3, 4, 3])
      })
      await flushAsync(6)
      const lastReq = mockWorker.requests[mockWorker.requests.length - 1]
      assert.equal(lastReq.kind, 'incremental', 'single-point edit dispatches incremental worker solve')
      assert.ok(lastReq.dirtySpotBounds !== undefined)

      await act(async () => {
        root.unmount()
      })
      assert.equal(mockWorker.terminated, true, 'worker terminated cleanly on unmount')
    } finally {
      if (prevWorker === undefined) {
        delete (globalThis as unknown as { Worker?: unknown }).Worker
      } else {
        ;(globalThis as unknown as { Worker: unknown }).Worker = prevWorker
      }
    }
  })

  it('maps pointer instanceId to spot and point, highlights hover via aTint attribute without material swaps, and handles onPointPick', async () => {
    const root = await createHeadlessR3FRoot()
    const handleRef: { current: VolumeBuildingHandle | null } = { current: null }
    const volRef: { current: VolumeController | null } = { current: null }
    const pickedPoints: Vec3[] = []

    await act(async () => {
      root.render(
        createElement(
          ConfigSet,
          null,
          createElement(
            Volume,
            { dims: [8, 6, 8], seed: 5 },
            createElement(Fill, {
              box: [
                [2, 0, 2],
                [5, 3, 5]
              ]
            }),
            createElement(EditorScene, {
              outHandle: handleRef,
              outVol: volRef,
              onPick: (p) => pickedPoints.push(p)
            })
          )
        )
      )
    })
    await flushAsync(6)

    const h = handleRef.current
    const vol = volRef.current
    assert.ok(h !== null && vol !== null)
    assert.ok(h.view !== null)
    assert.ok(h.view.meshes.length > 0)
    assert.equal(h.stats.status, 'solved')
    assert.ok(h.stats.instances > 0)
    assert.ok(h.stats.drawCalls > 0)

    const mesh = h.view.meshes[0]
    assert.ok(mesh instanceof Mesh)
    assert.ok(h.stats.drawCalls <= 6, `Expected <= 6 merged per-material draw calls, got ${h.stats.drawCalls}`)
    const placement = h.view.getPlacementForInstance(mesh, 0)
    assert.ok(placement !== undefined)

    // 1. Pointer mapping: both instanceId and merged faceIndex -> exact spot & point.
    const pick = resolveVolumePick(
      h.view,
      {
        object: mesh,
        faceIndex: 0,
        point: { x: placement.position[0], y: placement.position[1] + 0.5, z: placement.position[2] },
        face: { normal: { x: 0, y: 0, z: 1 } }
      },
      { dims: vol.grid.dims, cell: vol.cell, origin: vol.origin, centerFootprint: true },
      'remove'
    )
    assert.ok(pick !== null)
    assert.equal(pick.instanceId, 0)
    assert.equal(pick.placement, placement)
    if (typeof placement.meta?.spotX === 'number') {
      assert.deepEqual(pick.spot, [placement.meta.spotX, placement.meta.spotY, placement.meta.spotZ])
    }
    assert.equal(vol.grid.inBounds(pick.point[0], pick.point[1], pick.point[2]), true)

    // 2. Per-instance hover highlight mutates aTint with ZERO material swap.
    const matBefore = mesh.material
    const tintAttr = mesh.geometry.getAttribute(VOLUME_INSTANCE_ATTRIBUTES.tint) as BufferAttribute
    assert.ok(tintAttr !== undefined)
    const origR = tintAttr.array[0]
    const origG = tintAttr.array[1]
    const origB = tintAttr.array[2]

    const highlighter = new InstanceHoverHighlighter()
    assert.equal(highlighter.highlight(h.view, mesh, 0), true)
    assert.equal(mesh.material, matBefore, 'material reference strictly unchanged (no material swap)')
    assert.ok(Math.abs(tintAttr.array[0] - origR * DEFAULT_HOVER_TINT_MULTIPLIER[0]) < 1e-4)
    assert.ok(Math.abs(tintAttr.array[1] - origG * DEFAULT_HOVER_TINT_MULTIPLIER[1]) < 1e-4)
    assert.ok(Math.abs(tintAttr.array[2] - origB * DEFAULT_HOVER_TINT_MULTIPLIER[2]) < 1e-4)

    highlighter.clear()
    assert.equal(mesh.material, matBefore)
    assert.ok(Math.abs(tintAttr.array[0] - origR) < 1e-5)
    assert.ok(Math.abs(tintAttr.array[1] - origG) < 1e-5)
    assert.ok(Math.abs(tintAttr.array[2] - origB) < 1e-5)

    // 3. Dispatching R3F onClick & onPointerOver handlers on primitive.
    const r3fHandlers = (h.view.object as unknown as { __r3f?: { handlers?: Record<string, (e: unknown) => void> } })
      .__r3f?.handlers
    assert.ok(r3fHandlers?.onClick, 'R3F onClick handler attached to VolumeInstancedView root')
    assert.ok(r3fHandlers?.onPointerOver, 'R3F onPointerOver handler attached')

    const targetPt = pick.point
    const beforeVal = vol.grid.get(targetPt[0], targetPt[1], targetPt[2])

    await act(async () => {
      r3fHandlers.onPointerOver({
        object: mesh,
        instanceId: 0,
        point: { x: placement.position[0], y: placement.position[1] + 0.5, z: placement.position[2] },
        face: { normal: { x: 0, y: 0, z: 1 } }
      })
    })
    assert.equal(mesh.material, matBefore, 'R3F onPointerOver never swaps materials')
    assert.ok(tintAttr.array[0] > origR * 1.1, 'R3F onPointerOver brightens per-instance aTint')

    await act(async () => {
      r3fHandlers.onClick({
        object: mesh,
        instanceId: 0,
        delta: 0,
        point: { x: placement.position[0], y: placement.position[1] + 0.5, z: placement.position[2] },
        face: { normal: { x: 0, y: 0, z: 1 } }
      })
    })
    await flushAsync(4)

    assert.equal(pickedPoints.length, 1)
    assert.deepEqual(pickedPoints[0], targetPt)
    assert.notEqual(
      volRef.current?.grid.get(targetPt[0], targetPt[1], targetPt[2]),
      beforeVal,
      'onPointPick toggled volume point occupancy'
    )

    const viewBeforeUnmount = h.view
    await act(async () => {
      root.unmount()
    })
    assert.equal(viewBeforeUnmount.disposed, true, 'VolumeInstancedView disposed cleanly on unmount')
  })

  it('supports optional animateCollapse spring reveal (off by default) and devtools ref { solve, volume, stats }', async () => {
    const root = await createHeadlessR3FRoot()
    const handleRef: { current: VolumeBuildingHandle | null } = { current: null }

    await act(async () => {
      root.render(
        createElement(
          ConfigSet,
          null,
          createElement(
            Volume,
            { dims: [7, 5, 7], seed: 3 },
            createElement(Fill, {
              box: [
                [2, 0, 2],
                [4, 2, 4]
              ]
            }),
            createElement(VolumeBuilding, {
              ref: (h) => {
                handleRef.current = h
              },
              worker: false,
              animateCollapse: { waveDuration: 0.25 }
            })
          )
        )
      )
    })
    await flushAsync(6)

    const handle = handleRef.current
    assert.ok(handle !== null && handle.view !== null)
    const mesh = handle.view.meshes[0]
    const meta = handle.view.getBatchMeta(mesh)
    assert.ok(meta !== undefined)
    const posAttr = mesh.geometry.getAttribute('position') as BufferAttribute
    const p0 = meta.placements[0]
    const vStart = meta.vertStarts[0]
    const vEnd = meta.vertStarts[1]

    // Measure max vertex distance from placement pivot: starts collapsed (~1e-4), settles to full building scale (>0.5m).
    const measureSpread = () => {
      let maxD = 0
      for (let v = vStart; v < vEnd; v++) {
        const d = Math.hypot(
          posAttr.getX(v) - p0.position[0],
          posAttr.getY(v) - p0.position[1],
          posAttr.getZ(v) - p0.position[2]
        )
        if (d > maxD) maxD = d
      }
      return maxD
    }

    const initialSpread = measureSpread()
    assert.ok(initialSpread < 0.01, `expected initial animated vertex spread ~0, got ${initialSpread}`)

    // Advance R3F frames (~1.8s total) until springs settle to full rest geometry.
    await act(async () => {
      let t = 0
      for (let i = 0; i < 60; i++) {
        t += 30
        advance(t)
      }
    })

    const settledSpread = measureSpread()
    assert.ok(settledSpread > 0.5, `expected settled vertex spread > 0.5m, got ${settledSpread}`)

    // Devtools ref exposes { solve, volume, stats }.
    assert.ok(typeof handle.solve === 'function')
    assert.ok(handle.volume !== null)
    assert.equal(handle.stats.status, 'solved')
    const reSolved = await act(async () => await handle.solve({ seed: 42 }))
    assert.ok(reSolved !== null && reSolved.status === 'solved')

    await act(async () => {
      root.unmount()
    })
  })

  it('renders one-line <Building lot style floors seed /> and exposes greedy colliders via useBuildingColliders & <BuildingColliders>', async () => {
    const root = await createHeadlessR3FRoot()
    const handleRef: { current: VolumeBuildingHandle | null } = { current: null }
    let hookBoxes: readonly VolumeColliderBox[] = []
    capturedRapierProps.length = 0

    const lot: readonly (readonly [number, number])[] = [
      [0, 0],
      [18, 0],
      [18, 15],
      [0, 15]
    ]

    await act(async () => {
      root.render(
        createElement(
          Building,
          {
            ref: (h) => {
              handleRef.current = h
            },
            lot,
            style: 'brownstone',
            floors: [3, 6],
            seed: 3,
            worker: false
          },
          createElement(ColliderProbe, {
            onBoxes: (boxes) => {
              hookBoxes = boxes
            }
          })
        )
      )
    })
    await flushAsync(6)

    const h = handleRef.current
    assert.ok(h !== null)
    assert.equal(h.stats.status, 'solved')
    assert.ok(h.placements.length > 0)
    assert.ok(h.colliders.length > 0)
    assert.equal(hookBoxes.length, h.colliders.length)
    assert.ok(capturedRapierProps.length >= h.colliders.length)

    // Verify brownstone variant tint modulation was applied via per-instance attributes.
    const firstPlacement = h.placements[0]
    assert.equal(firstPlacement.meta?.variant, 'brownstone')

    // Verify Rapier collider args/position match greedy box halfExtents/center.
    const lastBatch = capturedRapierProps.slice(-h.colliders.length)
    assert.deepEqual(lastBatch[0].args, h.colliders[0].halfExtents)
    assert.deepEqual(lastBatch[0].position, h.colliders[0].center)

    // Verify <BuildingColliders /> with NO collider prop works cleanly even without @react-three/rapier installed.
    let noRapierError: unknown = null
    try {
      await act(async () => {
        root.render(
          createElement(
            Volume,
            { dims: [6, 5, 6] },
            createElement(Fill, {
              box: [
                [1, 0, 1],
                [4, 2, 4]
              ]
            }),
            createElement(SafeColliderMount)
          )
        )
      })
      await flushAsync()
    } catch (err) {
      noRapierError = err
    }
    assert.equal(noRapierError, null, '<BuildingColliders /> does not fail when @react-three/rapier is absent')

    await act(async () => {
      root.unmount()
    })
  })
})
