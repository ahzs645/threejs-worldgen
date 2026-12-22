import {
  AdditiveBlending,
  DoubleSide,
  MeshBasicNodeMaterial,
  MeshPhysicalNodeMaterial,
  Vector4,
  type Node,
  type NodeMaterial
} from 'three/webgpu'
import {
  Fn,
  If,
  Loop,
  abs,
  attribute,
  clamp,
  cos,
  dFdx,
  dFdy,
  dot,
  float,
  int,
  length,
  max,
  mix,
  mx_noise_float,
  normalGeometry,
  normalView,
  normalWorld,
  normalize,
  positionGeometry,
  positionLocal,
  positionView,
  positionWorld,
  pow,
  select,
  sin,
  smoothstep,
  time,
  uniform,
  uniformArray,
  uv,
  vec2,
  vec3
} from 'three/tsl'
import { applyContactAO, glassFresnelColorNode, specularAARoughnessNode, worldMicroReliefNode } from 'threejs-sky'
import { applyMaterialStatesTo, type StateLook } from 'threejs-weathering'

/** Creates the live uniforms shared by a fleet's vehicle material (exported so the type is documented). */
export function createVehicleUniforms() {
  return {
    /** Headlights and lit windows, 0…1. */
    lights: uniform(0),
    /** Dent depth at full damage, metres. */
    crumple: uniform(0.12)
  }
}

/** Uniforms of a vehicle material. */
export type VehicleUniforms = ReturnType<typeof createVehicleUniforms>

/**
 * Deforms vertices in the mesh's own space, before instancing (a material's `positionNode` runs after
 * the instance transform and would replace it, so instanced meshes deform here instead).
 */
export function deformBeforeInstancing<M extends NodeMaterial>(material: M, deformed: Node): M {
  const setup = material.setupPosition.bind(material)
  material.setupPosition = (builder) => {
    positionLocal.assign(deformed)
    return setup(builder)
  }
  return material
}

/** Screen-space derivative bump mapping (Mikkelsen 2010), guarded against degenerate triangles. */
function perturbNormal(height: Node<'float'>, strength: number | Node<'float'>): Node<'vec3'> {
  const sx = dFdx(positionView)
  const sy = dFdy(positionView)
  const n = normalView
  const r1 = sy.cross(n)
  const r2 = n.cross(sx)
  const det = sx.dot(r1)
  const dh = vec2(dFdx(height), dFdy(height)).mul(strength)
  const grad = det.sign().mul(dh.x.mul(r1).add(dh.y.mul(r2)))
  const bumped = det.abs().mul(n).sub(grad)
  const len = length(bumped)
  return select(len.greaterThan(1e-5), bumped.div(len), n)
}

/**
 * The one material every vehicle part shares. Per vertex: `color` (own colour) and `vstyle` (paint,
 * glow, finish). Per instance: `vehicleLook` (tint rgb, heat) and `vehicleStates` (wetness, snow, burn,
 * damage, from threejs-weathering's `InstanceStates`). The tint goes in through `colorNode`, before the
 * weathering states, so snow stays white and ash stays grey on any paint. Painted surfaces are metallic
 * paint under a clear coat (lost under snow, ash and heavy damage); finishes give glass, chrome, brushed
 * stainless steel (anisotropic, brushed along the vehicle) and rubber. Damage also dents the body.
 */
export function createVehicleMaterial(u: VehicleUniforms, look?: StateLook): MeshPhysicalNodeMaterial {
  const m = new MeshPhysicalNodeMaterial()
  const color = attribute('color', 'vec3') as any
  const style = attribute('vstyle', 'vec3') as any
  const tint = attribute('vehicleLook', 'vec4') as any
  const st = attribute('vehicleStates', 'vec4') as any
  const finish = (k: number): any => smoothstep(0.5, 0, abs(style.z.sub(k)))
  const plainFinish = finish(0),
    glass = finish(1),
    chrome = finish(2),
    brushed = finish(3),
    rubber = finish(4)
  const painted = style.x

  // Exclude bright/warm lamp lenses (HEAD, HEAD_LENS, TAIL, TAIL_LENS, AMBER_LENS) from dark glazing Fresnel.
  const windowGlass = glass.mul(smoothstep(0.18, 0.06, color.r))
  // Fighter-jet cockpit canopy uses plain finish with subtle glow = 0.05 (beacons have glow >= 0.9).
  const canopyGlass = plainFinish.mul(smoothstep(0.01, 0.03, style.y)).mul(smoothstep(0.15, 0.08, style.y))
  const glazing = max(windowGlass, canopyGlass)
  const anyGlass = max(glass, canopyGlass)

  // Procedural non-skid flight deck and naval steel hull weathering micro-relief (visible up to 360 m).
  const relief = worldMicroReliefNode({
    macroScale: 0.14,
    grainScale: 3.8,
    albedoContrast: 0.13,
    roughnessContrast: 0.11,
    fadeStart: 36,
    fadeEnd: 360
  })
  const plateNoise = mx_noise_float(positionGeometry.mul(0.28)).mul(0.05)
  const upFace = smoothstep(0.65, 0.92, normalWorld.y)
  const plainDeck = plainFinish.mul(painted.oneMinus()).mul(canopyGlass.oneMinus())
  const deckMask = plainDeck.mul(upFace)

  // Large naval/ship-scale low-saturation painted steel (carrier hull & island) without dulling cars.
  const maxCh = max(tint.x, max(tint.y, tint.z))
  const minCh = tint.x.min(tint.y.min(tint.z))
  const shipScale = smoothstep(
    7,
    16,
    max(abs(positionGeometry.x).mul(2), max(positionGeometry.y, abs(positionGeometry.z).mul(0.5)))
  )
  const steelPainted = painted.mul(shipScale).mul(smoothstep(0.24, 0.08, maxCh.sub(minCh)))
  const reliefAlbedoWeight = clamp(
    plainDeck.mul(mix(float(0.65), float(1.0), upFace)).add(steelPainted.mul(0.55)),
    0,
    1
  )
  const reliefAlbedo = mix(float(1), relief.albedoMod.add(plateNoise), reliefAlbedoWeight)

  const glazingColor = glassFresnelColorNode({
    interiorColor: '#0a1420',
    skyReflectColor: '#8eb4d8',
    f0: 0.06,
    reflectStrength: 1.2
  })
  const baseColor = mix(color, tint.xyz, painted).mul(reliefAlbedo)
  m.colorNode = mix(baseColor, glazingColor, glazing)

  let rough: any = mix(float(0.72), float(0.42), painted)
  rough = rough.add(deckMask.mul(0.14)).add(steelPainted.mul(0.16))
  rough = rough.add(relief.roughnessMod.mul(clamp(plainDeck.add(steelPainted.mul(0.7)).add(rubber.mul(0.4)), 0, 1)))
  rough = mix(rough, float(0.045), anyGlass)
  rough = mix(rough, float(0.12), chrome)
  rough = mix(rough, float(0.3), brushed)
  rough = mix(rough, float(0.92), rubber)
  m.roughnessNode = specularAARoughnessNode(rough, 0.38)
  m.metalnessNode = painted.mul(0.45).add(chrome).add(brushed).add(glazing.mul(0.08)).clamp(0, 1)

  const bumpWeight = plainDeck.mul(mix(float(0.008), float(0.018), upFace)).add(steelPainted.mul(0.005))
  m.normalNode = perturbNormal(relief.bumpHeight, bumpWeight)

  // Clear coat and brushing go under snow (on up-facing surfaces), ash and heavy damage.
  const covered = smoothstep(0.1, 0.6, normalGeometry.y)
    .mul(st.y)
    .oneMinus()
    .mul(st.z.oneMinus())
    .mul(st.w.mul(0.6).oneMinus())
  const paintCoat = painted.mul(float(1).sub(steelPainted.mul(0.7)))
  m.clearcoatNode = max(paintCoat, glazing.mul(0.92)).mul(covered)
  m.clearcoatRoughnessNode = float(0.035).add(st.w.mul(0.3))
  m.anisotropyNode = vec2(brushed.mul(0.8).mul(covered), 0)
  m.emissiveNode = color.mul(style.y).mul(u.lights).mul(4)
  const dent = mx_noise_float(positionGeometry.mul(1.3)).mul(0.5).add(0.5).mul(st.w).mul(u.crumple)
  deformBeforeInstancing(m, positionGeometry.sub(normalGeometry.mul(dent)))
  applyMaterialStatesTo(
    m,
    { wetness: st.x, snow: st.y, burn: st.z, damage: st.w, heat: tint.w.mul(0.35) },
    { look, position: positionGeometry, puddles: false }
  )
  applyContactAO(m, {
    height: 0.62,
    strength: 0.46,
    creviceStrength: 0.3,
    baseY: 0.02,
    space: 'local',
    floor: 0.34
  })
  return m
}

/**
 * Flames, rocket plumes and afterburners: additive cones (`fxLook` per instance = colour × intensity,
 * seed) flickering with noise, bright at the nozzle and fading to the tip.
 */
export function createFxMaterial(): MeshBasicNodeMaterial {
  const m = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide
  })
  const fx = attribute('fxLook', 'vec4') as any
  const v = uv().y // 0 at the nozzle, 1 at the tip
  const edge = abs(dot(normalize(normalView), normalize(positionView.negate())))
  const n1 = mx_noise_float(vec3(uv().x.mul(7), v.mul(6).sub(time.mul(11)), fx.w.mul(17)))
    .mul(0.5)
    .add(0.5)
  const n2 = mx_noise_float(vec3(uv().x.mul(16), v.mul(14).sub(time.mul(19)), fx.w.mul(31).add(4.2)))
    .mul(0.5)
    .add(0.5)
  const turb = n1.mul(0.65).add(n2.mul(0.35))
  const core = smoothstep(0.52, 0, v).mul(pow(edge, 1.1))
  m.colorNode = mix(fx.xyz, vec3(1, 0.96, 0.84), core.mul(0.9))
    .mul(turb.mul(0.9).add(0.8))
    .mul(pow(edge, 0.5))
  m.opacityNode = smoothstep(0, 0.18, v)
    .mul(smoothstep(1, 0.22, v))
    .mul(pow(edge, 2.35))
    .mul(turb.mul(0.55).add(0.45))
    .clamp(0, 1)
  return m
}

const WAKE_MAX_WAVES = 16

/** Live wave uniforms used by wakes to ride ocean Gerstner swells accurately. */
export function createWakeWaveUniforms() {
  return {
    /** Active Gerstner wave count. */
    waveCount: uniform(0, 'int'),
    /** Per wave: dirX, dirZ, k, amplitude. */
    waveA: uniformArray(
      Array.from({ length: WAKE_MAX_WAVES }, () => new Vector4()),
      'vec4'
    ),
    /** Per wave: chop, phase, omega, 0. */
    waveB: uniformArray(
      Array.from({ length: WAKE_MAX_WAVES }, () => new Vector4()),
      'vec4'
    )
  }
}

/** Wave uniform bundle accepted by {@link createWakeMaterial}. */
export type WakeWaveUniforms = ReturnType<typeof createWakeWaveUniforms>

/**
 * Foam wakes behind boats: Gerstner wave-conforming geometry + world-space multi-octave Kelvin
 * crest froth with divergent V-arms and turbulent prop-wash (`wakeLook` = strength, seed, seaBase, hasWaves).
 */
export function createWakeMaterial(waves?: WakeWaveUniforms): MeshBasicNodeMaterial {
  const m = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4
  })
  const w = attribute('wakeLook', 'vec4') as any
  if (waves) {
    m.positionNode = Fn(() => {
      const outPos = positionLocal.toVar()
      If(w.w.greaterThan(0.5).and(waves.waveCount.greaterThan(0)), () => {
        const dx = float(0).toVar(),
          dy = float(0).toVar(),
          dz = float(0).toVar()
        Loop({ start: int(0), end: waves.waveCount, type: 'int', condition: '<' }, ({ i }: any) => {
          const a = waves.waveA.element(i) as any
          const b = waves.waveB.element(i) as any
          const ph = dot(a.xy, positionLocal.xz).mul(a.z).add(b.y)
          const c = cos(ph).mul(b.x)
          dx.addAssign(a.x.mul(c))
          dz.addAssign(a.y.mul(c))
          dy.addAssign(a.w.mul(sin(ph)))
        })
        outPos.assign(vec3(positionLocal.x.add(dx), w.z.add(dy).add(0.14), positionLocal.z.add(dz)))
      })
      return outPos
    })()
  }
  const p = uv()
  const x = abs(p.x.sub(0.5).mul(2))
  const wp = positionWorld.xz

  // World-space multi-octave froth (metres scale, independent of vessel/wake length).
  const n1 = mx_noise_float(vec3(wp.div(14.0), time.mul(0.28).add(w.y)))
    .mul(0.5)
    .add(0.5)
  const n2 = mx_noise_float(vec3(wp.div(4.8), time.mul(0.55).add(w.y.add(7.1))))
    .mul(0.5)
    .add(0.5)
  const n3 = mx_noise_float(vec3(wp.div(1.7), time.mul(0.95).add(w.y.add(17.3))))
    .mul(0.5)
    .add(0.5)
  // Kelvin outer V-arms (~19.5 deg wedge) + inner cusp arm + churned prop-wash centre with dark water gaps.
  const outerTrack = p.y.mul(0.74).add(0.08).add(n1.sub(0.5).mul(0.07)).add(n2.sub(0.5).mul(0.035))
  const armOuter = smoothstep(0.085, 0, abs(x.sub(outerTrack)))
  const armInner = smoothstep(0.07, 0, abs(x.sub(p.y.mul(0.42).add(0.05)).sub(n2.sub(0.5).mul(0.035)))).mul(0.58)
  const centre = smoothstep(0.3, 0, x).mul(smoothstep(0.78, 0, p.y))
  const boil = smoothstep(0.16, 0, x).mul(smoothstep(0.42, 0, p.y))

  const froth = n1.mul(0.36).add(n2.mul(0.38)).add(n3.mul(0.26))
  const foamBreakup = smoothstep(0.26, 0.82, froth)
  const crestPeaks = smoothstep(0.46, 0.84, n2.mul(0.45).add(n3.mul(0.55)))

  const baseShape = armOuter.mul(0.95).add(armInner).add(centre.mul(0.85))
  const rawFoam = baseShape.mul(foamBreakup).add(armOuter.mul(crestPeaks).mul(0.8)).add(boil.mul(crestPeaks).mul(0.75))
  const foam = smoothstep(0.14, 0.82, rawFoam)
  const edgeFade = smoothstep(1.0, 0.78, x)
    .mul(smoothstep(0, 0.06, p.y))
    .mul(p.y.oneMinus().pow(1.3))

  m.colorNode = mix(vec3(0.88, 0.95, 1.0), vec3(1.15, 1.18, 1.22), foam)
  m.opacityNode = foam.mul(edgeFade).mul(w.x).clamp(0, 1)
  return m
}

/**
 * Road-projected night headlight beams & taillight bounce pools (`beamLook` = rgb tint, mode:
 * >0.5 twin car/truck headlights, 0.15..0.5 single bicycle beam, <0.15 twin rear taillight bounce),
 * scaled smoothly by `u.lights`.
 */
export function createLightPoolMaterial(u: VehicleUniforms): MeshBasicNodeMaterial {
  const m = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2
  })
  const beam = attribute('beamLook', 'vec4') as any
  const p = uv()
  const sx = p.x.sub(0.5).mul(2)
  const ax = abs(sx)
  const d = p.y // 0 at bumper, 1 at far reach

  // Twin forward headlight beams + warm foreground pool.
  const cx = mix(float(0.28), float(0.2), d)
  const hw = mix(float(0.12), float(0.48), d)
  const left = smoothstep(1.0, 0.08, abs(sx.add(cx)).div(hw))
  const right = smoothstep(1.0, 0.08, abs(sx.sub(cx)).div(hw))
  const fore = smoothstep(0.32, 0, d)
    .mul(smoothstep(0.82, 0.1, ax))
    .mul(0.45)
  const twinBeam = left
    .add(right)
    .add(fore)
    .clamp(0, 1.15)
    .mul(smoothstep(0, 0.04, d))
    .mul(d.oneMinus().pow(1.65))

  // Single bicycle beam.
  const singleHw = mix(float(0.16), float(0.55), d)
  const singleBeam = smoothstep(1.0, 0.08, ax.div(singleHw))
    .mul(smoothstep(0, 0.04, d))
    .mul(d.oneMinus().pow(1.75))
    .mul(0.85)

  // Rear taillight bounce pools.
  const tailHw = mix(float(0.16), float(0.46), d)
  const tailL = smoothstep(1.0, 0.1, abs(sx.add(0.32)).div(tailHw))
  const tailR = smoothstep(1.0, 0.1, abs(sx.sub(0.32)).div(tailHw))
  const tailPool = tailL
    .add(tailR)
    .clamp(0, 1)
    .mul(smoothstep(0, 0.05, d))
    .mul(d.oneMinus().pow(1.65))
    .mul(0.95)

  const isTwin = smoothstep(0.5, 0.8, beam.w)
  const isSingle = smoothstep(0.15, 0.25, beam.w).mul(smoothstep(0.8, 0.5, beam.w))
  const isTail = smoothstep(0.15, 0.02, beam.w)
  const edge = smoothstep(1.0, 0.85, ax)
  const intensity = twinBeam
    .mul(isTwin)
    .add(singleBeam.mul(isSingle))
    .add(tailPool.mul(isTail))
    .mul(edge)
    .mul(u.lights)
    .clamp(0, 1)

  m.colorNode = beam.xyz
  m.opacityNode = intensity
  return m
}
