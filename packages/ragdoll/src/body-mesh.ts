import {
  BufferAttribute,
  BufferGeometry,
  IntType,
  InterleavedBuffer,
  InterleavedBufferAttribute,
  Sphere,
  Uint16BufferAttribute,
  Vector3
} from 'three/webgpu'
import { BONE_INDEX, SURFACE_ZONE, type ResolvedAppearance, type Rgb } from './appearance.ts'

/** Smoothstep in `[0, 1]`. */
export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

/** Up to 4 `(boneIndex, weight)` pairs for one vertex. */
export type SkinEntry = readonly [bone: number, weight: number]

/** Per-vertex material properties stored in the `surface` vec4 attribute. */
export interface SurfaceProps {
  roughness: number
  metalness: number
  zone: number
  detail?: number
}

/**
 * Indexed procedural skinned-mesh builder accumulating positions, UVs, vertex colours, skin indices/weights,
 * per-vertex surface attributes and triangles. Computes smooth normals per weld group so hard clothing seams
 * stay crisp while organic skin and fabric curves shade smoothly.
 */
export class SkinnedMeshBuilder {
  readonly pos: number[] = []
  readonly uv: number[] = []
  readonly col: number[] = []
  readonly skinIdx: number[] = []
  readonly skinWgt: number[] = []
  readonly surf: number[] = []
  readonly idx: number[] = []
  /** When true, tintable zones store shading multipliers around 1 so crowd instance colours tint cleanly. */
  readonly forInstancing: boolean
  readonly appearance: ResolvedAppearance

  constructor(appearance: ResolvedAppearance, forInstancing = false) {
    this.appearance = appearance
    this.forInstancing = forInstancing
  }

  /** Number of vertices added so far. */
  get vertexCount(): number {
    return this.pos.length / 3
  }

  /** Resolves vertex colour for a zone: baked RGB in single-ragdoll mode, or luminance/shading multiplier for instancing. */
  colorFor(zone: number, shade = 1, tint?: Rgb): Rgb {
    if (this.forInstancing) {
      // Tintable zones (skin, hair, primary, secondary, trim) receive per-instance colour in the crowd shader.
      if (
        zone === SURFACE_ZONE.skin ||
        zone === SURFACE_ZONE.hair ||
        zone === SURFACE_ZONE.primary ||
        zone === SURFACE_ZONE.secondary ||
        zone === SURFACE_ZONE.trim
      ) {
        return tint ? [shade * tint[0], shade * tint[1], shade * tint[2]] : [shade, shade, shade]
      }
    }
    const base: Rgb =
      tint ??
      (zone === SURFACE_ZONE.skin
        ? this.appearance.skin
        : zone === SURFACE_ZONE.hair
          ? this.appearance.hairColor
          : zone === SURFACE_ZONE.primary
            ? this.appearance.primary
            : zone === SURFACE_ZONE.secondary
              ? this.appearance.secondary
              : zone === SURFACE_ZONE.leather
                ? this.appearance.leather
                : zone === SURFACE_ZONE.trim
                  ? this.appearance.trim
                  : zone === SURFACE_ZONE.metal
                    ? this.appearance.metal
                    : [0.9, 0.9, 0.9])
    return [
      Math.max(0, Math.min(1, base[0] * shade)),
      Math.max(0, Math.min(1, base[1] * shade)),
      Math.max(0, Math.min(1, base[2] * shade))
    ]
  }

  /** Adds a vertex with normalized skin weights (always summing to 1 across up to 4 bones). */
  addVertex(
    x: number,
    y: number,
    z: number,
    u: number,
    v: number,
    rgb: Rgb,
    weights: readonly SkinEntry[],
    surface: SurfaceProps
  ): number {
    const id = this.pos.length / 3
    this.pos.push(x, y, z)
    this.uv.push(u, v)
    this.col.push(rgb[0], rgb[1], rgb[2])

    // Accumulate and normalize up to 4 positive weights.
    const bi = [0, 0, 0, 0]
    const bw = [0, 0, 0, 0]
    let count = 0
    let sum = 0
    for (let i = 0; i < weights.length; i++) {
      const [b, w] = weights[i]
      if (!(w > 1e-6)) continue
      // Merge duplicate bone entries if present.
      let merged = false
      for (let k = 0; k < count; k++) {
        if (bi[k] === b) {
          bw[k] += w
          sum += w
          merged = true
          break
        }
      }
      if (!merged && count < 4) {
        bi[count] = b
        bw[count] = w
        sum += w
        count++
      }
    }
    if (sum > 1e-6) {
      const inv = 1 / sum
      bw[0] *= inv
      bw[1] *= inv
      bw[2] *= inv
      bw[3] *= inv
    } else {
      bi[0] = weights[0]?.[0] ?? 0
      bw[0] = 1
    }
    this.skinIdx.push(bi[0], bi[1], bi[2], bi[3])
    this.skinWgt.push(bw[0], bw[1], bw[2], bw[3])
    this.surf.push(surface.roughness, surface.metalness, surface.zone, surface.detail ?? 0.5)
    return id
  }

  /** Adds a counter-clockwise triangle. */
  addTri(a: number, b: number, c: number): void {
    this.idx.push(a, b, c)
  }

  /** Adds a counter-clockwise quad split cleanly across its diagonal. */
  addQuad(a: number, b: number, c: number, d: number): void {
    this.idx.push(a, b, c, a, c, d)
  }

  /** Connects two closed rings of equal length (`flip = true` for downward-ordered rings). */
  stitchRings(r0: readonly number[], r1: readonly number[], flip = false): void {
    const n = r0.length
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      if (flip) this.addQuad(r0[i], r1[i], r1[j], r0[j])
      else this.addQuad(r0[i], r0[j], r1[j], r1[i])
    }
  }

  /** Connects two open strips of equal length. */
  stitchOpen(r0: readonly number[], r1: readonly number[], flip = false): void {
    for (let i = 0; i < r0.length - 1; i++) {
      if (flip) this.addQuad(r0[i], r1[i], r1[i + 1], r0[i + 1])
      else this.addQuad(r0[i], r0[i + 1], r1[i + 1], r1[i])
    }
  }

  /** Caps a closed ring to a centre vertex (`flip = true` for downward-facing caps). */
  capRing(ring: readonly number[], center: number, flip = false): void {
    const n = ring.length
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      if (flip) this.addTri(ring[j], ring[i], center)
      else this.addTri(ring[i], ring[j], center)
    }
  }

  /** Adds an ellipsoidal solid (ears, eyeballs, buckles, clasps, pouches, buttons, pauldrons). */
  addEllipsoid(
    cx: number,
    cy: number,
    cz: number,
    rx: number,
    ry: number,
    rz: number,
    segU: number,
    segV: number,
    rgb: Rgb,
    weights: readonly SkinEntry[],
    surface: SurfaceProps
  ): void {
    const rings: number[][] = []
    const top = this.addVertex(cx, cy + ry, cz, 0.5, 1, rgb, weights, surface)
    const bot = this.addVertex(cx, cy - ry, cz, 0.5, 0, rgb, weights, surface)
    for (let v = 1; v < segV; v++) {
      const theta = (v / segV) * Math.PI
      const st = Math.sin(theta)
      const ct = Math.cos(theta)
      const ring: number[] = []
      for (let u = 0; u < segU; u++) {
        const phi = (u / segU) * Math.PI * 2
        ring.push(
          this.addVertex(
            cx + rx * st * Math.sin(phi),
            cy + ry * ct,
            cz + rz * st * Math.cos(phi),
            u / segU,
            1 - v / segV,
            rgb,
            weights,
            surface
          )
        )
      }
      rings.push(ring)
    }
    if (rings.length) {
      this.capRing(rings[0], top, true)
      for (let r = 0; r < rings.length - 1; r++) this.stitchRings(rings[r], rings[r + 1], true)
      this.capRing(rings[rings.length - 1], bot, false)
    }
  }

  /**
   * Builds the final `BufferGeometry`, scaling vertex positions by `scale` (1 for reference height 1.75 m).
   * Normals are area-weighted smooth vertex normals; `skinIndex` uses `IntType` so WebGPU and WebGL2 both
   * bind `uvec4` cleanly.
   */
  toGeometry(scale = 1): BufferGeometry {
    const count = this.vertexCount
    const positions = new Float32Array(this.pos.length)
    for (let i = 0; i < this.pos.length; i++) positions[i] = this.pos[i] * scale

    const normals = new Float32Array(this.pos.length)
    for (let i = 0; i < this.idx.length; i += 3) {
      const a = this.idx[i] * 3
      const b = this.idx[i + 1] * 3
      const c = this.idx[i + 2] * 3
      const ax = positions[a],
        ay = positions[a + 1],
        az = positions[a + 2]
      const e1x = positions[b] - ax,
        e1y = positions[b + 1] - ay,
        e1z = positions[b + 2] - az
      const e2x = positions[c] - ax,
        e2y = positions[c + 1] - ay,
        e2z = positions[c + 2] - az
      const nx = e1y * e2z - e1z * e2y
      const ny = e1z * e2x - e1x * e2z
      const nz = e1x * e2y - e1y * e2x
      normals[a] += nx
      normals[a + 1] += ny
      normals[a + 2] += nz
      normals[b] += nx
      normals[b + 1] += ny
      normals[b + 2] += nz
      normals[c] += nx
      normals[c + 1] += ny
      normals[c + 2] += nz
    }
    for (let i = 0; i < count; i++) {
      const o = i * 3
      const len = Math.hypot(normals[o], normals[o + 1], normals[o + 2])
      if (len > 1e-12) {
        normals[o] /= len
        normals[o + 1] /= len
        normals[o + 2] /= len
      } else {
        normals[o + 1] = 1
      }
    }

    const geometry = new BufferGeometry()
    if (this.forInstancing) {
      // Interleave position(3) + normal(3) + uv(2) into 1 vertex buffer so total buffers stay <= 6 on WebGPU.
      const stride = 8
      const interleaved = new Float32Array(count * stride)
      for (let i = 0; i < count; i++) {
        const o = i * stride
        const p3 = i * 3
        const u2 = i * 2
        interleaved[o] = positions[p3]
        interleaved[o + 1] = positions[p3 + 1]
        interleaved[o + 2] = positions[p3 + 2]
        interleaved[o + 3] = normals[p3]
        interleaved[o + 4] = normals[p3 + 1]
        interleaved[o + 5] = normals[p3 + 2]
        interleaved[o + 6] = this.uv[u2]
        interleaved[o + 7] = this.uv[u2 + 1]
      }
      const ib = new InterleavedBuffer(interleaved, stride)
      geometry.setAttribute('position', new InterleavedBufferAttribute(ib, 3, 0))
      geometry.setAttribute('normal', new InterleavedBufferAttribute(ib, 3, 3))
      geometry.setAttribute('uv', new InterleavedBufferAttribute(ib, 2, 6))
      geometry.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 3))
      geometry.setAttribute('skinIndexF', new BufferAttribute(new Float32Array(this.skinIdx), 4))
      geometry.setAttribute('skinWeight', new BufferAttribute(new Float32Array(this.skinWgt), 4))
      geometry.setAttribute('surface', new BufferAttribute(new Float32Array(this.surf), 4))
    } else {
      geometry.setAttribute('position', new BufferAttribute(positions, 3))
      geometry.setAttribute('normal', new BufferAttribute(normals, 3))
      geometry.setAttribute('uv', new BufferAttribute(new Float32Array(this.uv), 2))
      geometry.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 3))
      const skinIndexAttr = new Uint16BufferAttribute(new Uint16Array(this.skinIdx), 4)
      skinIndexAttr.gpuType = IntType
      geometry.setAttribute('skinIndex', skinIndexAttr)
      geometry.setAttribute('skinIndexF', new BufferAttribute(new Float32Array(this.skinIdx), 4))
      geometry.setAttribute('skinWeight', new BufferAttribute(new Float32Array(this.skinWgt), 4))
      geometry.setAttribute('surface', new BufferAttribute(new Float32Array(this.surf), 4))
    }

    const indexArray = count > 65535 ? new Uint32Array(this.idx) : new Uint16Array(this.idx)
    geometry.setIndex(new BufferAttribute(indexArray, 1))
    geometry.boundingSphere = new Sphere(new Vector3(0, 0.9 * scale, 0), 1.35 * scale)
    return geometry
  }
}

const B = BONE_INDEX

const SKIN_SURF: SurfaceProps = { roughness: 0.62, metalness: 0, zone: SURFACE_ZONE.skin, detail: 0.25 }
const EYE_SURF: SurfaceProps = { roughness: 0.14, metalness: 0, zone: SURFACE_ZONE.detail, detail: 0 }
const BROW_SURF: SurfaceProps = { roughness: 0.72, metalness: 0, zone: SURFACE_ZONE.hair, detail: 0.4 }

/** Smooth skinning weights along the central torso → neck → head spine chain (strictly adjacent bones). */
export function spineWeights(y: number): SkinEntry[] {
  if (y < 0.98) return [[B.hips, 1]]
  if (y < 1.09) {
    const t = smoothstep(0.98, 1.09, y)
    return [
      [B.hips, 1 - t],
      [B.spine, t]
    ]
  }
  if (y < 1.15) return [[B.spine, 1]]
  if (y < 1.26) {
    const t = smoothstep(1.15, 1.26, y)
    return [
      [B.spine, 1 - t],
      [B.chest, t]
    ]
  }
  if (y < 1.425) return [[B.chest, 1]]
  if (y < 1.495) {
    const t = smoothstep(1.425, 1.495, y)
    return [
      [B.chest, 1 - t],
      [B.neck, t]
    ]
  }
  if (y < 1.54) return [[B.neck, 1]]
  if (y < 1.6) {
    const t = smoothstep(1.54, 1.6, y)
    return [
      [B.neck, 1 - t],
      [B.head, t]
    ]
  }
  return [[B.head, 1]]
}

/** Smooth skinning weights along one arm (`side = +1` left, `-1` right), hands riding on lowerArm. */
export function armWeights(side: 1 | -1, y: number, distFromShoulder: number): SkinEntry[] {
  const upper = side > 0 ? B.leftUpperArm : B.rightUpperArm
  const lower = side > 0 ? B.leftLowerArm : B.rightLowerArm
  if (distFromShoulder < 0.085) {
    const t = smoothstep(0.0, 0.085, distFromShoulder)
    return [
      [B.chest, 1 - t],
      [upper, t]
    ]
  }
  if (y > 1.175) return [[upper, 1]]
  if (y > 1.075) {
    const t = smoothstep(1.175, 1.075, y)
    return [
      [upper, 1 - t],
      [lower, t]
    ]
  }
  return [[lower, 1]]
}

/** Smooth skinning weights along one leg (`side = +1` left, `-1` right). */
export function legWeights(side: 1 | -1, y: number): SkinEntry[] {
  const upper = side > 0 ? B.leftUpperLeg : B.rightUpperLeg
  const lower = side > 0 ? B.leftLowerLeg : B.rightLowerLeg
  const foot = side > 0 ? B.leftFoot : B.rightFoot
  if (y > 0.87) {
    const t = smoothstep(0.95, 0.84, y)
    return [
      [B.hips, 1 - t],
      [upper, t]
    ]
  }
  if (y > 0.56) return [[upper, 1]]
  if (y > 0.44) {
    const t = smoothstep(0.56, 0.44, y)
    return [
      [upper, 1 - t],
      [lower, t]
    ]
  }
  if (y > 0.13) return [[lower, 1]]
  if (y > 0.055) {
    const t = smoothstep(0.13, 0.055, y)
    return [
      [lower, 1 - t],
      [foot, t]
    ]
  }
  return [[foot, 1]]
}

/**
 * Evaluates a human torso/neck/head cross-section point at height `y` and azimuth `phi` (0 = +Z front,
 * pi/2 = +X left, pi = -Z back, 3pi/2 = -X right) with anatomical sculpting (pectorals, spine groove,
 * clavicles, jawline, nose, brow, eye sockets, cheekbones).
 */
interface TorsoRingSpec {
  y: number
  rx: number
  rzFront: number
  rzBack: number
  zOff: number
  /** Extra shaping tag. */
  kind?: 'pelvis' | 'waist' | 'chest' | 'shoulder' | 'neck' | 'jaw' | 'mouth' | 'nose' | 'eyes' | 'brow' | 'crown'
}

const TORSO_RINGS: readonly TorsoRingSpec[] = [
  // r = 0: pelvis base (splits seamlessly into both thighs)
  { y: 0.935, rx: 0.156, rzFront: 0.098, rzBack: 0.112, zOff: 0.0, kind: 'pelvis' },
  // r = 1: iliac crest / hips
  { y: 0.995, rx: 0.146, rzFront: 0.095, rzBack: 0.104, zOff: 0.002, kind: 'pelvis' },
  // r = 2: lower waist
  { y: 1.055, rx: 0.132, rzFront: 0.09, rzBack: 0.092, zOff: 0.004, kind: 'waist' },
  // r = 3: narrow waist
  { y: 1.115, rx: 0.128, rzFront: 0.09, rzBack: 0.09, zOff: 0.005, kind: 'waist' },
  // r = 4: lower ribcage
  { y: 1.185, rx: 0.144, rzFront: 0.098, rzBack: 0.096, zOff: 0.005, kind: 'chest' },
  // r = 5: mid chest
  { y: 1.255, rx: 0.16, rzFront: 0.105, rzBack: 0.102, zOff: 0.005, kind: 'chest' },
  // r = 6: underarm / axilla (bottom of armhole)
  { y: 1.31, rx: 0.172, rzFront: 0.106, rzBack: 0.102, zOff: 0.004, kind: 'chest' },
  // r = 7: mid shoulder (middle of armhole)
  { y: 1.365, rx: 0.186, rzFront: 0.104, rzBack: 0.1, zOff: 0.003, kind: 'shoulder' },
  // r = 8: shoulder top / clavicle (top of armhole)
  { y: 1.43, rx: 0.176, rzFront: 0.092, rzBack: 0.092, zOff: 0.002, kind: 'shoulder' },
  // r = 9: trapezius / neck root (natural broad shoulders into cylindrical neck)
  { y: 1.472, rx: 0.092, rzFront: 0.068, rzBack: 0.072, zOff: 0.003, kind: 'neck' },
  // r = 10: lower neck
  { y: 1.498, rx: 0.058, rzFront: 0.058, rzBack: 0.06, zOff: 0.005, kind: 'neck' },
  // r = 11: mid neck (natural cylindrical proportion)
  { y: 1.528, rx: 0.055, rzFront: 0.055, rzBack: 0.058, zOff: 0.007, kind: 'neck' },
  // r = 12: upper neck / under-jaw
  { y: 1.552, rx: 0.058, rzFront: 0.064, rzBack: 0.06, zOff: 0.01, kind: 'jaw' },
  // r = 13: chin / defined jawline
  { y: 1.576, rx: 0.07, rzFront: 0.094, rzBack: 0.076, zOff: 0.012, kind: 'jaw' },
  // r = 14: mouth / lower cheeks
  { y: 1.606, rx: 0.078, rzFront: 0.096, rzBack: 0.086, zOff: 0.012, kind: 'mouth' },
  // r = 15: nose tip / cheekbones
  { y: 1.636, rx: 0.083, rzFront: 0.098, rzBack: 0.092, zOff: 0.011, kind: 'nose' },
  // r = 16: eye sockets / nose bridge
  { y: 1.662, rx: 0.084, rzFront: 0.095, rzBack: 0.096, zOff: 0.01, kind: 'eyes' },
  // r = 17: brow ridge / temples
  { y: 1.684, rx: 0.085, rzFront: 0.098, rzBack: 0.097, zOff: 0.009, kind: 'brow' },
  // r = 18: forehead / upper cranium
  { y: 1.71, rx: 0.08, rzFront: 0.091, rzBack: 0.093, zOff: 0.006, kind: 'crown' },
  // r = 19: upper skull dome
  { y: 1.734, rx: 0.062, rzFront: 0.071, rzBack: 0.074, zOff: 0.004, kind: 'crown' },
  // r = 20: crown ring
  { y: 1.748, rx: 0.032, rzFront: 0.038, rzBack: 0.04, zOff: 0.003, kind: 'crown' }
]

/** Computes a sculpted torso/neck/head point and subtle skin shading value at ring `spec` and angle `phi`. */
function sampleTorsoPoint(
  spec: TorsoRingSpec,
  phi: number
): { x: number; y: number; z: number; shade: number; isLip: boolean } {
  const sp = Math.sin(phi)
  const cp = Math.cos(phi)
  let x = spec.rx * sp
  let y = spec.y
  let rz = cp >= 0 ? spec.rzFront : spec.rzBack
  let z = spec.zOff + rz * cp
  let shade = 1.0
  let isLip = false

  // Torso anatomical contours: gentle sternum/spine indentation, broad shoulders, gluteal curve.
  if (spec.kind === 'chest' || spec.kind === 'shoulder') {
    const box = Math.pow(Math.abs(sp), 1.65) + Math.pow(Math.abs(cp), 1.65)
    const sq = 1 / Math.pow(Math.max(0.18, box), 1 / 1.65)
    const mixSq = 0.14
    x *= 1 + (sq - 1) * mixSq
    z = spec.zOff + (z - spec.zOff) * (1 + (sq - 1) * mixSq * 0.45)
    if (cp > 0.3) z += 0.004 * Math.sin(Math.abs(sp) * Math.PI) * cp
    if (cp < -0.7) {
      z += 0.006 * Math.pow(-cp, 4)
      shade *= 0.94
    }
  } else if (spec.kind === 'pelvis') {
    if (cp < -0.3) {
      const cheek = Math.sin(Math.min(1, Math.abs(sp) * 1.6) * Math.PI)
      z -= 0.01 * cheek * -cp
    }
  } else if (spec.kind === 'neck') {
    shade = spec.y > 1.51 ? 0.9 : 0.95
  } else if (spec.kind === 'jaw') {
    // Defined chin projection and angular mandible jaw corners.
    if (cp > 0.65) {
      const chin = Math.pow((cp - 0.65) / 0.35, 1.8)
      z += 0.01 * chin
      y -= 0.008 * chin
    } else if (cp > -0.1 && Math.abs(sp) > 0.65) {
      x *= 1.06 // sculpted jaw angle
    } else if (cp < -0.2) {
      y += 0.005 * -cp
      shade *= 0.92
    }
  } else if (spec.kind === 'mouth') {
    if (cp > 0.8 && Math.abs(sp) < 0.38) {
      const mouth = Math.cos((Math.abs(sp) / 0.38) * Math.PI * 0.5)
      z += 0.009 * mouth
      isLip = Math.abs(sp) < 0.28
    }
    if (cp > 0.2 && Math.abs(sp) > 0.45 && Math.abs(sp) < 0.85) shade *= 0.97
  } else if (spec.kind === 'nose') {
    if (cp > 0.8 && Math.abs(sp) < 0.28) {
      const nose = Math.pow(Math.cos((Math.abs(sp) / 0.28) * Math.PI * 0.5), 1.4)
      z += 0.025 * nose
      y -= 0.004 * nose
      shade *= 1.03
    }
    if (cp > 0.35 && Math.abs(sp) > 0.35 && Math.abs(sp) < 0.78) {
      z += 0.006 * cp
    }
  } else if (spec.kind === 'eyes') {
    if (cp > 0.84 && Math.abs(sp) < 0.16) {
      const bridge = Math.cos((Math.abs(sp) / 0.16) * Math.PI * 0.5)
      z += 0.016 * bridge
    } else if (cp > 0.55 && Math.abs(sp) >= 0.16 && Math.abs(sp) < 0.58) {
      const orbit = Math.sin(((Math.abs(sp) - 0.16) / 0.42) * Math.PI)
      z -= 0.011 * orbit
      shade *= 0.85
    }
  } else if (spec.kind === 'brow') {
    if (cp > 0.55 && Math.abs(sp) < 0.65) {
      const brow = Math.cos((Math.abs(sp) / 0.65) * Math.PI * 0.5)
      z += 0.01 * brow * cp
    }
  }

  return { x, y, z, shade, isLip }
}

/**
 * Builds the continuous, watertight procedural human body:
 * torso + neck + sculpted head (nose, brow, eye sockets, eyes, eyebrows, ears) +
 * continuous stitched arms with sculpted hands (palm, thumb, fingers on lowerArm bone) +
 * continuous stitched legs with sculpted calves and shoes/feet resting at y = 0.
 */
export function buildHumanBody(b: SkinnedMeshBuilder, options: { bareSkinFeet?: boolean } = {}): void {
  const N = 20 // torso/neck/head radial segments
  const torsoRings: number[][] = []

  for (let r = 0; r < TORSO_RINGS.length; r++) {
    const spec = TORSO_RINGS[r]
    const ring: number[] = []
    const baseWeights = spineWeights(spec.y)
    for (let i = 0; i < N; i++) {
      const phi = (i / N) * Math.PI * 2
      const pt = sampleTorsoPoint(spec, phi)
      // Blend armhole rim vertices slightly toward shoulder bones for clean deltoid deformation.
      let weights = baseWeights
      if (r >= 6 && r <= 8) {
        const leftRim = i >= 3 && i <= 7
        const rightRim = i >= 13 && i <= 17
        if (leftRim || rightRim) {
          const armBone = leftRim ? B.leftUpperArm : B.rightUpperArm
          const centerDist = leftRim ? Math.abs(i - 5) : Math.abs(i - 15)
          const wArm = r === 7 && centerDist <= 1 ? 0.35 : centerDist <= 1 ? 0.25 : 0.12
          weights = [
            [B.chest, 1 - wArm],
            [armBone, wArm]
          ]
        }
      }
      const rgb = pt.isLip
        ? b.colorFor(SURFACE_ZONE.detail, 1.0, b.appearance.lips)
        : b.colorFor(SURFACE_ZONE.skin, pt.shade)
      const surf = pt.isLip ? { roughness: 0.48, metalness: 0, zone: SURFACE_ZONE.detail, detail: 0.1 } : SKIN_SURF
      ring.push(b.addVertex(pt.x, pt.y, pt.z, i / N, (spec.y - 0.93) / 0.82, rgb, weights, surf))
    }
    torsoRings.push(ring)
  }

  // Stitch torso rings upward, leaving the left (cols 3..6) and right (cols 13..16) armholes open on rows 6..8.
  for (let r = 0; r < torsoRings.length - 1; r++) {
    const r0 = torsoRings[r]
    const r1 = torsoRings[r + 1]
    for (let i = 0; i < N; i++) {
      if ((r === 6 || r === 7) && ((i >= 3 && i <= 6) || (i >= 13 && i <= 16))) continue
      const j = (i + 1) % N
      b.addQuad(r0[i], r0[j], r1[j], r1[i])
    }
  }

  // Cap top of head cleanly at y = 1.752.
  const crown = b.addVertex(0, 1.752, 0.004, 0.5, 1, b.colorFor(SURFACE_ZONE.skin, 1.0), [[B.head, 1]], SKIN_SURF)
  b.capRing(torsoRings[torsoRings.length - 1], crown, false)

  // Sculpted facial features (eyes, pupils/irises, eyebrows, ears) — all skinned 100% to `head`.
  buildFaceDetails(b)

  // Continuous stitched arms + sculpted hands (riding on leftLowerArm / rightLowerArm).
  const leftArmhole = [
    torsoRings[7][3],
    torsoRings[8][3],
    torsoRings[8][4],
    torsoRings[8][5],
    torsoRings[8][6],
    torsoRings[8][7],
    torsoRings[7][7],
    torsoRings[6][7],
    torsoRings[6][6],
    torsoRings[6][5],
    torsoRings[6][4],
    torsoRings[6][3]
  ]
  const rightArmhole = [
    torsoRings[7][17],
    torsoRings[6][17],
    torsoRings[6][16],
    torsoRings[6][15],
    torsoRings[6][14],
    torsoRings[6][13],
    torsoRings[7][13],
    torsoRings[8][13],
    torsoRings[8][14],
    torsoRings[8][15],
    torsoRings[8][16],
    torsoRings[8][17]
  ]
  buildArm(b, 1, leftArmhole)
  buildArm(b, -1, rightArmhole)

  // Continuous watertight pelvis-to-leg Y-junction + sculpted thighs, knees, calves, ankles and shoes.
  const pelvis = torsoRings[0]
  const cWeights: SkinEntry[] = [
    [B.hips, 0.5],
    [B.leftUpperLeg, 0.25],
    [B.rightUpperLeg, 0.25]
  ]
  const crotchSkin = b.colorFor(SURFACE_ZONE.skin, 0.88)
  const cFront = b.addVertex(0, 0.865, 0.052, 0.5, 0.0, crotchSkin, cWeights, SKIN_SURF)
  const cMid = b.addVertex(0, 0.842, 0.0, 0.5, 0.0, crotchSkin, cWeights, SKIN_SURF)
  const cBack = b.addVertex(0, 0.865, -0.056, 0.5, 0.0, crotchSkin, cWeights, SKIN_SURF)

  const leftHipLoop = [
    pelvis[0],
    pelvis[1],
    pelvis[2],
    pelvis[3],
    pelvis[4],
    pelvis[5],
    pelvis[6],
    pelvis[7],
    pelvis[8],
    pelvis[9],
    pelvis[10],
    cBack,
    cMid,
    cFront
  ]
  const rightHipLoop = [
    pelvis[0],
    cFront,
    cMid,
    cBack,
    pelvis[10],
    pelvis[11],
    pelvis[12],
    pelvis[13],
    pelvis[14],
    pelvis[15],
    pelvis[16],
    pelvis[17],
    pelvis[18],
    pelvis[19]
  ]
  buildLegAndFoot(b, 1, leftHipLoop, options.bareSkinFeet ?? false)
  buildLegAndFoot(b, -1, rightHipLoop, options.bareSkinFeet ?? false)
}

/** Adds sculpted eyes (grounded sclera, iris, pupil, upper lash/lid), sculpted nose, eyebrows and ears (100% `head`). */
function buildFaceDetails(b: SkinnedMeshBuilder): void {
  const headW: SkinEntry[] = [[B.head, 1]]
  // Muted warm-ivory sclera so eyes never look like stark glowing white pinpricks on dark skin.
  const sclera: Rgb = [0.58, 0.53, 0.48]
  const iris = b.appearance.eyeColor
  const pupil: Rgb = [0.02, 0.02, 0.025]
  const lash: Rgb = [0.05, 0.04, 0.035]
  const browCol = b.colorFor(SURFACE_ZONE.hair, 0.85)
  const earCol = b.colorFor(SURFACE_ZONE.skin, 0.94)
  const noseCol = b.colorFor(SURFACE_ZONE.skin, 0.98)

  // Sculpted nasal bridge & rounded nose tip sitting cleanly between the eyes.
  b.addEllipsoid(0, 1.648, 0.108, 0.01, 0.016, 0.012, 8, 5, noseCol, headW, SKIN_SURF)
  b.addEllipsoid(0, 1.635, 0.114, 0.012, 0.009, 0.011, 8, 5, noseCol, headW, SKIN_SURF)

  for (const side of [1, -1] as const) {
    // Grounded sclera nestled inside the recessed eye orbit.
    const ex = side * 0.031
    const ey = 1.66
    const ez = 0.088
    b.addEllipsoid(ex, ey, ez, 0.0125, 0.0075, 0.008, 8, 5, sclera, headW, EYE_SURF)
    // Larger natural iris & pupil.
    b.addEllipsoid(ex, ey, ez + 0.0046, 0.0072, 0.0066, 0.0042, 8, 4, iris, headW, EYE_SURF)
    b.addEllipsoid(ex, ey, ez + 0.0074, 0.0036, 0.0036, 0.0022, 6, 3, pupil, headW, EYE_SURF)
    // Dark upper lash / eyelid line framing the top of the eye naturally.
    b.addEllipsoid(ex, ey + 0.0062, ez + 0.0032, 0.0135, 0.0028, 0.0065, 8, 4, lash, headW, EYE_SURF)

    // Sculpted arched eyebrow along the brow ridge.
    const bx = side * 0.032
    b.addEllipsoid(bx, 1.68, 0.097, 0.019, 0.0042, 0.0055, 8, 4, browCol, headW, BROW_SURF)

    // Sculpted ear (outer helix + lobe) sitting neatly on the side of the head.
    b.addEllipsoid(side * 0.085, 1.646, 0.004, 0.011, 0.023, 0.015, 8, 6, earCol, headW, SKIN_SURF)
    b.addEllipsoid(side * 0.087, 1.63, 0.007, 0.008, 0.009, 0.009, 6, 4, earCol, headW, SKIN_SURF)
  }
}

/** Builds one continuous arm extruded from its 12-vertex chest armhole down to a sculpted hand with thumb & fingers. */
function buildArm(b: SkinnedMeshBuilder, side: 1 | -1, armholeRing: readonly number[]): void {
  const SEG = 12
  // Cross-sections from shoulder cap down to wrist, aligned with HUMANOID_BODIES upperArm/lowerArm centres.
  const sections: readonly { x: number; y: number; z: number; rx: number; rz: number; dist: number }[] = [
    // Deltoid shoulder cap curving outward and downward from armhole
    { x: side * 0.2, y: 1.37, z: 0.002, rx: 0.056, rz: 0.058, dist: 0.045 },
    { x: side * 0.206, y: 1.31, z: 0.0, rx: 0.049, rz: 0.052, dist: 0.095 },
    // Mid upper arm (bicep/tricep)
    { x: side * 0.21, y: 1.24, z: 0.0, rx: 0.045, rz: 0.048, dist: 0.16 },
    // Upper elbow
    { x: side * 0.214, y: 1.17, z: 0.0, rx: 0.042, rz: 0.043, dist: 0.23 },
    // Elbow crease (at joint anchor y = 1.125)
    { x: side * 0.216, y: 1.125, z: -0.003, rx: 0.041, rz: 0.042, dist: 0.28 },
    // Lower elbow / upper forearm
    { x: side * 0.22, y: 1.075, z: 0.002, rx: 0.043, rz: 0.044, dist: 0.33 },
    // Mid forearm
    { x: side * 0.225, y: 0.99, z: 0.004, rx: 0.037, rz: 0.039, dist: 0.42 },
    // Tapered wrist
    { x: side * 0.231, y: 0.9, z: 0.005, rx: 0.027, rz: 0.034, dist: 0.51 },
    // Hand heel / palm base (palms facing inward along -side*X, thumb on +Z)
    { x: side * 0.233, y: 0.865, z: 0.007, rx: 0.019, rz: 0.043, dist: 0.55 },
    // Mid palm / knuckles
    { x: side * 0.234, y: 0.818, z: 0.008, rx: 0.016, rz: 0.044, dist: 0.6 },
    // Proximal fingers (slight natural inward curl)
    { x: side * 0.229, y: 0.778, z: 0.008, rx: 0.013, rz: 0.039, dist: 0.64 },
    // Distal fingertips (tapered rounded mitten with subtle finger ridges)
    { x: side * 0.222, y: 0.746, z: 0.007, rx: 0.009, rz: 0.03, dist: 0.67 }
  ]

  let prev = armholeRing
  for (let s = 0; s < sections.length; s++) {
    const sec = sections[s]
    const weights = armWeights(side, sec.y, sec.dist)
    const ring: number[] = []
    const isHand = sec.y < 0.88
    for (let k = 0; k < SEG; k++) {
      const phi = (k / SEG) * Math.PI * 2
      const sp = Math.sin(phi)
      const cp = Math.cos(phi)
      let rx = sec.rx
      let rz = sec.rz
      let shade = 1.0
      if (isHand && sec.y < 0.8) {
        // Subtle 4-finger longitudinal ridge sculpting on the finger block.
        const fingerWave = 1 + 0.1 * Math.cos(cp * Math.PI * 3.5)
        rx *= fingerWave
        shade = 0.96 + 0.04 * fingerWave
      } else if (s === 4) {
        // Slight elbow crease shading on anterior side
        if (cp > 0.4) shade = 0.94
      }
      ring.push(
        b.addVertex(
          sec.x + rx * sp,
          sec.y,
          sec.z + rz * cp,
          k / SEG,
          s / (sections.length - 1),
          b.colorFor(SURFACE_ZONE.skin, shade),
          weights,
          SKIN_SURF
        )
      )
    }
    b.stitchRings(prev, ring, true)
    prev = ring
  }

  // Cap fingertips cleanly.
  const lowerW: SkinEntry[] = [[side > 0 ? B.leftLowerArm : B.rightLowerArm, 1]]
  const tip = b.addVertex(side * 0.219, 0.736, 0.007, 0.5, 1, b.colorFor(SURFACE_ZONE.skin, 0.95), lowerW, SKIN_SURF)
  b.capRing(prev, tip, true)

  // Sculpted thumb branching cleanly from the radial (+Z) edge of the palm (100% lowerArm bone).
  const thumbSegs = 6
  const thumbRings: number[][] = []
  const thumbSteps = [
    { x: side * 0.228, y: 0.858, z: 0.038, rx: 0.011, rz: 0.012 },
    { x: side * 0.221, y: 0.834, z: 0.056, rx: 0.01, rz: 0.011 },
    { x: side * 0.215, y: 0.808, z: 0.064, rx: 0.009, rz: 0.0095 },
    { x: side * 0.212, y: 0.788, z: 0.062, rx: 0.007, rz: 0.0075 }
  ]
  for (let t = 0; t < thumbSteps.length; t++) {
    const st = thumbSteps[t]
    const ring: number[] = []
    for (let k = 0; k < thumbSegs; k++) {
      const phi = (k / thumbSegs) * Math.PI * 2
      ring.push(
        b.addVertex(
          st.x + st.rx * Math.sin(phi),
          st.y,
          st.z + st.rz * Math.cos(phi),
          k / thumbSegs,
          t / (thumbSteps.length - 1),
          b.colorFor(SURFACE_ZONE.skin, 0.98),
          lowerW,
          SKIN_SURF
        )
      )
    }
    thumbRings.push(ring)
  }
  const thumbBase = b.addVertex(
    side * 0.231,
    0.866,
    0.032,
    0.5,
    0,
    b.colorFor(SURFACE_ZONE.skin, 0.94),
    lowerW,
    SKIN_SURF
  )
  b.capRing(thumbRings[0], thumbBase, false)
  for (let t = 0; t < thumbRings.length - 1; t++) b.stitchRings(thumbRings[t], thumbRings[t + 1], true)
  const thumbTip = b.addVertex(
    side * 0.211,
    0.781,
    0.06,
    0.5,
    1,
    b.colorFor(SURFACE_ZONE.skin, 0.96),
    lowerW,
    SKIN_SURF
  )
  b.capRing(thumbRings[thumbRings.length - 1], thumbTip, true)
}

/**
 * Builds one continuous leg extruded from its 14-vertex pelvis loop down through sculpted thigh,
 * knee, gastrocnemius calf, tapered ankle, and flat-soled shoe/foot resting at y = 0.
 */
function buildLegAndFoot(b: SkinnedMeshBuilder, side: 1 | -1, hipLoop: readonly number[], bareSkinFeet: boolean): void {
  const SEG = 14
  // Compute consistent azimuth angle for each index k=0..13 matching the pelvis loop's orientation around the hip!
  // Left loop: k=0 front (+Z), k=5 outer (+X), k=10 back (-Z), k=12 inner (-X).
  // Right loop: k=0 front (+Z), k=2 inner (+X), k=4 back (-Z), k=9 outer (-X).
  const hipX = side * 0.09
  const angles: number[] = []
  for (let k = 0; k < SEG; k++) {
    const v = hipLoop[k] * 3
    const dx = b.pos[v] - hipX
    const dz = b.pos[v + 2]
    angles.push(Math.atan2(dx, dz))
  }

  const legSections: readonly { y: number; rx: number; rzFront: number; rzBack: number; zOff: number }[] = [
    // Upper thigh
    { y: 0.815, rx: 0.082, rzFront: 0.086, rzBack: 0.09, zOff: -0.002 },
    // Mid thigh
    { y: 0.68, rx: 0.071, rzFront: 0.074, rzBack: 0.076, zOff: 0.0 },
    // Above knee
    { y: 0.555, rx: 0.058, rzFront: 0.06, rzBack: 0.058, zOff: 0.002 },
    // Knee joint (y = 0.50) — kneecap front
    { y: 0.5, rx: 0.055, rzFront: 0.06, rzBack: 0.054, zOff: 0.004 },
    // Below knee
    { y: 0.445, rx: 0.053, rzFront: 0.054, rzBack: 0.056, zOff: 0.0 },
    // Sculpted calf muscle (fuller posteriorly)
    { y: 0.34, rx: 0.056, rzFront: 0.05, rzBack: 0.066, zOff: -0.006 },
    // Lower shin
    { y: 0.215, rx: 0.043, rzFront: 0.042, rzBack: 0.047, zOff: -0.004 },
    // Tapered ankle (just above ankle joint y = 0.09)
    { y: 0.115, rx: 0.039, rzFront: 0.044, rzBack: 0.046, zOff: 0.0 }
  ]

  let prev = hipLoop
  for (let s = 0; s < legSections.length; s++) {
    const sec = legSections[s]
    const weights = legWeights(side, sec.y)
    const ring: number[] = []
    for (let k = 0; k < SEG; k++) {
      const phi = angles[k]
      const sp = Math.sin(phi)
      const cp = Math.cos(phi)
      const rz = cp >= 0 ? sec.rzFront : sec.rzBack
      const shade = s === 3 && cp < -0.4 ? 0.92 : 1.0
      ring.push(
        b.addVertex(
          hipX + sec.rx * sp,
          sec.y,
          sec.zOff + rz * cp,
          k / SEG,
          s / (legSections.length - 1),
          b.colorFor(SURFACE_ZONE.skin, shade),
          weights,
          SKIN_SURF
        )
      )
    }
    b.stitchRings(prev, ring, true)
    prev = ring
  }

  // Continuous shoe/foot extending from the ankle ring down to sole y = 0.00 and forward to toe z = +0.185!
  // We deform the same 14-vertex loop cleanly through ankle collar -> heel/instep -> forefoot -> rounded toe box.
  const shoeSurf: SurfaceProps = bareSkinFeet
    ? SKIN_SURF
    : { roughness: 0.56, metalness: 0, zone: SURFACE_ZONE.leather, detail: 0.35 }
  const soleSurf: SurfaceProps = bareSkinFeet
    ? SKIN_SURF
    : { roughness: 0.82, metalness: 0, zone: SURFACE_ZONE.leather, detail: 0.5 }
  const footW: SkinEntry[] = [[side > 0 ? B.leftFoot : B.rightFoot, 1]]
  const ankleW: SkinEntry[] = [
    [side > 0 ? B.leftLowerLeg : B.rightLowerLeg, 0.45],
    [side > 0 ? B.leftFoot : B.rightFoot, 0.55]
  ]

  // Ring at ankle joint y = 0.088 (shoe collar transition).
  const collarRing: number[] = []
  for (let k = 0; k < SEG; k++) {
    const phi = angles[k]
    const sp = Math.sin(phi)
    const cp = Math.cos(phi)
    const zPos = cp >= 0 ? 0.058 * cp : 0.056 * cp
    collarRing.push(
      b.addVertex(
        hipX + 0.044 * sp,
        0.086 + (cp > 0 ? 0.008 * cp : 0),
        zPos,
        k / SEG,
        0.1,
        b.colorFor(shoeSurf.zone, 0.96),
        ankleW,
        shoeSurf
      )
    )
  }
  b.stitchRings(prev, collarRing, true)

  // Mid-foot / heel-to-instep contour ring: back drops straight to heel (z = -0.072), front pushes forward over instep (+0.115).
  const midFootRing: number[] = []
  for (let k = 0; k < SEG; k++) {
    const phi = angles[k]
    const sp = Math.sin(phi)
    const cp = Math.cos(phi)
    const zPos = cp >= 0 ? 0.02 + 0.115 * Math.pow(cp, 0.72) : -0.072 * Math.pow(-cp, 0.8)
    const yPos = cp >= 0 ? 0.048 + 0.018 * (1 - cp) : 0.042
    midFootRing.push(
      b.addVertex(hipX + 0.048 * sp, yPos, zPos, k / SEG, 0.5, b.colorFor(shoeSurf.zone, 0.92), footW, shoeSurf)
    )
  }
  b.stitchRings(collarRing, midFootRing, true)

  // Sole perimeter ring sitting flat at y = 0.002 (from heel z = -0.075 to toe z = +0.184, anatomical width 0.050).
  const soleRing: number[] = []
  for (let k = 0; k < SEG; k++) {
    const phi = angles[k]
    const sp = Math.sin(phi)
    const cp = Math.cos(phi)
    const zPos = cp >= 0 ? 0.025 + 0.16 * Math.pow(cp, 0.65) : -0.074 * Math.pow(-cp, 0.75)
    // Slight anatomical toe taper at front, snugger at heel.
    const width = cp >= 0 ? 0.05 - 0.012 * cp * cp : 0.042
    soleRing.push(
      b.addVertex(hipX + width * sp, 0.003, zPos, k / SEG, 0.95, b.colorFor(soleSurf.zone, 0.55), footW, soleSurf)
    )
  }
  b.stitchRings(midFootRing, soleRing, true)

  // Flat sole centre at y = 0.000 closing the bottom watertightly.
  const soleCenter = b.addVertex(hipX, 0.0, 0.045, 0.5, 1, b.colorFor(soleSurf.zone, 0.45), footW, soleSurf)
  b.capRing(soleRing, soleCenter, true)
}
