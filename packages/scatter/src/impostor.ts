import {
  Box3,
  Color,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  NearestFilter,
  NoBlending,
  NoColorSpace,
  type NodeMaterial,
  OrthographicCamera,
  PlaneGeometry,
  RenderTarget,
  Scene,
  Sphere,
  SRGBColorSpace,
  Vector3,
  type BufferGeometry,
  type Material,
  type Node,
  type Object3D,
  type Renderer,
  type Texture
} from 'three/webgpu'
import {
  abs,
  attribute,
  cameraPosition,
  cameraViewMatrix,
  clamp,
  cos,
  cross,
  diffuseColor,
  dot,
  float,
  floor,
  Fn,
  If,
  int,
  Loop,
  max,
  min,
  modelWorldMatrix,
  modelWorldMatrixInverse,
  normalize,
  normalWorld,
  positionGeometry,
  select,
  sin,
  step,
  texture,
  uv,
  varying,
  vec2,
  vec3,
  vec4
} from 'three/tsl'
import { frameDirection } from './octahedral.ts'
import { colourLevels, colourTexture, type ImpostorAtlas, readAtlas, surfaceTexture } from './impostor-atlas.ts'

/** How an impostor is baked and drawn. */
export interface ImpostorOptions {
  /**
   * `'octahedral'`: `frames × frames` views over the (hemi)sphere; the quad shows whichever view is closest to the
   * camera direction, so the object turns correctly as you walk around it.
   * `'billboard'`: one side view on a quad that turns around the vertical axis. Cheaper to bake, 4× less memory per
   * view, fine for symmetric objects far away.
   */
  mode: 'octahedral' | 'billboard'
  /** Views per atlas side (octahedral mode). 8 = 64 views. */
  frames: number
  /** Atlas width and height in pixels. Each view gets `size / frames` pixels. */
  size: number
  /** Only bake views from above the horizon (better resolution for things seen from the ground). */
  hemisphere: boolean
  /** Alpha below which impostor pixels are discarded. */
  alphaTest: number
  /**
   * `'none'`: the colour atlas has plain (box filtered) mipmaps, so a far view's thin parts fall under the alpha test
   * and the crown wears away. `'coverage'`: the atlas is read back after the bake and given its own mipmaps, each view
   * reduced on its own and its alpha scaled so the alpha test keeps the base level's coverage (Castaño); needs
   * `size / frames` to be a power of two (`size: 896, frames: 7`), else it falls back to `'none'`.
   */
  mipmaps: 'none' | 'coverage'
}

/** Result of {@link bakeImpostor}: an atlas plus a material and quad ready to be a `ScatterLayer.impostor`. */
export interface Impostor {
  /** Colour atlas (alpha = coverage). */
  texture: Texture
  /**
   * Surface atlas: R, G = the object-space normal octahedral-encoded, B = roughness, alpha = the bake's `mask`, used
   * to light the impostor like the mesh.
   */
  normalTexture: Texture
  /**
   * TSL nodes of the impostor's surface, for re-shading `material` (e.g. weather, the way the mesh materials apply
   * it): set `material.colorNode` / `roughnessNode` from them. The default is `colorNode = vec4(color, alpha)`.
   */
  surface: ImpostorSurface
  /** Camera-facing, lit, alpha-tested material. Reads the `scatterPosition` / `scatterParams` instance attributes. Disposing it also frees both atlases. */
  material: MeshStandardNodeMaterial
  /** A unit quad (x, y in -1..1); the material places and turns it. */
  geometry: BufferGeometry
  /** Object-space bounding sphere the views were framed on. */
  bounds: Sphere
  /** Options used for the bake. */
  options: ImpostorOptions
  /**
   * The atlases as bytes (`keepAtlas` with `mipmaps: 'coverage'`): store them and {@link impostorFromAtlas} makes
   * this impostor again without baking.
   */
  atlas?: ImpostorAtlas
  /** Frees the atlases, material and quad. */
  dispose(): void
}

/** See {@link Impostor.surface}. */
export interface ImpostorSurface {
  /** Baked base colour × the instance's brightness tint (`scatterParams.y`). */
  color: Node<'vec3'>
  /** Baked coverage (alpha-tested against `options.alphaTest`). */
  alpha: Node<'float'>
  /**
   * Normal of the surface pixel shown (the mesh's `normalWorld` at that pixel, turned by the instance's
   * `scatterParams.x` yaw), in the impostor mesh's local space: world space unless the Scatter has a `frame` (then up
   * is the frame's up). It does not change with the view, so weather driven by it (snow on upward faces) is the
   * same at every view and matches the mesh levels.
   */
  normal: Node<'vec3'>
  /** Baked roughness of that pixel (its material's `roughnessNode`, else `roughness`), so the far level keeps the PBR look. */
  roughness: Node<'float'>
  /** The bake's `mask` value at this pixel (0..1, 8 bits; 1 where no mask was given). */
  mask: Node<'float'>
}

/** Defaults of {@link ImpostorOptions}. */
export const DEFAULT_IMPOSTOR: ImpostorOptions = {
  mode: 'octahedral',
  frames: 8,
  size: 1024,
  hemisphere: true,
  alphaTest: 0.5,
  mipmaps: 'none'
}

/**
 * Renders `object` from many directions into a texture atlas and returns a material + quad that draw it as a
 * camera-facing impostor, the far level of detail of a scatter layer.
 *
 * Each view is unlit: one pass captures each material's base colour (after its alpha test), a second its surface
 * (normal, roughness, mask), so the impostor is lit live by the scene's lights and keeps the mesh's PBR response.
 * Materials keep their vertex displacement (`positionNode`), so wind is frozen at bake time; set wind to 0 while
 * baking if that matters.
 *
 * The object is baked in its own local space (its position, rotation and scale are ignored).
 *
 * @param renderer An initialised `WebGPURenderer` (`three/webgpu`).
 * @param mask Optional 0..1 float (node) per source material, baked with the normals and read back as
 *   `surface.mask`, e.g. which pixels are foliage, so a re-shaded impostor can treat them differently.
 */
export async function bakeImpostor(
  renderer: Renderer,
  object: Object3D,
  options: Partial<ImpostorOptions> & {
    /** Also read the surface atlas back and return both atlases as bytes (`Impostor.atlas`; coverage mips only). */
    keepAtlas?: boolean
  } = {},
  mask?: (source: Material) => Node<'float'> | number
): Promise<Impostor> {
  const { keepAtlas = false, ...rest } = options
  const o: ImpostorOptions = { ...DEFAULT_IMPOSTOR, ...rest }
  const billboard = o.mode === 'billboard'
  const frames = billboard ? 1 : Math.max(2, Math.round(o.frames))

  const root = object.clone()
  root.position.set(0, 0, 0)
  root.quaternion.identity()
  root.scale.set(1, 1, 1)
  root.updateMatrixWorld(true)
  const bounds = new Box3().setFromObject(root).getBoundingSphere(new Sphere())
  const R = Math.max(bounds.radius, 1e-3)

  const meshes: { mesh: Mesh; material: Material | Material[] }[] = []
  root.traverse((child) => {
    const mesh = child as Mesh
    if (mesh.isMesh) meshes.push({ mesh, material: mesh.material })
  })
  const scene = new Scene()
  scene.add(root)
  const camera = new OrthographicCamera(-R, R, R, -R, R * 0.5, R * 3.5)

  const makeTarget = (srgb: boolean, mipmaps: boolean, depth: boolean) => {
    const rt = new RenderTarget(o.size, o.size, {
      depthBuffer: depth,
      generateMipmaps: mipmaps,
      minFilter: mipmaps ? LinearMipmapLinearFilter : NearestFilter,
      magFilter: mipmaps ? LinearFilter : NearestFilter
    })
    rt.texture.colorSpace = srgb ? SRGBColorSpace : NoColorSpace
    return rt
  }
  // Bake crisp un-interpolated frames first, then dilate into the mipmapped atlases so transparent clear-colour
  // texels (0, 0, 0, 0) never bleed dark fringes at silhouette boundaries or lower mip levels.
  const rawAlbedoTarget = makeTarget(true, false, true)
  const rawNormalTarget = makeTarget(false, false, true)
  const albedoTarget = makeTarget(true, true, false)
  const normalTarget = makeTarget(false, true, false)

  const previous = {
    target: renderer.getRenderTarget(),
    autoClear: renderer.autoClear,
    clearColor: renderer.getClearColor(new Color()),
    clearAlpha: renderer.getClearAlpha()
  }
  // One bake material per source material and pass, shared by every mesh that uses it.
  const baked = new Map<string, Material>()
  const convertFor = (pass: 'albedo' | 'normal') => (m: Material) => {
    const key = `${pass}:${m.uuid}`
    let b = baked.get(key)
    if (!b) baked.set(key, (b = bakeMaterial(m, pass, mask?.(m) ?? 1)))
    return b
  }
  const passes: [RenderTarget, (m: Material) => Material][] = [
    [rawAlbedoTarget, convertFor('albedo')],
    [rawNormalTarget, convertFor('normal')]
  ]
  const dilateGeo = new PlaneGeometry(2, 2)
  const dilateCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 2)
  dilateCamera.position.set(0, 0, 1)
  dilateCamera.lookAt(0, 0, 0)
  dilateCamera.updateMatrixWorld()
  const dilatePasses: [RenderTarget, MeshBasicNodeMaterial][] = [
    [albedoTarget, createDilateMaterial(rawAlbedoTarget.texture, rawAlbedoTarget.texture, o.size, frames, false)],
    [normalTarget, createDilateMaterial(rawNormalTarget.texture, rawAlbedoTarget.texture, o.size, frames, true)]
  ]
  const dilateScene = new Scene()
  const dilateMesh = new Mesh(dilateGeo, dilatePasses[0][1])
  dilateScene.add(dilateMesh)
  // The bake can run while the page's render loop is live (lazy impostors, common 105): hand the renderer back in its
  // own state before every await, so a frame drawn meanwhile goes to the canvas and not into a bake target.
  const compileBetweenFrames = (s: Scene, c: OrthographicCamera) => {
    renderer.setRenderTarget(previous.target)
    renderer.autoClear = previous.autoClear
    renderer.setClearColor(previous.clearColor, previous.clearAlpha)
    return renderer.compileAsync(s, c)
  }
  try {
    for (const [target, convert] of passes) {
      for (const { mesh, material } of meshes) {
        mesh.material = Array.isArray(material) ? material.map(convert) : convert(material)
      }
      await compileBetweenFrames(scene, camera)
      renderer.setRenderTarget(target)
      renderer.setClearColor(0x000000, 0)
      renderer.clear()
      renderer.autoClear = false
      for (let j = 0; j < frames; j++) {
        for (let i = 0; i < frames; i++) {
          const d = billboard ? new Vector3(0, 0, 1) : new Vector3(...frameDirection(i, j, frames, o.hemisphere))
          // Shift the frustum so this view lands in atlas cell (i, j): cells never overlap, so one target,
          // one clear and the default viewport are enough (no backend-specific viewport origin to worry about).
          camera.left = -R - 2 * R * i
          camera.right = camera.left + 2 * R * frames
          camera.bottom = -R - 2 * R * j
          camera.top = camera.bottom + 2 * R * frames
          camera.updateProjectionMatrix()
          camera.up.set(0, 1, 0)
          if (Math.abs(d.y) > 0.999) camera.up.set(0, 0, -1)
          camera.position.copy(bounds.center).addScaledVector(d, 2 * R)
          camera.lookAt(bounds.center)
          camera.updateMatrixWorld()
          renderer.render(scene, camera)
        }
      }
      renderer.autoClear = previous.autoClear
    }
    for (const [target, mat] of dilatePasses) {
      dilateMesh.material = mat
      await compileBetweenFrames(dilateScene, dilateCamera)
      renderer.setRenderTarget(target)
      renderer.setClearColor(0x000000, 0)
      renderer.clear()
      renderer.render(dilateScene, dilateCamera)
    }
  } finally {
    for (const { mesh, material } of meshes) mesh.material = material
    // Free the bake's render objects (pipelines, per-object binding buffers): the renderer keeps them alive until their
    // material is disposed. They are only used by this bake and every draw has been submitted, so this is safe.
    for (const m of baked.values()) m.dispose()
    for (const [, mat] of dilatePasses) mat.dispose()
    dilateGeo.dispose()
    rawAlbedoTarget.dispose()
    rawNormalTarget.dispose()
    renderer.setRenderTarget(previous.target)
    renderer.autoClear = previous.autoClear
    renderer.setClearColor(previous.clearColor, previous.clearAlpha)
  }

  const geometry = quad()
  // The dilated colour atlas read back and given coverage-preserving mipmaps, each view cell reduced on its own (none
  // when the cells are not a power of two or the read fails: the atlas stays as baked).
  const read = o.mipmaps === 'coverage' ? await readAtlas(renderer, albedoTarget) : null
  const levels = read ? colourLevels(read, o.size, frames, o.alphaTest) : null
  const albedo = levels ? colourTexture(levels) : null
  // The read-back atlas replaces the baked one: nothing samples the render target again.
  if (albedo) albedoTarget.dispose()
  const surfaceBytes = levels && keepAtlas ? await readAtlas(renderer, normalTarget) : null
  const { material, surface } = createImpostorMaterial(
    albedo ?? albedoTarget.texture,
    normalTarget.texture,
    { ...o, frames },
    bounds
  )
  // The atlases are only reachable through shader nodes, so the material owns them: disposing it frees them too
  // (this is what `disposeLayers` relies on).
  const disposeMaterial = material.dispose.bind(material)
  material.dispose = () => {
    disposeMaterial()
    if (albedo) albedo.dispose()
    else albedoTarget.dispose()
    normalTarget.dispose()
  }
  return {
    texture: albedo ?? albedoTarget.texture,
    normalTexture: normalTarget.texture,
    surface,
    material,
    geometry,
    bounds,
    options: { ...o, frames },
    ...(levels && surfaceBytes
      ? {
          atlas: {
            size: o.size,
            albedo: levels,
            surface: surfaceBytes,
            bounds: [bounds.center.x, bounds.center.y, bounds.center.z, bounds.radius]
          }
        }
      : {}),
    dispose() {
      material.dispose()
      geometry.dispose()
    }
  }
}

/** The impostor's quad: x, y in −1…1, with explicit bounds (the material moves and scales it per instance). */
function quad(): PlaneGeometry {
  const geometry = new PlaneGeometry(2, 2)
  geometry.boundingSphere = new Sphere(new Vector3(), Math.SQRT2)
  return geometry
}

/**
 * The impostor a bake kept as bytes (`Impostor.atlas`, with the `options` it was baked with): the same atlases, quad
 * and material, without drawing anything.
 */
export function impostorFromAtlas(atlas: ImpostorAtlas, options: ImpostorOptions): Impostor {
  const albedo = colourTexture(atlas.albedo)
  const normals = surfaceTexture(atlas.surface, atlas.size)
  const [x, y, z, r] = atlas.bounds
  const bounds = new Sphere(new Vector3(x, y, z), r)
  const geometry = quad()
  const { material, surface } = createImpostorMaterial(albedo, normals, options, bounds)
  const disposeMaterial = material.dispose.bind(material)
  material.dispose = () => {
    disposeMaterial()
    albedo.dispose()
    normals.dispose()
  }
  return {
    texture: albedo,
    normalTexture: normals,
    surface,
    material,
    geometry,
    bounds,
    options: { ...options },
    atlas,
    dispose() {
      material.dispose()
      geometry.dispose()
    }
  }
}

/**
 * A copy of `source` that outputs its base colour, or its surface (`normal`, `roughness`, `mask`) unlit, keeping its
 * alpha test and displacement.
 */
function bakeMaterial(source: Material, pass: 'albedo' | 'normal', mask: Node<'float'> | number): Material {
  if (!(source as NodeMaterial).isNodeMaterial) {
    // Classic materials: approximate with a node material carrying the common colour/alpha properties.
    const s = source as any
    const m = new MeshStandardNodeMaterial()
    for (const k of ['color', 'map', 'alphaMap', 'alphaTest', 'vertexColors', 'side', 'opacity', 'roughness'])
      if (s[k] !== undefined) (m as any)[k] = s[k]
    return bakeMaterial(m, pass, mask)
  }
  const m = (source as NodeMaterial).clone()
  m.transparent = false
  m.depthWrite = true
  if (m.alphaTest <= 0 && (source as NodeMaterial).transparent) m.alphaTest = 0.5
  m.outputNode =
    pass === 'albedo'
      ? vec4(diffuseColor.rgb, 1)
      : vec4(octEncodeNode(normalize(normalWorld), false), roughnessOf(m), mask)
  return m
}

/** TSL: the roughness a material shades with: its `roughnessNode`, else its `roughness` number. */
function roughnessOf(m: NodeMaterial): any {
  const o = m as any
  return o.roughnessNode ?? float(typeof o.roughness === 'number' ? o.roughness : 1)
}

/** TSL: ±1 per component, with +1 for zero (unlike `sign`). */
const signNotZero = (v: any) => step(0, v).mul(2).sub(1)

/** TSL mirror of `octEncode`. */
function octEncodeNode(d: any, hemisphere: boolean): any {
  if (hemisphere) {
    const y = max(d.y, 0)
    const p = vec2(d.x, d.z).div(abs(d.x).add(y).add(abs(d.z)).max(1e-5))
    return vec2(p.x.add(p.y), p.x.sub(p.y)).add(1).mul(0.5)
  }
  const p = vec2(d.x, d.z).div(abs(d.x).add(abs(d.y)).add(abs(d.z)).max(1e-5))
  const folded = float(1)
    .sub(abs(vec2(p.y, p.x)))
    .mul(signNotZero(p))
  return select(d.y.lessThan(0), folded, p).add(1).mul(0.5)
}

/** TSL mirror of `octDecode`. */
function octDecodeNode(uvIn: any, hemisphere: boolean): any {
  if (hemisphere) {
    const a = uvIn.mul(2).sub(1)
    const p = vec2(a.x.add(a.y), a.x.sub(a.y)).mul(0.5)
    return normalize(vec3(p.x, float(1).sub(abs(p.x)).sub(abs(p.y)), p.y))
  }
  const p = uvIn.mul(2).sub(1)
  const y = float(1).sub(abs(p.x)).sub(abs(p.y))
  const folded = float(1)
    .sub(abs(vec2(p.y, p.x)))
    .mul(signNotZero(p))
  const q = select(y.lessThan(0), folded, p)
  return normalize(vec3(q.x, y, q.y))
}

/** Right / up axes of a camera looking along `-d` with three.js' `lookAt` convention (and the bake's up rule). */
function basisNode(d: any) {
  const up = select(abs(d.y).greaterThan(0.999), vec3(0, 0, -1), vec3(0, 1, 0))
  const right = normalize(cross(up, d))
  return { right, up: cross(d, right) }
}

/** Border dilation radius in texels inside each atlas cell before mipmap generation. */
const DILATE_RADIUS = 5

/**
 * Fullscreen post-bake dilation pass: preserves opaque texels verbatim and fills transparent background texels within
 * {@link DILATE_RADIUS} pixels from the nearest opaque texel inside the same atlas cell. Coverage comes from the
 * albedo pass so normal-atlas pixels with `mask === 0` (trunks, rocks) are still treated as solid surface.
 */
function createDilateMaterial(
  source: Texture,
  coverage: Texture,
  size: number,
  frames: number,
  isNormal: boolean
): MeshBasicNodeMaterial {
  const texel = float(1).div(size)
  const dilate = Fn(() => {
    const gridUv = uv() as any
    const cell = min(floor(gridUv.mul(frames)), vec2(frames - 1))
    const cellMin = cell.div(frames).add(texel.mul(0.5))
    const cellMax = cell.add(1).div(frames).sub(texel.mul(0.5))
    const toAtlasUv = (p: any) => vec2(p.x, float(1).sub(p.y))

    const centerUv = toAtlasUv(clamp(gridUv, cellMin, cellMax))
    const cov = texture(coverage, centerUv, 0)
    const center = isNormal ? texture(source, centerUv, 0) : cov
    const out = (isNormal ? vec4(0.5, 0.5, 0.85, 0) : vec4(0, 0, 0, 0)).toVar()

    If(cov.a.greaterThanEqual(0.5), () => {
      out.assign(center)
    }).Else(() => {
      const bestDist = float(1e6).toVar()
      Loop(
        { start: int(-DILATE_RADIUS), end: int(DILATE_RADIUS), type: 'int', condition: '<=' },
        { start: int(-DILATE_RADIUS), end: int(DILATE_RADIUS), type: 'int', condition: '<=' },
        ({ i: dy, j: dx }: any) => {
          const d2 = float(dx.mul(dx).add(dy.mul(dy)))
          If(
            d2
              .greaterThan(0)
              .and(d2.lessThanEqual(DILATE_RADIUS * DILATE_RADIUS))
              .and(d2.lessThan(bestDist)),
            () => {
              const sampleUv = toAtlasUv(clamp(gridUv.add(vec2(float(dx), float(dy)).mul(texel)), cellMin, cellMax))
              const sCov = texture(coverage, sampleUv, 0)
              If(sCov.a.greaterThanEqual(0.5), () => {
                bestDist.assign(d2)
                out.assign(isNormal ? texture(source, sampleUv, 0) : vec4(sCov.rgb, float(0)))
              })
            }
          )
        }
      )
    })
    return out
  })

  const material = new MeshBasicNodeMaterial()
  material.fragmentNode = dilate()
  material.transparent = false
  material.blending = NoBlending
  material.depthTest = false
  material.depthWrite = false
  material.fog = false
  material.toneMapped = false
  return material
}

/**
 * The impostor material. Per instance it reads `scatterPosition` (xyz = base position in the mesh's local space, w = scale) and
 * `scatterParams` (x = yaw in radians, y = brightness tint, w = width ÷ height, 1 for a uniform scale), which
 * `Scatter` fills for impostor LODs.
 */
function createImpostorMaterial(albedo: Texture, normals: Texture, o: ImpostorOptions, bounds: Sphere) {
  const billboard = o.mode === 'billboard'
  const N = o.frames
  const aPos = attribute('scatterPosition', 'vec4')
  const aPar = attribute('scatterParams', 'vec4')
  const c = cos(aPar.x)
  const s = sin(aPar.x)
  // Rotation about +Y by `yaw` (three.js convention) and its inverse.
  const rot = (v: any) => vec3(v.x.mul(c).add(v.z.mul(s)), v.y, v.z.mul(c).sub(v.x.mul(s)))
  const unrot = (v: any) => vec3(v.x.mul(c).sub(v.z.mul(s)), v.y, v.z.mul(c).add(v.x.mul(s)))

  // Across (x, z) the instance may be scaled apart from its height: `scatterParams.w` is width ÷ height (0, from
  // an older writer, counts as a uniform scale).
  const across = aPos.w.mul(select(aPar.w.greaterThan(0), aPar.w, float(1)))
  const scaled = (v: any) => vec3(v.x.mul(across), v.y.mul(aPos.w), v.z.mul(across))
  const center = aPos.xyz.add(scaled(rot(vec3(bounds.center.x, bounds.center.y, bounds.center.z))))
  // `scatterPosition` is in the mesh's local space, which a Scatter on a tangent frame or floating origin rotates and
  // moves away from world space: face the camera in that space, or the quads turn edge-on (common 132).
  const toCamRaw = modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz.sub(center)
  const toCam = billboard ? normalize(vec3(toCamRaw.x, 0, toCamRaw.z).add(vec3(0, 0, 1e-5))) : normalize(toCamRaw)
  const view = basisNode(toCam)
  const v = (node: any, name: string): any => varying(node, name)

  const material = new MeshStandardNodeMaterial({ roughness: 0.85, metalness: 0 })
  material.alphaTest = o.alphaTest
  material.positionNode = center.add(
    scaled(view.right.mul(positionGeometry.x).add(view.up.mul(positionGeometry.y)).mul(bounds.radius))
  )

  const inset = 0.5 / Math.max(1, o.size / N)
  const cellUv = clamp(uv() as any, inset, 1 - inset)
  // Both albedo and normal atlases come from `RenderTarget`s: WGSL samples top-down directly while GLSL flips Y inside
  // `TextureNode` whenever `isRenderTargetTexture` is true, so `1 - rawUv.y` stays right-side up on both backends.
  const sampleAt = (cellCoord: any) => {
    const rawUv = cellCoord.add(cellUv).div(N)
    const atlasUv = vec2(rawUv.x, float(1).sub(rawUv.y))
    return {
      color: texture(albedo, atlasUv),
      surface: texture(normals, atlasUv)
    }
  }

  let rgb: any
  let alpha: any
  let n: any
  let roughness: any
  let mask: any
  const vTint = v(aPar.y, 'vImpostorTint')

  if (billboard) {
    const single = sampleAt(vec2(0, 0))
    rgb = single.color.rgb
    alpha = single.color.a
    n = rot(octDecodeNode(single.surface.rg, false))
    roughness = single.surface.b
    mask = single.surface.a
  } else {
    // 3-frame barycentric blending across the octahedral triangle containing `unrot(toCam)` prevents orbit popping.
    const nGrid = float(N - 1)
    const grid = clamp(octEncodeNode(unrot(toCam), o.hemisphere), 0, 1).mul(nGrid)
    const base = min(floor(grid), vec2(nGrid.sub(1)))
    const f = grid.sub(base)
    const c0 = base
    const c1 = base.add(select(f.x.greaterThanEqual(f.y), vec2(1, 0), vec2(0, 1)))
    const c2 = base.add(vec2(1, 1))
    const w0 = float(1).sub(max(f.x, f.y))
    const w1 = abs(f.x.sub(f.y))
    const w2 = min(f.x, f.y)

    const vCells01 = v(vec4(c0, c1), 'vImpostorCells01')
    const vCell2 = v(c2, 'vImpostorCell2')
    const vWeights = v(vec3(w0, w1, w2), 'vImpostorWeights')

    const t0 = sampleAt(vCells01.xy)
    const t1 = sampleAt(vCells01.zw)
    const t2 = sampleAt(vCell2)
    alpha = t0.color.a.mul(vWeights.x).add(t1.color.a.mul(vWeights.y)).add(t2.color.a.mul(vWeights.z))

    // Weight colour, normal, roughness and mask by coverage * barycentric weight so empty frames do not dilute silhouettes.
    const cw0 = vWeights.x.mul(t0.color.a)
    const cw1 = vWeights.y.mul(t1.color.a)
    const cw2 = vWeights.z.mul(t2.color.a)
    const invCw = float(1).div(max(cw0.add(cw1).add(cw2), 1e-4))
    rgb = t0.color.rgb.mul(cw0).add(t1.color.rgb.mul(cw1)).add(t2.color.rgb.mul(cw2)).mul(invCw)

    const n0 = octDecodeNode(t0.surface.rg, false)
    const n1 = octDecodeNode(t1.surface.rg, false)
    const n2 = octDecodeNode(t2.surface.rg, false)
    const blendedNormal = n0.mul(cw0).add(n1.mul(cw1)).add(n2.mul(cw2))
    const safeNormal = select(dot(blendedNormal, blendedNormal).greaterThan(1e-6), blendedNormal, vec3(0, 1, 0))
    n = rot(normalize(safeNormal))
    roughness = t0.surface.b.mul(cw0).add(t1.surface.b.mul(cw1)).add(t2.surface.b.mul(cw2)).mul(invCw)
    mask = t0.surface.a.mul(cw0).add(t1.surface.a.mul(cw1)).add(t2.surface.a.mul(cw2)).mul(invCw)
  }

  // The bake stores object-space normals; yaw is the only instance rotation, so turning it by yaw gives the world
  // normal of the surface pixel the chosen view shows. It is the same normal at every view, so lighting and the
  // weather states driven by it (snow on upward faces) do not shift as the camera moves.
  const surface: ImpostorSurface = {
    color: rgb.mul(vTint),
    alpha,
    normal: n,
    roughness,
    mask
  }
  material.colorNode = vec4(surface.color, surface.alpha)
  material.normalNode = cameraViewMatrix.mul(modelWorldMatrix.mul(vec4(n, 0))).xyz.normalize()
  material.roughnessNode = surface.roughness
  return { material, surface }
}
