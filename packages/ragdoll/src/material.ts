import { DataTexture, MeshStandardNodeMaterial, type Node } from 'three/webgpu'
import {
  Fn,
  abs,
  add,
  attribute,
  float,
  int,
  ivec2,
  mat3,
  mat4,
  mix,
  normalGeometry,
  normalLocal,
  normalize,
  positionGeometry,
  sin,
  step,
  texture,
  uv,
  vec3,
  vec4
} from 'three/tsl'
import { SURFACE_ZONE } from './appearance.ts'

/** Applies subtle procedural fabric weave, hair streaks, leather grain and brushed metal shading via TSL. */
function applySurfaceShading(material: MeshStandardNodeMaterial, baseColor: Node<'vec3'>): void {
  const surf = attribute('surface', 'vec4')
  const roughBase = surf.x
  const metalBase = surf.y
  const zone = surf.z
  const detail = surf.w
  const coords = uv()

  // Zone masks (piecewise step bands around integer zone IDs 0..7).
  const isHair = step(float(SURFACE_ZONE.hair - 0.5), zone).mul(step(zone, float(SURFACE_ZONE.hair + 0.5)))
  const isCloth = step(float(SURFACE_ZONE.primary - 0.5), zone).mul(step(zone, float(SURFACE_ZONE.secondary + 0.5)))
  const isLeather = step(float(SURFACE_ZONE.leather - 0.5), zone).mul(step(zone, float(SURFACE_ZONE.leather + 0.5)))
  const isMetal = step(float(SURFACE_ZONE.metal - 0.5), zone).mul(step(zone, float(SURFACE_ZONE.metal + 0.5)))

  // Subtle woven linen/wool crosshatch on clothing.
  const weave = sin(coords.x.mul(170)).mul(sin(coords.y.mul(170)))
  // Longitudinal combed hair sheen modulation.
  const strands = sin(coords.x.mul(120).add(sin(coords.y.mul(18)).mul(1.8)))
  // Organic leather grain.
  const grain = sin(coords.x.mul(95).add(coords.y.mul(63))).mul(sin(coords.y.mul(130).sub(coords.x.mul(41))))
  // Chainmail diamond rings (when detail > 0.6) vs brushed steel sheen.
  const isMail = step(float(0.6), detail).mul(isMetal)
  const mailRings = abs(sin(coords.x.mul(140).add(coords.y.mul(140)))).mul(
    abs(sin(coords.x.mul(140).sub(coords.y.mul(140))))
  )
  const brushed = sin(coords.y.mul(220))

  const mod = float(1)
    .add(isCloth.mul(weave).mul(0.045).mul(detail))
    .add(isHair.mul(strands).mul(0.08))
    .add(isLeather.mul(grain).mul(0.05))
    .add(isMail.mul(mailRings.sub(0.5)).mul(0.28))
    .add(isMetal.mul(float(1).sub(isMail)).mul(brushed).mul(0.04))

  const roughMod = roughBase
    .add(isCloth.mul(weave).mul(0.04))
    .add(isMail.mul(float(0.5).sub(mailRings)).mul(0.18))
    .clamp(0.12, 0.98)

  material.colorNode = baseColor.mul(mod)
  material.roughnessNode = roughMod
  material.metalnessNode = metalBase.clamp(0, 1)
}

/**
 * Creates the TSL `MeshStandardNodeMaterial` for a single skinned humanoid `Ragdoll` (`SkinnedMesh`, 1 draw call).
 * Three.js handles GPU skinning automatically on both WebGPU and WebGL2 via `SkinnedMesh` + `Skeleton`.
 */
export function createHumanoidMaterial(): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial({ roughness: 0.72, metalness: 0 })
  const baseColor = attribute('color', 'vec3')
  applySurfaceShading(material, baseColor)
  return material
}

/**
 * Creates an instanced GPU-skinned TSL `MeshStandardNodeMaterial` for a `Crowd`:
 * reads each agent's 15 bone matrices from a shared `RGBAFormat`/`FloatType` `DataTexture` (width 64,
 * 1 row per agent via the per-instance `instRow` attribute) and tints skin, hair and clothing zones
 * from per-instance colour attributes (`instSkin`, `instHair`, `instPrimary`, `instSecondary`, `instTrim`).
 * Works on both WebGPU and WebGL2, including animated shadow casting.
 */
export function createInstancedHumanoidMaterial(boneTexture: DataTexture): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial({ roughness: 0.72, metalness: 0 })
  const boneTexNode = texture(boneTexture)

  const loadBone = (boneIdx: Node<'int'>, row: Node<'int'>) => {
    const col = boneIdx.mul(4).toConst()
    return mat4(
      boneTexNode.load(ivec2(col, row)),
      boneTexNode.load(ivec2(col.add(1), row)),
      boneTexNode.load(ivec2(col.add(2), row)),
      boneTexNode.load(ivec2(col.add(3), row))
    )
  }

  // Main pass skinning: computes skinned normalLocal and returns skinned world position via positionNode
  // (works identically on WebGPU and WebGL2).
  const skinPositionAndNormal = Fn(() => {
    const row = int(attribute('instRow', 'float').add(0.5)).toConst()
    const si = attribute('skinIndexF', 'vec4')
    const sw = attribute('skinWeight', 'vec4')

    const m0 = loadBone(int(si.x.add(0.5)), row)
    const m1 = loadBone(int(si.y.add(0.5)), row)
    const m2 = loadBone(int(si.z.add(0.5)), row)
    const m3 = loadBone(int(si.w.add(0.5)), row)

    const skinMat = add(m0.mul(sw.x), m1.mul(sw.y), m2.mul(sw.z), m3.mul(sw.w)).toConst()
    normalLocal.assign(normalize(mat3(skinMat).mul(normalGeometry)))
    return skinMat.mul(vec4(positionGeometry, 1.0)).xyz
  })

  // Shadow pass position node: transforms positionGeometry using the exact same bone texture.
  const shadowPosition = Fn(() => {
    const row = int(attribute('instRow', 'float').add(0.5)).toConst()
    const si = attribute('skinIndexF', 'vec4')
    const sw = attribute('skinWeight', 'vec4')

    const m0 = loadBone(int(si.x.add(0.5)), row)
    const m1 = loadBone(int(si.y.add(0.5)), row)
    const m2 = loadBone(int(si.z.add(0.5)), row)
    const m3 = loadBone(int(si.w.add(0.5)), row)

    const skinMat = add(m0.mul(sw.x), m1.mul(sw.y), m2.mul(sw.z), m3.mul(sw.w))
    return skinMat.mul(vec4(positionGeometry, 1.0)).xyz
  })

  material.positionNode = skinPositionAndNormal()
  material.castShadowPositionNode = shadowPosition()

  // Per-instance colour tinting packed into columns 60..63 of each agent's row in boneTexture
  // (keeps total vertex buffers <= 7, well within WebGPU's 8-buffer hardware limit).
  const paletteRow = int(attribute('instRow', 'float').add(0.5)).toConst()
  const pal0 = boneTexNode.load(ivec2(int(60), paletteRow))
  const pal1 = boneTexNode.load(ivec2(int(61), paletteRow))
  const pal2 = boneTexNode.load(ivec2(int(62), paletteRow))
  const pal3 = boneTexNode.load(ivec2(int(63), paletteRow))

  const instSkin = vec3(pal0.x, pal0.y, pal0.z)
  const instHair = vec3(pal0.w, pal1.x, pal1.y)
  const instPrimary = vec3(pal1.z, pal1.w, pal2.x)
  const instSecondary = vec3(pal2.y, pal2.z, pal2.w)
  const instTrim = vec3(pal3.x, pal3.y, pal3.z)

  const vCol = attribute('color', 'vec3')
  const zone = attribute('surface', 'vec4').z

  const isSkin = step(zone, float(SURFACE_ZONE.skin + 0.5))
  const isHair = step(float(SURFACE_ZONE.hair - 0.5), zone).mul(step(zone, float(SURFACE_ZONE.hair + 0.5)))
  const isPrimary = step(float(SURFACE_ZONE.primary - 0.5), zone).mul(step(zone, float(SURFACE_ZONE.primary + 0.5)))
  const isSecondary = step(float(SURFACE_ZONE.secondary - 0.5), zone).mul(
    step(zone, float(SURFACE_ZONE.secondary + 0.5))
  )
  const isTrim = step(float(SURFACE_ZONE.trim - 0.5), zone).mul(step(zone, float(SURFACE_ZONE.trim + 0.5)))

  let tint: Node<'vec3'> = vec3(1, 1, 1)
  tint = mix(tint, instSkin, isSkin)
  tint = mix(tint, instHair, isHair)
  tint = mix(tint, instPrimary, isPrimary)
  tint = mix(tint, instSecondary, isSecondary)
  tint = mix(tint, instTrim, isTrim)

  applySurfaceShading(material, vCol.mul(tint))
  return material
}
