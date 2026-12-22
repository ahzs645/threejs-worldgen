/**
 * Greedy 3D box colliders for React Three Fiber (`useBuildingColliders`) and optional
 * `@react-three/rapier` `<CuboidCollider>` mounting (`<BuildingColliders>`).
 *
 * `@react-three/rapier` is a strictly optional peer dependency: this module builds, typechecks,
 * and runs tests with zero Rapier installation required, and activates automatically when present.
 */
import { createElement, Fragment, useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react'
import type { Vec3 } from '../core/base.ts'
import { buildGreedyColliders, type GreedyColliderOptions, type VolumeColliderBox } from '../volume/colliders.ts'
import type { VolumeGrid } from '../volume/volume-grid.ts'
import { useOptionalVolume, type VolumeController } from './volume.ts'

/** Options for {@link useBuildingColliders}. */
export interface UseBuildingCollidersOptions extends GreedyColliderOptions {
  /** Explicit revision counter when passing a raw `VolumeGrid` mutated imperatively. */
  readonly version?: number
}

function isVolumeController(v: VolumeGrid | VolumeController): v is VolumeController {
  return 'grid' in v && 'version' in v && typeof v.toggle === 'function'
}

/**
 * Compute greedy-merged 3D axis-aligned {@link VolumeColliderBox}es for a volume building.
 *
 * When `volume` is omitted, reads from the enclosing `<Volume>` context automatically.
 * Each box provides `{ center, halfExtents }` ready for `@react-three/rapier` `<CuboidCollider>`.
 */
export function useBuildingColliders(
  volume?: VolumeGrid | VolumeController | null,
  options: UseBuildingCollidersOptions = {}
): readonly VolumeColliderBox[] {
  const ctxVolume = useOptionalVolume()
  const resolved = volume === undefined ? ctxVolume : volume
  const controller = resolved && isVolumeController(resolved) ? resolved : null
  const grid = resolved ? (isVolumeController(resolved) ? resolved.grid : resolved) : null
  const version = options.version ?? controller?.version ?? 0

  const cellSize = options.cellSize ?? controller?.cell
  const origin = options.origin ?? controller?.origin
  const centerFootprint = options.centerFootprint ?? controller?.centerFootprint
  const clampToSpotEnvelope = options.clampToSpotEnvelope
  const pointBounds = options.pointBounds

  const key = JSON.stringify({
    cellSize,
    origin,
    centerFootprint,
    clampToSpotEnvelope,
    pointBounds
  })

  return useMemo(() => {
    if (!grid) return []
    return buildGreedyColliders(grid, {
      cellSize,
      origin,
      centerFootprint,
      clampToSpotEnvelope,
      pointBounds
    })
  }, [grid, version, key])
}

/** Minimal props contract satisfied by `@react-three/rapier`'s `CuboidCollider`. */
export interface RapierCuboidColliderProps {
  readonly args: readonly [number, number, number]
  readonly position?: readonly [number, number, number]
  readonly sensor?: boolean
  readonly friction?: number
  readonly restitution?: number
}

/** Props for `<BuildingColliders>`. */
export interface BuildingCollidersProps extends UseBuildingCollidersOptions {
  /** Optional explicit volume (reads from enclosing `<Volume>` when omitted). */
  readonly volume?: VolumeGrid | VolumeController | null
  /**
   * Optional explicit Rapier `CuboidCollider` component (avoids async dynamic import when provided,
   * and enables deterministic unit testing without `@react-three/rapier` installed).
   */
  readonly collider?: ComponentType<RapierCuboidColliderProps>
  /** Optional custom render function for each greedy collider box. */
  readonly renderCollider?: (box: VolumeColliderBox, index: number) => ReactNode
  /** Forwarded to Rapier `<CuboidCollider sensor={...} />`. */
  readonly sensor?: boolean
  /** Forwarded to Rapier `<CuboidCollider friction={...} />`. */
  readonly friction?: number
  /** Forwarded to Rapier `<CuboidCollider restitution={...} />`. */
  readonly restitution?: number
  /** Render wireframe collider boxes in three.js for debugging (default `false`). */
  readonly debug?: boolean
  /** Debug wireframe colour (default `'#d8e3eb'`). */
  readonly debugColor?: string
  /** Optional callback receiving the latest merged boxes. */
  readonly onCollidersChange?: (boxes: readonly VolumeColliderBox[]) => void
}

const RAPIER_MODULE_ID = '@react-three/rapier'

function loadOptionalRapierCuboidCollider(): Promise<ComponentType<RapierCuboidColliderProps> | null> {
  return import(/* @vite-ignore */ RAPIER_MODULE_ID)
    .then((mod: { readonly CuboidCollider?: ComponentType<RapierCuboidColliderProps> }) => mod.CuboidCollider ?? null)
    .catch(() => null)
}

/**
 * Declarative greedy box colliders for `<Volume>` / `<Building>`.
 *
 * Automatically mounts `@react-three/rapier` `<CuboidCollider>`s when the optional peer dependency is installed
 * (or when `collider={CuboidCollider}` is passed explicitly), and supports `renderCollider` or `debug` wireframes.
 */
export function BuildingColliders({
  volume,
  collider: explicitCollider,
  renderCollider,
  sensor,
  friction,
  restitution,
  debug = false,
  debugColor = '#d8e3eb',
  onCollidersChange,
  ...colliderOptions
}: BuildingCollidersProps): React.JSX.Element | null {
  const boxes = useBuildingColliders(volume, colliderOptions)
  const [loadedCollider, setLoadedCollider] = useState<ComponentType<RapierCuboidColliderProps> | null>(null)

  useEffect(() => {
    onCollidersChange?.(boxes)
  }, [boxes, onCollidersChange])

  useEffect(() => {
    if (explicitCollider || renderCollider) return
    let cancelled = false
    void loadOptionalRapierCuboidCollider().then((comp) => {
      if (!cancelled && comp) setLoadedCollider(() => comp)
    })
    return () => {
      cancelled = true
    }
  }, [explicitCollider, renderCollider])

  const ColliderComp = explicitCollider ?? loadedCollider

  const items: ReactNode[] = []
  for (let i = 0; i < boxes.length; i++) {
    const box = boxes[i]
    const boxKey = `${box.minPoint.join(',')}-${box.maxPoint.join(',')}`

    if (renderCollider) {
      items.push(createElement(Fragment, { key: `custom-${boxKey}` }, renderCollider(box, i)))
    } else if (ColliderComp) {
      items.push(
        createElement(ColliderComp, {
          key: `rapier-${boxKey}`,
          args: box.halfExtents as [number, number, number],
          position: box.center as [number, number, number],
          sensor,
          friction,
          restitution
        })
      )
    }

    if (debug) {
      const size: Vec3 = [box.halfExtents[0] * 2, box.halfExtents[1] * 2, box.halfExtents[2] * 2]
      items.push(
        createElement(
          'mesh',
          { key: `dbg-${boxKey}`, position: box.center },
          createElement('boxGeometry', { args: size }),
          createElement('meshBasicMaterial', { color: debugColor, wireframe: true, transparent: true, opacity: 0.55 })
        )
      )
    }
  }

  if (items.length === 0) return null
  return createElement('group', { name: 'VolumeBuildingColliders' }, ...items)
}
