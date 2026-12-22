import type { Node, NodeMaterial } from 'three/webgpu'
import {
  abs,
  cameraPosition,
  ceil,
  clamp,
  cameraViewMatrix,
  cross,
  dFdx,
  dFdy,
  dot,
  floor,
  materialNormal,
  max,
  mix,
  modelWorldMatrix,
  modelWorldMatrixInverse,
  normalize,
  normalLocal,
  positionLocal,
  positionWorld,
  sign,
  step,
  uniform,
  uv,
  vec3,
  vec4
} from 'three/tsl'

/**
 * How blocky a package draws its geometry, shared by every package so one value styles a whole world. `voxel` runs
 * from 0 (smooth, the default: nothing changes) to 1 (Minecraft-like blocks); values between blend.
 */
export interface VoxelOptions {
  /** 0 = smooth (default) … 1 = blocks: vertices pulled onto the voxel grid, normals onto its axes. */
  voxel: number
  /** Edge of a voxel, metres. */
  voxelSize: number
}

/** Smooth: no voxel style. */
export const DEFAULT_VOXEL: VoxelOptions = { voxel: 0, voxelSize: 1 }

/**
 * `x` pulled toward the nearest multiple of `size` by `amount` (clamped to 1): the CPU side of the voxel style, for
 * placing things on the grid. Returns `x` itself at `amount` 0.
 */
export function voxelSnap(x: number, amount: number, size: number): number {
  if (!(amount > 0) || !(size > 0)) return x
  return x + (Math.round(x / size) * size - x) * Math.min(1, amount)
}

/**
 * Offset that pulls `p` toward the voxel lattice by `amount`, in the frame of `p`. Without a `normal` each vertex goes
 * to its nearest lattice point (fine for dense meshes such as terrain). With one, the axis the normal points along goes
 * to the face of the vertex's voxel on that side instead, so a solid thinner than a voxel (a trunk, a rock) becomes at
 * least one voxel thick rather than collapsing. Exactly zero at `amount` 0, so adding it leaves a position bit-identical.
 *
 * Every voxel helper blends without `select` or `If`: TSL emits those as branches, and a shared node first built in one
 * branch is assigned only there (biomes #91), which drew the smooth terrain black at `voxel` 0.
 */
export function voxelDelta(
  p: Node<'vec3'>,
  amount: Node<'float'>,
  size: Node<'float'>,
  normal?: Node<'vec3'>
): Node<'vec3'> {
  const s = max(size, 1e-3)
  const nearest = floor(p.div(s).add(0.5)).mul(s)
  const snapped = normal ? mix(nearest, floor(p.div(s)).add(step(0, normal)).mul(s), abs(nearestAxis(normal))) : nearest
  return snapped.sub(p).mul(clamp(amount, 0, 1))
}

/**
 * {@link voxelDelta} for alpha cards (leaves): each vertex goes to its voxel's mid-plane facing the card's normal axis,
 * placed by its `uv` corner, so a card smaller than a voxel opens into one voxel-sized face instead of collapsing.
 */
export function voxelCardDelta(
  p: Node<'vec3'>,
  normal: Node<'vec3'>,
  cardUv: Node<'vec2'>,
  amount: Node<'float'>,
  size: Node<'float'>
): Node<'vec3'> {
  const s = max(size, 1e-3)
  const axis = abs(nearestAxis(normal))
  const t = cardUv.mul(s)
  const h = s.mul(0.5)
  const offset = vec3(h, t.y, t.x)
    .mul(axis.x)
    .add(vec3(t.x, h, t.y).mul(axis.y))
    .add(vec3(t.x, t.y, h).mul(axis.z))
  return floor(p.div(s))
    .mul(s)
    .add(offset)
    .sub(p)
    .mul(clamp(amount, 0, 1))
}

/** The world axis (±x, ±y or ±z) nearest a direction (0 for a zero vector). */
export function nearestAxis(n: Node<'vec3'>): Node<'vec3'> {
  const a = abs(n)
  const x = step(max(a.y, a.z), a.x)
  const y = step(a.z, a.y).mul(x.oneMinus())
  return vec3(x, y, x.oneMinus().mul(y.oneMinus())).mul(sign(n))
}

/** World axis nearest the flat face of the current fragment, facing the camera. Fragment stage only. */
export function voxelFaceAxis(): Node<'vec3'> {
  const face = cross(dFdx(positionWorld), dFdy(positionWorld))
  return nearestAxis(face.mul(sign(dot(face, cameraPosition.sub(positionWorld)))))
}

/**
 * A unit shading normal turned toward `axis` (default: the world axis nearest the fragment's flat face, so pass a
 * world-space `base`) by `amount`, renormalised, so blocks shade with one normal per side. Returns `base` itself, bit
 * for bit, at `amount` 0.
 */
export function voxelNormal(
  base: Node<'vec3'>,
  amount: Node<'float'>,
  axis: Node<'vec3'> = voxelFaceAxis()
): Node<'vec3'> {
  const t = clamp(amount, 0, 1)
  return base.add(
    normalize(mix(base, axis, t))
      .sub(base)
      .mul(ceil(t))
  )
}

/** {@link voxelNormal} for a view-space normal. Fragment stage only. */
export function voxelNormalView(base: Node<'vec3'>, amount: Node<'float'>): Node<'vec3'> {
  return voxelNormal(base, amount, cameraViewMatrix.mul(vec4(voxelFaceAxis(), 0)).xyz)
}

/** Live voxel uniforms (`voxel`, `voxelSize`); set `.value` to restyle without recompiling. */
export function createVoxelUniforms(o: VoxelOptions = DEFAULT_VOXEL) {
  return { voxel: uniform(o.voxel), voxelSize: uniform(o.voxelSize) }
}

/** Uniforms from {@link createVoxelUniforms}. */
export type VoxelUniforms = ReturnType<typeof createVoxelUniforms>

/**
 * Gives a node material the voxel style: its vertices (after instancing and its own `positionNode`, e.g. wind) snap
 * toward the world voxel grid and its shading normal toward the grid axes, both by `u.voxel`. `'solid'` meshes keep at
 * least one voxel of thickness ({@link voxelDelta}); `'card'` meshes (alpha-tested leaves) open into voxel faces
 * ({@link voxelCardDelta}). At 0 the position and normal are the material's own, bit for bit. The grid is in render
 * space: a floating origin moves it with the origin. Call once per material, after its own nodes are set.
 */
export function voxelizeMaterial<M extends NodeMaterial>(
  material: M,
  u: VoxelUniforms,
  kind: 'solid' | 'card' = 'solid'
): M {
  const inner = (material.positionNode as Node<'vec3'> | null) ?? positionLocal
  const world = modelWorldMatrix.mul(vec4(inner, 1)).xyz
  const n = modelWorldMatrix.mul(vec4(normalLocal, 0)).xyz
  const delta =
    kind === 'card' ? voxelCardDelta(world, n, uv(), u.voxel, u.voxelSize) : voxelDelta(world, u.voxel, u.voxelSize, n)
  material.positionNode = inner.add(modelWorldMatrixInverse.mul(vec4(delta, 0)).xyz)
  material.normalNode = voxelNormalView((material.normalNode as Node<'vec3'> | null) ?? materialNormal, u.voxel)
  return material
}
