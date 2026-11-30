import {
  Box3,
  Color,
  LinearFilter,
  type Mesh,
  MeshStandardNodeMaterial,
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
  float,
  max,
  normalize,
  normalWorld,
  positionGeometry,
  round,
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
   * `'none'`: the colour atlas is sampled at full resolution at any distance (bright texels such as pale bark alias
   * into speckle once a view is a few pixels across). `'coverage'`: the atlas is read back after the bake and given
   * mipmaps, each view reduced on its own and its alpha scaled so the alpha test keeps the base level's coverage
   * (Castaño); needs `size / frames` to be a power of two (`size: 896, frames: 7`), else it falls back to `'none'`.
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
   * World-space normal of the surface pixel shown (the mesh's `normalWorld` at that pixel, turned by the instance's
   * `scatterParams.x` yaw). It does not change with the view, so weather driven by it (snow on upward faces) is the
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

  const makeTarget = (srgb: boolean) => {
    const rt = new RenderTarget(o.size, o.size, {
      depthBuffer: true,
      generateMipmaps: false,
      minFilter: LinearFilter,
      magFilter: LinearFilter
    })
    if (srgb) rt.texture.colorSpace = SRGBColorSpace
    return rt
  }
  const albedoTarget = makeTarget(true)
  const normalTarget = makeTarget(false)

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
    [albedoTarget, convertFor('albedo')],
    [normalTarget, convertFor('normal')]
  ]
  try {
    for (const [target, convert] of passes) {
      for (const { mesh, material } of meshes) {
        mesh.material = Array.isArray(material) ? material.map(convert) : convert(material)
      }
      await renderer.compileAsync(scene, camera)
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
  } finally {
    for (const { mesh, material } of meshes) mesh.material = material
    // Free the bake's render objects (pipelines, per-object binding buffers): the renderer keeps them alive until their
    // material is disposed. They are only used by this bake and every draw has been submitted, so this is safe.
    for (const m of baked.values()) m.dispose()
    renderer.setRenderTarget(previous.target)
    renderer.autoClear = previous.autoClear
    renderer.setClearColor(previous.clearColor, previous.clearAlpha)
  }

  const geometry = quad()
  // The colour atlas read back and given coverage-preserving mipmaps, each view cell reduced on its own (none when the
  // cells are not a power of two or the read fails: the atlas stays as baked).
  const read = o.mipmaps === 'coverage' ? await readAtlas(renderer, albedoTarget) : null
  const levels = read ? colourLevels(read, o.size, frames, o.alphaTest) : null
  const albedo = levels ? colourTexture(levels) : null
  // The read-back atlas replaces the baked one: nothing samples the render target (its colour and depth) again.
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

/**
 * The impostor material. Per instance it reads `scatterPosition` (xyz = world base position, w = scale) and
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

  // Across (x, z) the instance may be scaled apart from its height: `scatterParams.w` is width ÷ height (1, or 0
  // from an older writer, for a uniform scale).
  const across = aPos.w.mul(select(aPar.w.greaterThan(0), aPar.w, float(1)))
  const scaled = (v: any) => vec3(v.x.mul(across), v.y.mul(aPos.w), v.z.mul(across))
  const center = aPos.xyz.add(scaled(rot(vec3(bounds.center.x, bounds.center.y, bounds.center.z))))
  const toCamRaw = cameraPosition.sub(center)
  const toCam = billboard ? normalize(vec3(toCamRaw.x, 0, toCamRaw.z).add(vec3(0, 0, 1e-5))) : normalize(toCamRaw)
  const view = basisNode(toCam)

  let cell: any = vec2(0)
  if (!billboard) {
    const n = float(N - 1)
    cell = clamp(round(octEncodeNode(unrot(toCam), o.hemisphere).mul(n)), 0, n)
  }
  const v = (node: any, name: string): any => varying(node, name)
  const vCell = v(cell, 'vImpostorCell')
  const vTint = v(aPar.y, 'vImpostorTint')

  const material = new MeshStandardNodeMaterial({ roughness: 0.85, metalness: 0 })
  material.alphaTest = o.alphaTest
  material.positionNode = center.add(
    scaled(view.right.mul(positionGeometry.x).add(view.up.mul(positionGeometry.y)).mul(bounds.radius))
  )

  const inset = 0.5 / Math.max(1, o.size / N)
  // The bake stacks cells bottom-up in NDC (cell row j from the frustum's bottom), but three.js samples a render
  // target top-down on both backends (WebGL flips render-target UVs to match WebGPU), so the atlas row is read from
  // the top: without the flip every impostor was drawn upside down (trunks above, crowns hanging under them).
  const cellUv = vCell.add(clamp(uv() as any, inset, 1 - inset)).div(N)
  const atlasUv = vec2(cellUv.x, float(1).sub(cellUv.y))
  const sample = texture(albedo, atlasUv)
  const normalSample = texture(normals, atlasUv)
  // The bake stores object-space normals; yaw is the only instance rotation, so turning it by yaw gives the world
  // normal of the surface pixel the chosen view shows. It is the same normal at every view, so lighting and the
  // weather states driven by it (snow on upward faces) do not shift as the camera moves.
  const n: any = rot(octDecodeNode(normalSample.rg, false))
  const surface: ImpostorSurface = {
    color: sample.rgb.mul(vTint),
    alpha: sample.a,
    normal: n,
    roughness: normalSample.b,
    mask: normalSample.a
  }
  material.colorNode = vec4(surface.color, surface.alpha)
  material.normalNode = cameraViewMatrix.mul(vec4(n, 0)).xyz.normalize()
  material.roughnessNode = surface.roughness
  return { material, surface }
}
