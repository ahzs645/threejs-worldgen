/**
 * Declarative CSG `<Volume>`, `<Fill>`, `<Carve>`, `<Footprint>` components and imperative
 * `useVolume()` hook (with `set`, `fillBox`, `carve`, `toggle`, `undo`, `redo`, `reset`).
 *
 * Children compose into a single `VolumeGrid`:
 * - Direct children (and children inside `React.Fragment`) are evaluated synchronously during render
 *   so the initial grid is deterministic on frame 0 and SSR-safe.
 * - `<Fill>` / `<Carve>` / `<Footprint>` nested inside custom user subcomponents also register
 *   automatically via context.
 */
import {
  Children,
  Fragment,
  createContext,
  createElement,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type Ref
} from 'react'
import type { Vec3 } from '../core/base.ts'
import { hashSeed } from '../core/rng.ts'
import { DEFAULT_SPOT_SIZE } from '../volume/configset.ts'
import { VolumeGrid, type VolumeBounds } from '../volume/volume-grid.ts'

/** Inclusive 3D integer box `[[minX, minY, minZ], [maxX, maxY, maxZ]]`. */
export type VolumeBoxTuple = readonly [Vec3, Vec3]

/** Floor height specification for `<Footprint>` and `<Building>`. */
export type FloorsSpec = number | readonly [number, number] | ((x: number, z: number) => number)

/** Props for `<Fill box={[[x0,y0,z0],[x1,y1,z1]]} />`. */
export interface FillProps {
  /** Inclusive volume-point bounding box `[min, max]` to mark solid. */
  readonly box: VolumeBoxTuple
  /** Occupancy byte written to points in `box` (default `1`). */
  readonly value?: number
}

/** Props for `<Carve box={[[x0,y0,z0],[x1,y1,z1]]} />`. */
export interface CarveProps {
  /** Inclusive volume-point bounding box `[min, max]` to clear to `0`. */
  readonly box: VolumeBoxTuple
}

/** Props for `<Footprint polygon={lot} floors={[3, 6]} />`. */
export interface FootprintProps {
  /** 2D polygon vertices `[[x, z], ...]`. */
  readonly polygon: readonly (readonly [number, number])[]
  /** Uniform floor height, `[minFloors, maxFloors]` stepped massing range, or `(x, z) => height` callback. */
  readonly floors: FloorsSpec
  /**
   * Coordinate units for `polygon`: `'grid'` (default, directly in volume-point indices)
   * or `'meters'` (converted using the enclosing `<Volume cell>`).
   */
  readonly units?: 'grid' | 'meters'
  /** Optional world-space `[originX, originZ]` offset when `units === 'meters'`. */
  readonly origin?: readonly [number, number]
  /** Occupancy byte written inside the footprint (default `1`). */
  readonly value?: number
}

type DeclarativeOp =
  | { readonly kind: 'fill'; readonly props: FillProps }
  | { readonly kind: 'carve'; readonly props: CarveProps }
  | { readonly kind: 'footprint'; readonly props: FootprintProps }

interface DynamicOpRecord {
  readonly id: number
  readonly op: DeclarativeOp
}

const MAX_UNDO_HISTORY = 64

interface UndoDeltaEntry {
  readonly kind: 'points'
  readonly changes: readonly { readonly idx: number; readonly prev: number; readonly next: number }[]
  readonly spotBounds: VolumeBounds | null
}

interface UndoSnapshotEntry {
  readonly kind: 'snapshot'
  readonly prev: Uint8Array
  readonly next: Uint8Array
  readonly spotBounds: VolumeBounds | null
}

type UndoEntry = UndoDeltaEntry | UndoSnapshotEntry

/** Imperative volume controller returned by `useVolume()` and `<Volume ref>`. */
export interface VolumeController {
  /** Underlying occupancy lattice. */
  readonly grid: VolumeGrid
  /** Monotonic edit counter (increments on declarative changes and imperative edits). */
  readonly version: number
  /** Spot / volume-point pitch `[sx, sy, sz]` in metres. */
  readonly cell: Vec3
  /** Inherited deterministic seed. */
  readonly seed: number
  /** World-space origin `[x, y, z]`. */
  readonly origin: Vec3
  /** Whether XZ footprint is centered around `origin`. */
  readonly centerFootprint: boolean
  /** Dirty spot bounds produced by the latest incremental edit, or `null` when a full solve is required. */
  readonly lastDirtySpotBounds: VolumeBounds | null
  /** Set one point `[x, y, z]` or `(x, y, z)` to `value` (default `1`). Records undo history. */
  set(point: Vec3, value?: number | boolean): boolean
  set(x: number, y: number, z: number, value?: number | boolean): boolean
  /** Fill an inclusive box `[min, max]` with `value` (default `1`). Records undo history. */
  fillBox(min: Vec3, max: Vec3, value?: number | boolean): number
  /** Carve (clear to `0`) either a single point `[x, y, z]` or an inclusive box `[min, max]`. Records undo history. */
  carve(point: Vec3): boolean
  carve(min: Vec3, max: Vec3): number
  /** Toggle one point `[x, y, z]` or `(x, y, z)` between `0` and `fillValue` (default `1`). Records undo history. */
  toggle(point: Vec3, fillValue?: number): number
  toggle(x: number, y: number, z: number, fillValue?: number): number
  /** Undo the most recent imperative edit; returns `true` if restored. */
  undo(): boolean
  /** Redo the most recently undone edit; returns `true` if re-applied. */
  redo(): boolean
  /** Whether undo history is non-empty. */
  readonly canUndo: boolean
  /** Whether redo history is non-empty. */
  readonly canRedo: boolean
  /** Clear imperative edits and restore the declarative CSG base grid. */
  reset(): void
  /** Map world coordinates `[wx, wy, wz]` to nearest volume-point integer coordinates `[px, py, pz]`. */
  worldToPoint(world: Vec3): Vec3
  /** Map integer volume-point coordinates `[px, py, pz]` to world-space point center `[wx, wy, wz]`. */
  pointToWorld(point: Vec3): Vec3
}

/** Props for `<Volume>`. */
export interface VolumeProps {
  /** Volume-point pitch / spot size `[sx, sy, sz]` in metres (default `[3.0, 3.2, 3.0]`). */
  readonly cell?: Vec3
  /** Deterministic seed inherited by child `<WFCBuilding>` / `useWFC()` (default `1`). */
  readonly seed?: number
  /** Optional explicit grid dimensions `[nx, ny, nz]`. Auto-sized from declarative children when omitted. */
  readonly dims?: Vec3
  /** Optional external pre-populated `VolumeGrid`. */
  readonly grid?: VolumeGrid
  /** World-space origin `[x, y, z]` in metres (default `[0, 0, 0]`). */
  readonly origin?: Vec3
  /** Center XZ footprint around `origin` (default `true`). */
  readonly centerFootprint?: boolean
  /** Callback fired after declarative composition or imperative edits. */
  readonly onChange?: (grid: VolumeGrid, version: number) => void
  /** Receives the {@link VolumeController} handle. */
  readonly ref?: Ref<VolumeController | null>
  readonly children?: ReactNode
}

interface VolumeInternalContext {
  readonly controller: VolumeController
  readonly directOpProps: ReadonlySet<object>
  readonly registerDynamicOp: (op: DeclarativeOp) => () => void
}

const VolumeContext = createContext<VolumeInternalContext | null>(null)

// Tag components for direct JSX traversal without breaking React.memo / fast refresh.
const VOLUME_OP_KIND = Symbol('wfc.volumeOpKind')

type TaggedOpComponent<P> = ((props: P) => null) & { [VOLUME_OP_KIND]: 'fill' | 'carve' | 'footprint' }

function useDynamicOpRegistration(
  kind: 'fill' | 'carve' | 'footprint',
  props: FillProps | CarveProps | FootprintProps
): void {
  const ctx = useContext(VolumeContext)
  const isDirect = ctx ? ctx.directOpProps.has(props) : false
  const registerDynamicOp = ctx?.registerDynamicOp
  const propsKey =
    kind === 'footprint'
      ? JSON.stringify({
          polygon: (props as FootprintProps).polygon,
          floors: typeof (props as FootprintProps).floors === 'function' ? '__fn__' : (props as FootprintProps).floors,
          units: (props as FootprintProps).units,
          origin: (props as FootprintProps).origin,
          value: (props as FootprintProps).value
        })
      : JSON.stringify(props)

  useLayoutEffect(() => {
    if (!registerDynamicOp || isDirect) return
    return registerDynamicOp({ kind, props } as DeclarativeOp)
  }, [registerDynamicOp, isDirect, kind, propsKey])
}

/** Declarative CSG solid box inside `<Volume>`: fills inclusive point bounds `box={[min, max]}`. */
export const Fill: TaggedOpComponent<FillProps> = Object.assign(
  function Fill(props: FillProps): null {
    useDynamicOpRegistration('fill', props)
    return null
  },
  { [VOLUME_OP_KIND]: 'fill' as const }
)

/** Declarative CSG subtraction inside `<Volume>`: carves inclusive point bounds `box={[min, max]}` to empty. */
export const Carve: TaggedOpComponent<CarveProps> = Object.assign(
  function Carve(props: CarveProps): null {
    useDynamicOpRegistration('carve', props)
    return null
  },
  { [VOLUME_OP_KIND]: 'carve' as const }
)

/** Declarative 2D polygon extrusion inside `<Volume>` with uniform, ranged, or functional floor heights. */
export const Footprint: TaggedOpComponent<FootprintProps> = Object.assign(
  function Footprint(props: FootprintProps): null {
    useDynamicOpRegistration('footprint', props)
    return null
  },
  { [VOLUME_OP_KIND]: 'footprint' as const }
)

/** Access the enclosing `<Volume>` controller (throws when called outside `<Volume>`). */
export function useVolume(): VolumeController {
  const ctx = useContext(VolumeContext)
  if (!ctx) {
    throw new Error('useVolume() must be used inside <Volume>.')
  }
  return ctx.controller
}

/** Access the enclosing `<Volume>` controller, or `null` when outside `<Volume>`. */
export function useOptionalVolume(): VolumeController | null {
  return useContext(VolumeContext)?.controller ?? null
}

/** Compute world-space origin of volume point `(0, 0, 0)` matching `detailSolutionToPlacements` and `buildGreedyColliders`. */
export function computeVolumePointOrigin(
  dims: Vec3,
  cell: Vec3,
  origin: Vec3 = [0, 0, 0],
  centerFootprint = true
): Vec3 {
  const sx = Math.max(0, dims[0] - 1)
  const sz = Math.max(0, dims[2] - 1)
  const spotOffsetX = origin[0] - (centerFootprint ? ((sx - 1) * cell[0]) / 2 : 0)
  const spotOffsetY = origin[1]
  const spotOffsetZ = origin[2] - (centerFootprint ? ((sz - 1) * cell[2]) / 2 : 0)
  return [spotOffsetX - cell[0] * 0.5, spotOffsetY, spotOffsetZ - cell[2] * 0.5]
}

/** Convert world coordinates `[wx, wy, wz]` into nearest integer volume-point coordinates `[px, py, pz]`. */
export function worldToVolumePoint(
  world: Vec3,
  dims: Vec3,
  cell: Vec3,
  origin: Vec3 = [0, 0, 0],
  centerFootprint = true
): Vec3 {
  const [ox, oy, oz] = computeVolumePointOrigin(dims, cell, origin, centerFootprint)
  return [
    Math.round((world[0] - ox) / cell[0]),
    Math.round((world[1] - oy) / cell[1]),
    Math.round((world[2] - oz) / cell[2])
  ]
}

/** Convert integer volume-point coordinates `[px, py, pz]` into world-space center `[wx, wy, wz]`. */
export function volumePointToWorld(
  point: Vec3,
  dims: Vec3,
  cell: Vec3,
  origin: Vec3 = [0, 0, 0],
  centerFootprint = true
): Vec3 {
  const [ox, oy, oz] = computeVolumePointOrigin(dims, cell, origin, centerFootprint)
  return [ox + point[0] * cell[0], oy + point[1] * cell[1], oz + point[2] * cell[2]]
}

/** Map a modified point bounding box to the inclusive spot bounding box (`<= 8` spots for 1 point). */
function pointBoundsToSpotBounds(min: Vec3, max: Vec3, dims: Vec3): VolumeBounds | null {
  const sx = dims[0] - 1
  const sy = dims[1] - 1
  const sz = dims[2] - 1
  if (sx <= 0 || sy <= 0 || sz <= 0) return null
  const x0 = Math.max(0, min[0] - 1)
  const y0 = Math.max(0, min[1] - 1)
  const z0 = Math.max(0, min[2] - 1)
  const x1 = Math.min(sx - 1, max[0])
  const y1 = Math.min(sy - 1, max[1])
  const z1 = Math.min(sz - 1, max[2])
  if (x0 > x1 || y0 > y1 || z0 > z1) return null
  return { min: [x0, y0, z0], max: [x1, y1, z1] }
}

/** Collect direct `<Fill>`, `<Carve>`, `<Footprint>` children synchronously (recursing into `Fragment`). */
function collectDirectOps(children: ReactNode): { ops: DeclarativeOp[]; propsSet: Set<object> } {
  const ops: DeclarativeOp[] = []
  const propsSet = new Set<object>()

  const walk = (node: ReactNode): void => {
    Children.forEach(node, (child) => {
      if (!isValidElement(child)) return
      const el = child as ReactElement<Record<string, unknown>>
      if (el.type === Fragment) {
        walk(el.props.children as ReactNode)
        return
      }
      const kind = (el.type as { [VOLUME_OP_KIND]?: 'fill' | 'carve' | 'footprint' })?.[VOLUME_OP_KIND]
      if (kind === 'fill' || kind === 'carve' || kind === 'footprint') {
        ops.push({ kind, props: el.props as unknown } as DeclarativeOp)
        propsSet.add(el.props)
      }
    })
  }
  walk(children)
  return { ops, propsSet }
}

/** Deterministic stepped massing height function for a `[minFloors, maxFloors]` range over a polygon. */
function buildFootprintHeightFn(
  polygon: readonly (readonly [number, number])[],
  floors: FloorsSpec,
  seed: number,
  cellX: number,
  cellZ: number,
  originX: number,
  originZ: number
): (x: number, z: number) => number {
  if (typeof floors === 'number') {
    const h = Math.max(1, Math.floor(floors))
    return () => h
  }
  if (typeof floors === 'function') {
    return floors
  }
  const minF = Math.max(1, Math.floor(Math.min(floors[0], floors[1])))
  const maxF = Math.max(minF, Math.floor(Math.max(floors[0], floors[1])))
  if (minF === maxF) return () => minF

  // Compute polygon centroid & extent in grid space for architectural setback massing.
  let cx = 0
  let cz = 0
  let minPx = Number.POSITIVE_INFINITY
  let maxPx = Number.NEGATIVE_INFINITY
  let minPz = Number.POSITIVE_INFINITY
  let maxPz = Number.NEGATIVE_INFINITY
  for (let i = 0; i < polygon.length; i++) {
    const gx = (polygon[i][0] - originX) / cellX
    const gz = (polygon[i][1] - originZ) / cellZ
    cx += gx
    cz += gz
    if (gx < minPx) minPx = gx
    if (gx > maxPx) maxPx = gx
    if (gz < minPz) minPz = gz
    if (gz > maxPz) maxPz = gz
  }
  const n = Math.max(1, polygon.length)
  cx /= n
  cz /= n
  const halfW = Math.max(1, (maxPx - minPx) * 0.5)
  const halfD = Math.max(1, (maxPz - minPz) * 0.5)

  // Pick a deterministic core offset so different seeds shift the stepped upper wing / setback.
  const h = hashSeed(seed, 19, 47)
  const ox = (((h & 0xff) / 255) * 2 - 1) * halfW * 0.35
  const oz = ((((h >>> 8) & 0xff) / 255) * 2 - 1) * halfD * 0.35
  const coreX = cx + ox
  const coreZ = cz + oz

  return (x: number, z: number) => {
    const dx = Math.abs(x - coreX) / halfW
    const dz = Math.abs(z - coreZ) / halfD
    const radial = Math.max(dx, dz)
    // Stepped architectural setback: upper core rises to maxF, perimeter steps down to minF.
    const t = Math.max(0, Math.min(1, 1.15 - radial))
    return minF + Math.round(t * (maxF - minF))
  }
}

/** Infer auto-sized point-grid dimensions `[nx, ny, nz]` from declarative CSG ops when `dims` is omitted. */
function inferDimsFromOps(ops: readonly DeclarativeOp[], cell: Vec3): Vec3 {
  let maxX = 4
  let maxY = 3
  let maxZ = 4

  for (const op of ops) {
    if (op.kind === 'fill' || op.kind === 'carve') {
      const [a, b] = op.props.box
      maxX = Math.max(maxX, Math.ceil(Math.max(a[0], b[0])))
      maxY = Math.max(maxY, Math.ceil(Math.max(a[1], b[1])))
      maxZ = Math.max(maxZ, Math.ceil(Math.max(a[2], b[2])))
    } else if (op.kind === 'footprint') {
      const cellX = op.props.units === 'meters' ? cell[0] : 1
      const cellZ = op.props.units === 'meters' ? cell[2] : 1
      const origX = op.props.origin ? op.props.origin[0] : 0
      const origZ = op.props.origin ? op.props.origin[1] : 0
      for (const [px, pz] of op.props.polygon) {
        maxX = Math.max(maxX, Math.ceil((px - origX) / cellX))
        maxZ = Math.max(maxZ, Math.ceil((pz - origZ) / cellZ))
      }
      const maxH =
        typeof op.props.floors === 'number'
          ? op.props.floors
          : Array.isArray(op.props.floors)
            ? Math.max(op.props.floors[0], op.props.floors[1])
            : 6
      maxY = Math.max(maxY, Math.ceil(maxH))
    }
  }

  // Add +2 clearance so top roof slabs & +X/+Z walls close cleanly into dual spots.
  return [Math.max(3, maxX + 2), Math.max(3, maxY + 2), Math.max(3, maxZ + 2)]
}

/** Compose an ordered list of declarative CSG ops into a fresh `VolumeGrid`. */
function composeDeclarativeGrid(
  ops: readonly DeclarativeOp[],
  explicitDims: Vec3 | undefined,
  cell: Vec3,
  seed: number
): VolumeGrid {
  const dims = explicitDims ?? inferDimsFromOps(ops, cell)
  const grid = new VolumeGrid(dims)

  for (const op of ops) {
    if (op.kind === 'fill') {
      grid.fillBox(op.props.box[0], op.props.box[1], op.props.value ?? 1)
    } else if (op.kind === 'carve') {
      grid.carve(op.props.box[0], op.props.box[1])
    } else if (op.kind === 'footprint') {
      const cellX = op.props.units === 'meters' ? cell[0] : 1
      const cellZ = op.props.units === 'meters' ? cell[2] : 1
      const origX = op.props.origin ? op.props.origin[0] : 0
      const origZ = op.props.origin ? op.props.origin[1] : 0
      const heightFn = buildFootprintHeightFn(op.props.polygon, op.props.floors, seed, cellX, cellZ, origX, origZ)
      const sub = VolumeGrid.fromFootprint(op.props.polygon, heightFn, dims, {
        cellSize: [cellX, cellZ],
        origin: [origX, origZ],
        value: op.props.value ?? 1
      })
      for (let i = 0; i < sub.data.length; i++) {
        if (sub.data[i] !== 0) grid.data[i] = sub.data[i]
      }
      grid.markAllDirty()
    }
  }

  return grid
}

/** Serialize declarative ops into a stable cache key so re-renders with identical props preserve imperative edits. */
function serializeOpsKey(ops: readonly DeclarativeOp[]): string {
  return JSON.stringify(
    ops.map((op) => {
      if (op.kind === 'footprint') {
        return {
          kind: op.kind,
          polygon: op.props.polygon,
          floors: typeof op.props.floors === 'function' ? '__fn__' : op.props.floors,
          units: op.props.units ?? 'grid',
          origin: op.props.origin ?? null,
          value: op.props.value ?? 1
        }
      }
      return op
    })
  )
}

/**
 * Declarative CSG volume container composing child `<Fill>`, `<Carve>`, and `<Footprint>`
 * elements into one `VolumeGrid` shared via `useVolume()`.
 *
 * @example
 * ```tsx
 * <Volume cell={[3, 3.2, 3]} seed={7}>
 *   <Fill box={[[1, 0, 1], [8, 5, 6]]} />
 *   <Carve box={[[3, 3, 2], [6, 5, 4]]} />
 *   <WFCBuilding onPointPick={(p) => volume.toggle(p)} />
 * </Volume>
 * ```
 */
export function Volume({
  cell = DEFAULT_SPOT_SIZE,
  seed = 1,
  dims,
  grid: externalGrid,
  origin = [0, 0, 0],
  centerFootprint = true,
  onChange,
  ref,
  children
}: VolumeProps): React.JSX.Element {
  const { ops: directOps, propsSet: directOpProps } = collectDirectOps(children)
  const [dynamicOps, setDynamicOps] = useState<DynamicOpRecord[]>([])
  const nextDynIdRef = useRef(1)

  const registerDynamicOp = useCallback((op: DeclarativeOp) => {
    const id = nextDynIdRef.current++
    setDynamicOps((prev) => [...prev, { id, op }])
    return () => {
      setDynamicOps((prev) => prev.filter((item) => item.id !== id))
    }
  }, [])

  const allOps = useMemo<readonly DeclarativeOp[]>(
    () => (dynamicOps.length === 0 ? directOps : [...directOps, ...dynamicOps.map((d) => d.op)]),
    [directOps, dynamicOps]
  )

  const dimsKey = dims ? `${dims[0]},${dims[1]},${dims[2]}` : 'auto'
  const cellKey = `${cell[0]},${cell[1]},${cell[2]}`
  const originKey = `${origin[0]},${origin[1]},${origin[2]}`
  const opsKey = serializeOpsKey(allOps)
  const compositionKey = externalGrid ? `ext:${externalGrid.dims.join(',')}` : `${dimsKey}|${cellKey}|${seed}|${opsKey}`

  // Maintain live grid + undo/redo stacks in refs; rebuild base grid when declarative composition changes.
  const baseDataRef = useRef<Uint8Array | null>(null)
  const gridRef = useRef<VolumeGrid | null>(null)
  const lastCompositionKeyRef = useRef<string>('')
  const lastExternalGridRef = useRef<VolumeGrid | undefined>(undefined)
  const undoStackRef = useRef<UndoEntry[]>([])
  const redoStackRef = useRef<UndoEntry[]>([])
  const lastDirtySpotBoundsRef = useRef<VolumeBounds | null>(null)
  const [version, setVersion] = useState(0)

  if (
    !gridRef.current ||
    lastCompositionKeyRef.current !== compositionKey ||
    lastExternalGridRef.current !== externalGrid
  ) {
    const nextGrid = externalGrid ? externalGrid : composeDeclarativeGrid(allOps, dims, cell, seed)
    gridRef.current = nextGrid
    baseDataRef.current = new Uint8Array(nextGrid.data)
    lastCompositionKeyRef.current = compositionKey
    lastExternalGridRef.current = externalGrid
    undoStackRef.current = []
    redoStackRef.current = []
    lastDirtySpotBoundsRef.current = null
  }

  const pushUndo = (entry: UndoEntry): void => {
    undoStackRef.current.push(entry)
    if (undoStackRef.current.length > MAX_UNDO_HISTORY) {
      undoStackRef.current.shift()
    }
    redoStackRef.current = []
  }

  const bump = useCallback((spotBounds: VolumeBounds | null) => {
    lastDirtySpotBoundsRef.current = spotBounds
    setVersion((v) => v + 1)
  }, [])

  const grid = gridRef.current
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  useEffect(() => {
    onChangeRef.current?.(grid, version)
  }, [grid, version])

  const controller = useMemo<VolumeController>(() => {
    const activeGrid = grid

    const setPoint = (a: Vec3 | number, b?: number | boolean, c?: number, d?: number | boolean): boolean => {
      const [x, y, z] = Array.isArray(a) ? a : [a, b as number, c as number]
      const rawVal = Array.isArray(a) ? (b ?? 1) : (d ?? 1)
      if (!activeGrid.inBounds(x, y, z)) return false
      const idx = activeGrid.index(x, y, z)
      const prev = activeGrid.data[idx]
      const next = typeof rawVal === 'boolean' ? (rawVal ? 1 : 0) : rawVal & 0xff
      if (prev === next) return false
      activeGrid.set(x, y, z, next)
      const spotBounds = pointBoundsToSpotBounds([x, y, z], [x, y, z], activeGrid.dims)
      pushUndo({ kind: 'points', changes: [{ idx, prev, next }], spotBounds })
      bump(spotBounds)
      return true
    }

    const fillBox = (min: Vec3, max: Vec3, value: number | boolean = 1): number => {
      const prev = new Uint8Array(activeGrid.data)
      const changed = activeGrid.fillBox(min, max, value)
      if (changed === 0) return 0
      const lo: Vec3 = [Math.min(min[0], max[0]), Math.min(min[1], max[1]), Math.min(min[2], max[2])]
      const hi: Vec3 = [Math.max(min[0], max[0]), Math.max(min[1], max[1]), Math.max(min[2], max[2])]
      const spotBounds = pointBoundsToSpotBounds(lo, hi, activeGrid.dims)
      pushUndo({ kind: 'snapshot', prev, next: new Uint8Array(activeGrid.data), spotBounds })
      bump(spotBounds)
      return changed
    }

    const carve = (a: Vec3, b?: Vec3): boolean | number => {
      if (b === undefined) {
        return setPoint(a, 0)
      }
      return fillBox(a, b, 0)
    }

    const toggle = (a: Vec3 | number, b?: number, c?: number, d?: number): number => {
      const [x, y, z] = Array.isArray(a) ? a : [a, b as number, c as number]
      const fillVal = Array.isArray(a) ? (b ?? 1) : (d ?? 1)
      if (!activeGrid.inBounds(x, y, z)) return 0
      const next = activeGrid.get(x, y, z) !== 0 ? 0 : fillVal & 0xff
      setPoint([x, y, z], next)
      return next
    }

    const undo = (): boolean => {
      const entry = undoStackRef.current.pop()
      if (!entry) return false
      if (entry.kind === 'points') {
        for (let i = entry.changes.length - 1; i >= 0; i--) {
          const ch = entry.changes[i]
          const [x, y, z] = activeGrid.coords(ch.idx)
          activeGrid.set(x, y, z, ch.prev)
        }
      } else {
        activeGrid.data.set(entry.prev)
        activeGrid.markAllDirty()
      }
      redoStackRef.current.push(entry)
      bump(entry.spotBounds)
      return true
    }

    const redo = (): boolean => {
      const entry = redoStackRef.current.pop()
      if (!entry) return false
      if (entry.kind === 'points') {
        for (let i = 0; i < entry.changes.length; i++) {
          const ch = entry.changes[i]
          const [x, y, z] = activeGrid.coords(ch.idx)
          activeGrid.set(x, y, z, ch.next)
        }
      } else {
        activeGrid.data.set(entry.next)
        activeGrid.markAllDirty()
      }
      undoStackRef.current.push(entry)
      bump(entry.spotBounds)
      return true
    }

    const reset = (): void => {
      if (!baseDataRef.current) return
      const prev = new Uint8Array(activeGrid.data)
      activeGrid.data.set(baseDataRef.current)
      activeGrid.markAllDirty()
      pushUndo({ kind: 'snapshot', prev, next: new Uint8Array(activeGrid.data), spotBounds: null })
      bump(null)
    }

    return {
      grid: activeGrid,
      version,
      cell,
      seed,
      origin,
      centerFootprint,
      lastDirtySpotBounds: lastDirtySpotBoundsRef.current,
      set: setPoint as VolumeController['set'],
      fillBox,
      carve: carve as VolumeController['carve'],
      toggle: toggle as VolumeController['toggle'],
      undo,
      redo,
      get canUndo() {
        return undoStackRef.current.length > 0
      },
      get canRedo() {
        return redoStackRef.current.length > 0
      },
      reset,
      worldToPoint: (w: Vec3) => worldToVolumePoint(w, activeGrid.dims, cell, origin, centerFootprint),
      pointToWorld: (p: Vec3) => volumePointToWorld(p, activeGrid.dims, cell, origin, centerFootprint)
    }
  }, [grid, version, cellKey, seed, originKey, centerFootprint, bump])

  useImperativeHandle(ref, () => controller, [controller])

  const contextValue = useMemo<VolumeInternalContext>(
    () => ({ controller, directOpProps, registerDynamicOp }),
    [controller, directOpProps, registerDynamicOp]
  )

  return createElement(VolumeContext.Provider, { value: contextValue }, children)
}
