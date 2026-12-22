import {
  Color,
  MeshSSSNodeMaterial,
  type MeshStandardNodeMaterial,
  type Node,
  Vector2,
  Vector4,
  type BufferGeometry,
  type Material
} from 'three/webgpu'
import {
  abs,
  attribute,
  cos,
  cross,
  dFdx,
  dFdy,
  dot,
  float,
  floor,
  fract,
  fwidth,
  hue,
  luminance,
  mix,
  mx_noise_float,
  normalGeometry,
  normalLocal,
  normalViewGeometry,
  normalize,
  positionGeometry,
  positionView,
  sign,
  sin,
  smoothstep,
  step,
  uniform,
  vec3,
  vec4
} from 'three/tsl'
import { DEFAULT_BOIDS, type BoidParams } from './boids.ts'
import { applyStates } from './fish-material.ts'
import { deformBeforeInstancing, prepareRenderer, toGeometry, type DeepPartial, type Predator } from './common.ts'
import { BIRD_SPECIES, birdHabitat, buildBirdMesh, type BirdSpecies } from './bird-species.ts'
import { DEFAULT_LAYER, FaunaLayer, type FaunaGroup, type FaunaLayerOptions, type FaunaLayerSettings } from './layer.ts'
import type { Habitat } from './placement.ts'

/** Creates the uniforms of one bird species' material. Exported so {@link BirdUniforms} is documented. */
export function createBirdUniforms() {
  return {
    /** Back and upper-wing colour. */
    back: uniform(new Color()),
    /** Belly and under-wing colour. */
    belly: uniform(new Color()),
    /** Wing-tip colour. */
    tip: uniform(new Color()),
    /** x = tip length (share of the span), y = flap amplitude, radians. */
    wing: uniform(new Vector2()),
    /** x = wetness, y = snow, z = burn, w = damage. */
    states: uniform(new Vector4())
  }
}

/** Uniforms of a bird material (one per species). */
export type BirdUniforms = ReturnType<typeof createBirdUniforms>

/** Screen-space procedural bump normal around `normalViewGeometry` (guarded against zero-determinant grazing triangles). */
function bumpedNormal(height: Node<'float'>, strength: Node<'float'>): Node<'vec3'> {
  const dpdx = dFdx(positionView)
  const dpdy = dFdy(positionView)
  const n = normalViewGeometry
  const r1 = cross(dpdy, n)
  const r2 = cross(n, dpdx)
  const det = dot(dpdx, r1)
  const grad = sign(det).mul(r1.mul(dFdx(height)).add(r2.mul(dFdy(height))))
  return normalize(abs(det).max(1e-6).mul(n).sub(grad.mul(strength)))
}

/**
 * The bird material. Wings flap in the vertex shader with outer-primary phase lag and aeroelastic
 * chord twist while rotating `normalLocal` consistently via the exact spanwise deformation Jacobian
 * before instancing. Fragment shading paints slotted primary feather alpha cutouts, covert/remige
 * shafts and herringbone feather barbs (albedo + micro-normal bump), keratin beaks, and warm backlit
 * feather-edge translucency (`MeshSSSNodeMaterial`).
 */
export function createBirdMaterial(u: BirdUniforms): MeshStandardNodeMaterial {
  const m = new MeshSSSNodeMaterial({ roughness: 0.78, metalness: 0 })
  m.alphaTest = 0.5
  m.specularIntensity = 0.32

  const f = attribute('fauna', 'vec4')
  const motion = attribute('faunaMotion', 'vec4')
  const look = attribute('faunaLook', 'vec4')
  const s = f.x,
    h = f.y,
    part = f.z,
    w = f.w
  const p = positionGeometry
  const n0 = normalGeometry
  const isWing = step(4.5, part).mul(step(part, 5.5))
  const isTail = step(5.5, part)
  const isBody = float(1).sub(step(4.5, part))

  // --- Flapping kinematics with outer-primary phase lag & aeroelastic twist ---
  const amp = motion.y.mul(u.wing.y)
  const glideScale = float(1).sub(motion.y).clamp(0, 1)
  const glideDihedral = glideScale.mul(u.wing.y).mul(0.14).mul(w)
  const env = w.mul(float(1.35).sub(w.mul(0.35)))
  const dEnv = float(1.35).sub(w.mul(0.7))
  const lag = w.mul(w).mul(1.15)
  const flapPhase = motion.x.sub(lag)
  const theta = amp.mul(env).mul(sin(flapPhase)).add(glideDihedral).mul(isWing)
  const dThetaDw = amp
    .mul(dEnv.mul(sin(flapPhase)).sub(env.mul(cos(flapPhase)).mul(w.mul(2.3))))
    .add(glideScale.mul(u.wing.y).mul(0.14))
  const k = w.add(0.04).mul(dThetaDw).mul(isWing)

  const twistAngle = cos(flapPhase).mul(amp).mul(w).mul(0.18).mul(isWing)
  const twistY = twistAngle.negate().mul(s.sub(0.25)).mul(0.25)
  const twistNorm = twistAngle.mul(0.65)
  const tailBob = isTail.mul(sin(motion.x.sub(0.6)).mul(amp).mul(w).mul(0.06))
  const tailPitch = isTail.mul(sin(motion.x.sub(0.6)).mul(amp).mul(0.08))

  const sx = step(0, p.x).mul(2).sub(1)
  const phi = sx.mul(theta)
  const cPhi = cos(phi),
    sPhi = sin(phi)

  const yTwisted = p.y.add(twistY)
  const deformedPos = vec3(
    p.x.mul(cPhi).sub(yTwisted.mul(sPhi)),
    p.x.mul(sPhi).add(yTwisted.mul(cPhi)).add(tailBob),
    p.z
  )

  const cTw = cos(twistNorm),
    sTw = sin(twistNorm)
  const nTwY = n0.y.mul(cTw).add(n0.z.mul(sTw))
  const nTwZ = n0.z.mul(cTw).sub(n0.y.mul(sTw))
  const nTailY = nTwY.sub(nTwZ.mul(tailPitch))
  const nTailZ = nTwZ.add(nTwY.mul(tailPitch))

  // Exact cofactor transform (J^-T * n) for x' = x*cos(phi) - y*sin(phi), y' = x*sin(phi) + y*cos(phi).
  const tx = cPhi.sub(sx.mul(k).mul(sPhi))
  const ty = sPhi.add(sx.mul(k).mul(cPhi))
  const deformedNormal = normalize(vec3(n0.x.mul(cPhi).sub(nTailY.mul(ty)), n0.x.mul(sPhi).add(nTailY.mul(tx)), nTailZ))

  deformBeforeInstancing(m, deformedPos)
  const setupPos = m.setupPosition.bind(m)
  m.setupPosition = (builder) => {
    normalLocal.assign(deformedNormal)
    return setupPos(builder)
  }

  // --- Slotted primary feather cutouts & tail feather notches ---
  const fCoord = s.mul(0.92).add(float(1).sub(w).mul(0.35)).mul(5.5)
  const fid = floor(fCoord)
  const lane = abs(fract(fCoord).sub(0.5)).mul(2)
  const reach = float(0.99)
    .sub(abs(fid.sub(1.4)).mul(0.042))
    .clamp(0.8, 0.995)
  const slotT = w.sub(0.72).div(reach.sub(0.72).max(0.05)).clamp(0, 1.5)
  const halfW = float(1.18).sub(smoothstep(0, 0.98, slotT).mul(0.92))
  const dLat = halfW.sub(lane)
  const tipCut = float(1).sub(slotT.add(lane.mul(lane).mul(0.18)))
  const trailScallop = float(1.035)
    .sub(s)
    .sub(
      cos(fCoord.mul(Math.PI * 2))
        .mul(0.025)
        .add(0.025)
    )
  const wingAlpha = smoothstep(-0.06, 0.06, dLat.min(tipCut).min(trailScallop))

  const tCoord = s.mul(7)
  const tLane = abs(fract(tCoord).sub(0.5)).mul(2)
  const tailScallop = float(1.02)
    .sub(w)
    .sub(
      cos(tCoord.mul(Math.PI * 2))
        .mul(0.025)
        .add(0.025)
    )
  const tailAlpha = smoothstep(-0.05, 0.05, tailScallop)
  const sheet = step(4.5, part)
  const alpha = mix(float(1), mix(wingAlpha, tailAlpha, isTail), sheet)

  // --- Plumage colour, covert shingling, rachis shafts & herringbone feather barbs ---
  const up = mix(h, mix(normalGeometry.y, h, 0.35), sheet)
  const baseCol = mix(u.belly, u.back, smoothstep(-0.2, 0.2, up))
  const tipBlend = smoothstep(float(1).sub(u.wing.x).sub(0.05), float(1).sub(u.wing.x).add(0.02), w.add(s.mul(0.12)))
  const wingTipCol = mix(baseCol, u.tip, isWing.mul(tipBlend))

  const beakMask = isBody.mul(float(1).sub(smoothstep(0.045, 0.075, s)))
  const beakCol = mix(u.tip, u.belly.mul(0.55).add(vec3(0.28, 0.22, 0.1)), 0.35)
  const bodyWingCol = mix(wingTipCol, beakCol, beakMask)

  const remigeZone = smoothstep(0.32, 0.52, s).max(smoothstep(0.55, 0.72, w))
  const activeCoord = mix(fCoord, tCoord, isTail)
  const activeLane = mix(lane, tLane, isTail)
  const featherZone = mix(remigeZone, float(1), isTail)

  const shaft = float(1)
    .sub(smoothstep(0, 0.11, activeLane))
    .mul(featherZone)
    .mul(sheet)
  const overlap = smoothstep(0.68, 1, activeLane).mul(featherZone).mul(sheet)
  const covertEdge = smoothstep(0.6, 1, fract(s.mul(9).add(cos(w.mul(14).mul(Math.PI)).mul(0.15))))
    .mul(float(1).sub(remigeZone))
    .mul(isWing)

  const barbAA = float(1).sub(smoothstep(0.8, 2.5, fwidth(w.mul(48))))
  const barbWave = sin(
    w
      .mul(48)
      .sub(activeLane.mul(9))
      .mul(Math.PI * 2)
  )
    .mul(0.5)
    .add(0.5)
    .mul(barbAA)
    .mul(sheet)
  const bodyNoise = mx_noise_float(positionGeometry.mul(26).add(look.z.mul(13)))
    .mul(0.5)
    .add(0.5)
  const bodyPlumage = bodyNoise.mul(isBody).mul(float(1).sub(beakMask))

  const shadedCol = bodyWingCol
    .mul(float(1).sub(overlap.mul(0.14)).sub(covertEdge.mul(0.1)))
    .mul(float(0.94).add(barbWave.mul(0.1)).add(bodyPlumage.mul(0.08)))
  const shaftCol = mix(shadedCol, shadedCol.mul(1.14).add(vec3(0.04)), shaft.mul(0.45).mul(smoothstep(-0.1, 0.4, up)))

  const variedCol = hue(shaftCol, look.x).mul(look.y)
  const st = u.states
  const wetCol = variedCol.mul(float(1).sub(st.x.mul(0.25)))
  const snowCol = mix(wetCol, vec3(0.95, 0.96, 1), st.y.mul(smoothstep(0, 0.5, up)).mul(0.8))
  const burnCol = mix(snowCol, vec3(0.03, 0.025, 0.02), st.z.mul(0.9))
  const col = mix(burnCol, vec3(luminance(burnCol)), st.w.mul(0.6))

  // --- Micro-normal bump from continuous feather vanes, coverts & herringbone barbs ---
  const vaneHeight = cos(activeCoord.mul(Math.PI * 2))
    .mul(0.5)
    .mul(featherZone)
  const covertHeight = sin(s.mul(22).mul(Math.PI))
    .mul(cos(w.mul(16).mul(Math.PI)))
    .mul(0.35)
    .mul(float(1).sub(remigeZone))
    .mul(isWing)
  const barbBump = sin(
    w
      .mul(44)
      .sub(abs(sin(activeCoord.mul(Math.PI))).mul(6.5))
      .mul(Math.PI * 2)
  )
    .mul(0.26)
    .mul(barbAA)
  const microHeight = vaneHeight
    .add(covertHeight)
    .add(barbBump)
    .mul(sheet)
    .add(bodyNoise.mul(0.25).mul(isBody).mul(float(1).sub(beakMask)))
  const bumpFade = float(1).sub(smoothstep(0.6, 2.2, fwidth(w.mul(36))))
  m.normalNode = bumpedNormal(microHeight, bumpFade.mul(0.045).add(0.01))

  // --- Warm backlit feather-edge translucency ---
  const thinWing = isWing
    .mul(
      smoothstep(0.18, 0.85, s)
        .mul(0.65)
        .add(smoothstep(0.42, 0.92, w).mul(0.55))
    )
    .clamp(0, 1)
    .mul(float(1).sub(shaft.mul(0.65)))
  const thinTail = isTail.mul(smoothstep(0.2, 0.9, w)).mul(0.85)
  const thinEdge = thinWing
    .max(thinTail)
    .mul(float(1).sub(st.z.mul(0.9)))
    .clamp(0, 1)

  m.thicknessColorNode = mix(col, vec3(1, 0.72, 0.34), 0.68)
  m.thicknessAttenuationNode = thinEdge.mul(0.75)
  m.thicknessDistortionNode = float(0.28)
  m.thicknessAmbientNode = float(0.08)
  m.thicknessPowerNode = float(2.8)
  m.thicknessScaleNode = float(2.4)

  m.colorNode = vec4(col, alpha)
  m.roughnessNode = mix(float(0.78), float(0.42), beakMask).sub(st.x.mul(0.38)).clamp(0.15, 0.95)
  m.metalnessNode = float(0)
  return m
}

/** Every setting of {@link BirdFlocks}. */
export interface BirdFlocksSettings extends FaunaLayerSettings {
  /** Species that can spawn, by id (defaults to {@link BIRD_SPECIES}). */
  species: Record<string, BirdSpecies>
}

/** Partial settings for {@link BirdFlocks.create}, `set()` and `<BirdFlocks>`. */
export type BirdFlocksInput = DeepPartial<Omit<BirdFlocksSettings, 'predators' | 'origin'>> & {
  /** Objects birds flee from. */
  predators?: Predator[]
  /** World position that is (0, 0, 0) in render space. */
  origin?: [number, number, number]
}

/** Options for {@link BirdFlocks.create}. */
export interface BirdFlocksOptions extends BirdFlocksInput, FaunaLayerOptions {}

/** Default {@link BirdFlocksSettings}: bigger tiles and range than fish. */
export const DEFAULT_BIRD_FLOCKS: BirdFlocksSettings = {
  ...DEFAULT_LAYER,
  tileSize: 256,
  maxDistance: 900,
  simDistance: 600,
  density: 4,
  minWavelength: 16,
  boids: { ...DEFAULT_LAYER.boids, verticalDamping: 0.8, wander: 1.5, lookAhead: 2 },
  species: structuredClone(BIRD_SPECIES) as Record<string, BirdSpecies>
}

/**
 * Bird flocks streamed around the camera over the biomes each species likes (gulls over coasts, crows
 * over forests and fields, swallows over meadows, vultures over savanna), flying in a height band above
 * the ground, with wing flapping and gliding in the vertex shader.
 */
export class BirdFlocks extends FaunaLayer<BirdSpecies, BirdFlocksSettings> {
  protected readonly salt = 0xb1d5
  private readonly uniforms = new Map<string, BirdUniforms>()

  /** Creates the flocks and spawns the nearest tiles. */
  static async create(options: BirdFlocksOptions): Promise<BirdFlocks> {
    await prepareRenderer(options.renderer, 'BirdFlocks')
    const b = new BirdFlocks(options)
    b.update(0, 50)
    return b
  }

  /** Prefer {@link BirdFlocks.create}. */
  constructor({ camera, world, scene, renderer, ...input }: BirdFlocksOptions) {
    super({ camera, world, scene, renderer })
    this.object.name = 'BirdFlocks'
    this.set(input)
  }

  /** @inheritDoc */
  override set(input: BirdFlocksInput): this {
    return super.set(input)
  }

  /** @inheritDoc */
  override reset(input: BirdFlocksInput = {}): this {
    return super.reset(input)
  }

  protected defaults(): BirdFlocksSettings {
    return DEFAULT_BIRD_FLOCKS
  }
  protected species(): Readonly<Record<string, BirdSpecies>> {
    return this.settings.species
  }
  protected habitat(): Habitat<BirdSpecies> {
    return birdHabitat(this.world.options.biomes.map((b) => b.id))
  }
  protected placementOf(sp: BirdSpecies): unknown {
    return [sp.biomes, sp.flight.altitude, sp.flight.overWater, sp.flock]
  }
  protected maxPitch(): number {
    return 0.5
  }

  protected boidParams(sp: BirdSpecies): BoidParams {
    const v = sp.flight.speed,
      spacing = sp.flock.spacing
    return {
      ...DEFAULT_BOIDS,
      separationDistance: spacing,
      neighborRadius: spacing * 5,
      minDistance: spacing * 0.4,
      minSpeed: v * 0.6,
      maxSpeed: v * 1.4,
      maxAccel: v * 0.8,
      homeRadius: sp.flock.roam,
      margin: 1
    }
  }

  protected initMember(sp: BirdSpecies, r: () => number, scale: Float32Array, look: Float32Array, i: number): void {
    const L = sp.length * (1 + (r() - 0.5) * 2 * sp.lengthVariation)
    scale.set([L, L, L], i * 3)
    look.set([(r() - 0.5) * 0.1, 1 + (r() - 0.5) * 0.2, r(), r()], i * 4)
  }

  protected animate(sp: BirdSpecies, g: FaunaGroup, i: number, dt: number, _speed: number, turnRate: number): number {
    const m = g.motion,
      fl = sp.flight
    // Glide or flap: a slow per-bird cycle (from its random) decides; climbing always flaps.
    const t = this.time * 0.25 + g.look[i * 4 + 3] * 20
    const climbing = g.flock.velocity[i * 3 + 1] > 0.5
    const flapping = climbing || 0.5 + 0.5 * Math.sin(t) + 0.15 * Math.sin(t * 2.7) > fl.glide
    const target = flapping ? 1 : 0.06
    m[i * 4 + 1] += (target - m[i * 4 + 1]) * Math.min(1, dt * 3)
    m[i * 4] += Math.PI * 2 * fl.flapRate * (0.3 + 0.7 * m[i * 4 + 1]) * dt
    return Math.max(-0.7, Math.min(0.7, -turnRate * 0.6))
  }

  protected geometryKey(sp: BirdSpecies): string {
    return JSON.stringify(sp.shape)
  }
  protected createGeometry(sp: BirdSpecies): BufferGeometry {
    return toGeometry(buildBirdMesh(sp.shape))
  }

  protected createMaterial(id: string): Material {
    const u = createBirdUniforms()
    this.uniforms.set(id, u)
    return createBirdMaterial(u)
  }

  protected applyLook(id: string, sp: BirdSpecies): void {
    const u = this.uniforms.get(id)
    if (!u) return
    u.back.value.set(sp.colors.back)
    u.belly.value.set(sp.colors.belly)
    u.tip.value.set(sp.colors.tip)
    u.wing.value.set(sp.colors.tipLength, sp.flight.flapAmplitude)
    applyStates(u, this.settings.states)
  }
}
