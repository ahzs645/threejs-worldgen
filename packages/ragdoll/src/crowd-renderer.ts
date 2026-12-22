import {
  DataTexture,
  FloatType,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  NearestFilter,
  RGBAFormat,
  Vector3,
  type MeshStandardNodeMaterial,
  type Quaternion
} from 'three/webgpu'
import { mixSeed, resolveAppearance, type ResolvedAppearance } from './appearance.ts'
import type { AppearanceOptions, HairStyle, OutfitPreset } from './options.ts'
import { HUMANOID_BODIES, createHumanoid } from './humanoid.ts'
import { createInstancedHumanoidMaterial } from './material.ts'
import { buildHumanoidGeometry } from './outfits.ts'
import { RagdollSim } from './sim.ts'

/** Minimal per-agent interface read by {@link CrowdHumanoidRenderer}. */
export interface CrowdRenderAgent {
  readonly index: number
  readonly height: number
  readonly bodies: readonly { readonly position: Vector3; readonly quaternion: Quaternion }[]
}

const BONE_COUNT = HUMANOID_BODIES.length // 15
const TEX_WIDTH = 64 // 16 mat4 slots * 4 RGBA texels per mat4
const ROW_FLOATS = TEX_WIDTH * 4 // 256 floats per agent row

/** Inverse rest-pose matrices of the 1.75 m reference humanoid, in {@link HUMANOID_BODIES} order. */
export const HUMANOID_REST_INVERSES: readonly Matrix4[] = (() => {
  const sim = new RagdollSim(createHumanoid({ height: 1.75 }))
  const s = new Vector3(1, 1, 1)
  return sim.bodies.map((b) => new Matrix4().compose(b.restPosition, b.restQuaternion, s).invert())
})()

const IDENTITY = new Matrix4()
const _m = new Matrix4()
const _s = new Vector3()

interface BucketSpec {
  key: string
  template: ResolvedAppearance
  agents: { row: number; appearance: ResolvedAppearance }[]
}

/**
 * Picks a compact silhouette bucket key for an agent so a 120-agent crowd renders in at most 8 GPU-skinned
 * instanced draw calls while every agent keeps its own seeded skin, hair, outfit and trim colours.
 */
function bucketOf(
  resolved: ResolvedAppearance,
  forcedHair: AppearanceOptions['hair']
): { key: string; hair: HairStyle; beard: boolean; skirt: boolean; pointedHat: boolean } {
  const outfit: OutfitPreset = resolved.outfit === 'capsules' ? 'villager' : resolved.outfit
  if (outfit === 'villager' || outfit === 'courier') {
    const skirt = resolved.skirt
    const hair: HairStyle = forcedHair !== 'random' ? forcedHair : skirt ? 'long' : 'cropped'
    const beard = !skirt && resolved.beard
    return {
      key: `${outfit}:${skirt ? 'skirt' : 'trousers'}:${hair}:${beard ? 1 : 0}`,
      hair,
      beard,
      skirt,
      pointedHat: false
    }
  }
  if (outfit === 'ranger') {
    const hair: HairStyle = forcedHair !== 'random' ? forcedHair : resolved.beard ? 'cropped' : 'long'
    return {
      key: `ranger:${resolved.beard ? 'beard' : 'clean'}:${hair}`,
      hair,
      beard: resolved.beard,
      skirt: false,
      pointedHat: false
    }
  }
  if (outfit === 'knight') {
    const hair: HairStyle = forcedHair !== 'random' ? forcedHair : resolved.beard ? 'cropped' : 'tied'
    return {
      key: `knight:${resolved.beard ? 'beard' : 'clean'}:${hair}`,
      hair,
      beard: resolved.beard,
      skirt: false,
      pointedHat: false
    }
  }
  // mage
  const pointedHat = resolved.pointedHat
  const hair: HairStyle = forcedHair !== 'random' ? forcedHair : pointedHat ? 'long' : 'cropped'
  const beard = pointedHat && resolved.beard
  return {
    key: `mage:${pointedHat ? 'pointed' : 'cap'}:${beard ? 1 : 0}:${hair}`,
    hair,
    beard,
    skirt: false,
    pointedHat
  }
}

/**
 * GPU-skinned instanced humanoid renderer for `threejs-crowd`.
 * Packs all agents' 15 bone matrices into one `64 × N` RGBA32F `DataTexture` and renders every outfit silhouette
 * bucket as a single `InstancedMesh` (typically 2–8 draw calls total for 120+ agents), with per-instance seeded
 * skin, hair and clothing colours.
 */
export class CrowdHumanoidRenderer {
  /** Group holding the instanced outfit meshes; add to the crowd's scene object. */
  readonly object = new Group()
  /** Active instanced meshes (one per non-empty silhouette bucket). */
  readonly meshes: InstancedMesh[] = []
  private readonly boneData: Float32Array
  private readonly boneTexture: DataTexture
  private readonly material: MeshStandardNodeMaterial
  private readonly capacity: number

  constructor(agentCount: number, crowdSeed: number, appearance: AppearanceOptions) {
    this.object.name = 'CrowdHumanoids'
    this.capacity = Math.max(1, agentCount)
    this.boneData = new Float32Array(this.capacity * ROW_FLOATS)
    this.boneTexture = new DataTexture(this.boneData, TEX_WIDTH, this.capacity, RGBAFormat, FloatType)
    this.boneTexture.minFilter = NearestFilter
    this.boneTexture.magFilter = NearestFilter
    this.boneTexture.generateMipmaps = false
    this.boneTexture.needsUpdate = true

    this.material = createInstancedHumanoidMaterial(this.boneTexture)

    // Resolve each agent's seeded appearance and group into silhouette buckets.
    const buckets = new Map<string, BucketSpec>()
    const combinedSeed = (crowdSeed ^ Math.imul(Math.round(appearance.seed) | 0, 0x9e3779b1)) >>> 0
    for (let i = 0; i < agentCount; i++) {
      const resolved = resolveAppearance({
        outfit: appearance.outfit,
        hair: appearance.hair,
        seed: mixSeed(combinedSeed, i)
      })
      const info = bucketOf(resolved, appearance.hair)
      let bucket = buckets.get(info.key)
      if (!bucket) {
        bucket = {
          key: info.key,
          template: {
            ...resolved,
            hair: info.hair,
            beard: info.beard,
            skirt: info.skirt,
            pointedHat: info.pointedHat
          },
          agents: []
        }
        buckets.set(info.key, bucket)
      }
      bucket.agents.push({ row: i, appearance: resolved })
    }

    for (const bucket of buckets.values()) {
      const count = bucket.agents.length
      if (!count) continue
      const geometry = buildHumanoidGeometry(bucket.template, { height: 1.75, forInstancing: true })
      // Drop unused uvec4 skinIndex on instanced crowd meshes so vertex buffer count stays <= 8 on WebGPU.
      geometry.deleteAttribute('skinIndex')
      const rows = new Float32Array(count)

      for (let slot = 0; slot < count; slot++) {
        const entry = bucket.agents[slot]
        const a = entry.appearance
        rows[slot] = entry.row
        // Pack the 5 per-agent RGB palette colours into texels 60..63 (floats 240..255) of this agent's row.
        const po = entry.row * ROW_FLOATS + 60 * 4
        this.boneData[po] = a.skin[0]
        this.boneData[po + 1] = a.skin[1]
        this.boneData[po + 2] = a.skin[2]
        this.boneData[po + 3] = a.hairColor[0]
        this.boneData[po + 4] = a.hairColor[1]
        this.boneData[po + 5] = a.hairColor[2]
        this.boneData[po + 6] = a.primary[0]
        this.boneData[po + 7] = a.primary[1]
        this.boneData[po + 8] = a.primary[2]
        this.boneData[po + 9] = a.secondary[0]
        this.boneData[po + 10] = a.secondary[1]
        this.boneData[po + 11] = a.secondary[2]
        this.boneData[po + 12] = a.trim[0]
        this.boneData[po + 13] = a.trim[1]
        this.boneData[po + 14] = a.trim[2]
        this.boneData[po + 15] = 1
      }

      geometry.setAttribute('instRow', new InstancedBufferAttribute(rows, 1))

      const mesh = new InstancedMesh(geometry, this.material, count)
      mesh.name = `Crowd.${bucket.key}`
      mesh.count = count
      mesh.castShadow = true
      mesh.receiveShadow = true
      mesh.frustumCulled = false
      for (let slot = 0; slot < count; slot++) mesh.setMatrixAt(slot, IDENTITY)
      mesh.instanceMatrix.needsUpdate = true
      this.meshes.push(mesh)
      this.object.add(mesh)
    }
  }

  /** Uploads every agent's 15 live bone transforms into the shared bone texture. */
  update(agents: readonly CrowdRenderAgent[]): void {
    const data = this.boneData
    const cap = this.capacity
    for (let aIdx = 0; aIdx < agents.length; aIdx++) {
      const a = agents[aIdx]
      if (a.index >= cap) continue
      const k = a.height / 1.75
      _s.set(k, k, k)
      const rowOffset = a.index * ROW_FLOATS
      const bodies = a.bodies
      const n = Math.min(BONE_COUNT, bodies.length)
      for (let i = 0; i < n; i++) {
        const b = bodies[i]
        _m.compose(b.position, b.quaternion, _s).multiply(HUMANOID_REST_INVERSES[i])
        data.set(_m.elements, rowOffset + i * 16)
      }
    }
    this.boneTexture.needsUpdate = true
  }

  /** Frees geometries, instanced meshes, bone texture and material. */
  dispose(): void {
    for (const m of this.meshes) {
      this.object.remove(m)
      m.dispose()
      m.geometry.dispose()
    }
    this.meshes.length = 0
    this.boneTexture.dispose()
    this.material.dispose()
  }
}
