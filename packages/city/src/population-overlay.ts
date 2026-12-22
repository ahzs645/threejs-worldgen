import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  FrontSide,
  Group,
  LessEqualDepth,
  Mesh,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  Sphere,
  SRGBColorSpace,
  Vector3,
  type Camera,
  type UniformNode
} from 'three/webgpu'
import {
  abs,
  attribute,
  float,
  fwidth,
  max,
  mix,
  pow,
  smoothstep,
  uniform,
  uv,
  vec3,
  vec4,
  vertexColor
} from 'three/tsl'
import type { LocalFrame, Vec3 } from 'threejs-biomes'
import type { HexGrid } from './hex.ts'
import { aggregatePopulation } from './population-model.ts'
import { cellColor, DEFAULT_STYLE, densityT, type PopulationMode, type PopulationStyle } from './population-map.ts'
import type { NetworkType } from './population-network.ts'
import type { Population } from './population.ts'

/** Every overlay setting (plain data). Change at runtime with {@link PopulationOverlay.set}. */
export interface OverlayOptions {
  /** What cells are coloured (and extruded) by. */
  mode: PopulationMode
  /** H3 resolution to draw, or `'auto'` to step coarser as the camera pulls away. */
  resolution: number | 'auto'
  /** `'auto'`: at most this many resolutions coarser than the data. */
  coarsest: number
  /** `'auto'`: stay at the finest resolution until the camera is this many fine-cell edges away. */
  autoDistance: number
  /** Prism height at the top of the ramp, metres (0 = flat, ground-draped tiles). */
  extrude: number
  /** Lift above the ground, metres. */
  offset: number
  /** 0…1 opacity. */
  opacity: number
  /** 0…0.5: shrink each hexagon towards its centre, leaving a gap between cells. */
  gap: number
  /** Draw roads, rails and power lines. */
  networks: boolean
  /** Lift of network lines above the ground, metres. */
  networkOffset: number
  /** Floating origin: the world position at render-space zero (as in `WorldTerrain`). */
  origin: Vec3
  /** Show the overlay. */
  visible: boolean
  /** Colours. */
  style: PopulationStyle
}

/** Partial overlay settings (`style` merges one level deep). */
export type OverlayInput = Partial<Omit<OverlayOptions, 'style'>> & {
  /** Colours (merged into the current ones). */
  style?: Partial<PopulationStyle>
}

/** Default overlay: density, auto resolution, 60 % opaque, extruded up to 400 m, with networks. */
export const DEFAULT_OVERLAY: OverlayOptions = {
  mode: 'density',
  resolution: 'auto',
  coarsest: 3,
  autoDistance: 40,
  extrude: 400,
  offset: 4,
  opacity: 0.6,
  gap: 0.06,
  networks: true,
  networkOffset: 3,
  origin: [0, 0, 0],
  visible: true,
  style: structuredClone(DEFAULT_STYLE)
}

/** Options for the {@link PopulationOverlay} constructor. */
export interface OverlayCreateOptions extends OverlayInput {
  /** The population to draw. */
  population: Population
  /** Camera for `resolution: 'auto'`. */
  camera?: Camera
}

const LAYER_ORDER: Record<NetworkType, number> = {
  powerline: 0,
  track: 1,
  road: 2,
  rail: 3,
  highway: 4
}

const RIBBON_WIDTH_RATIO: Record<NetworkType, number> = {
  highway: 0.036,
  rail: 0.026,
  road: 0.022,
  powerline: 0.015,
  track: 0.014
}

const RIBBON_AA_MARGIN = 1.35

/**
 * A hex choropleth over the terrain: one prism (or flat tile) per H3 cell, coloured by density, land use,
 * night lights or habitability, plus the road / rail / power network as elevated ribbons. With
 * `resolution: 'auto'` it switches to coarser, parent cells (exact sums of their children) as the camera
 * pulls away.
 *
 * @example
 * ```ts
 * const overlay = new PopulationOverlay({ population, camera, mode: 'density', extrude: 600 })
 * scene.add(overlay.object)
 * renderer.setAnimationLoop(() => { overlay.update(); renderer.render(scene, camera) })
 * ```
 */
export class PopulationOverlay {
  /** Add this to your scene. */
  readonly object = new Group()
  /** Resolved settings. */
  options: OverlayOptions
  /** The population drawn. */
  readonly population: Population
  /** Camera for `'auto'` resolution. */
  camera?: Camera
  /** H3 resolution currently drawn. */
  resolution = -1

  private readonly lightsActive = uniform(0)
  private readonly lineOpacity = uniform(1)
  private readonly lightsAlbedoNode = vec4(0.14, 0.12, 0.16, 1)
  private readonly lightsEmissiveNode = createLightsEmissiveNode()
  private readonly material = new MeshStandardNodeMaterial({
    vertexColors: true,
    side: FrontSide,
    roughness: 0.72,
    metalness: 0.04,
    depthFunc: LessEqualDepth
  })
  private readonly depthMaterial = new MeshBasicNodeMaterial({
    side: FrontSide,
    transparent: true,
    colorWrite: false,
    depthWrite: true,
    depthFunc: LessEqualDepth
  })
  private readonly lineMaterial = createRibbonMaterial(this.lightsActive, this.lineOpacity)
  private readonly meshes = new Map<number, Mesh>()
  private readonly depthMeshes = new Map<number, Mesh>()
  private readonly lineMeshes = new Map<number, Mesh>()
  private readonly cellTops = new Map<number, Map<string, number>>()
  private readonly unsubscribe: () => void

  /** Creates the overlay; it rebuilds itself when the population changes. */
  constructor({ population, camera, ...input }: OverlayCreateOptions) {
    this.population = population
    this.camera = camera
    this.options = mergeOverlay(structuredClone(DEFAULT_OVERLAY), input)
    this.unsubscribe = population.onChange(() => this.rebuild())
    this.rebuild()
  }

  /** Merges `input` into the current settings. */
  set(input: OverlayInput): this {
    this.options = mergeOverlay(this.options, input)
    this.rebuild()
    return this
  }

  /** Replaces all settings: anything not in `input` goes back to {@link DEFAULT_OVERLAY}. */
  reset(input: OverlayInput = {}): this {
    const next = mergeOverlay(structuredClone(DEFAULT_OVERLAY), input)
    if (JSON.stringify(next) === JSON.stringify(this.options)) return this
    this.options = next
    this.rebuild()
    return this
  }

  /** Call once per frame: picks the resolution for the camera distance and keeps the origin current. */
  update(): void {
    const o = this.options
    this.object.visible = o.visible
    const res = o.resolution === 'auto' ? this.autoResolution() : Math.max(0, Math.min(15, Math.round(o.resolution)))
    if (res !== this.resolution) {
      this.resolution = res
      let mesh = this.meshes.get(res)
      if (!mesh) {
        mesh = this.buildCells(res)
        this.meshes.set(res, mesh)
      }
      for (const [r, m] of this.meshes) m.visible = r === res
      if (!mesh.parent) this.object.add(mesh)

      if (o.networks) {
        let lines = this.lineMeshes.get(res)
        if (!lines) {
          lines = this.buildLines(res)
          this.lineMeshes.set(res, lines)
        }
        for (const [r, l] of this.lineMeshes) l.visible = r === res
        if (!lines.parent) this.object.add(lines)
      }
    }
    const a = this.anchor()
    for (const child of this.object.children)
      child.position.set(a[0] - o.origin[0], a[1] - o.origin[1], a[2] - o.origin[2])
  }

  /** Frees GPU resources and stops following the population. */
  dispose(): void {
    this.unsubscribe()
    this.clear()
    this.material.dispose()
    this.depthMaterial.dispose()
    this.lineMaterial.dispose()
    this.object.removeFromParent()
  }

  private clear() {
    for (const m of this.meshes.values()) {
      m.geometry.dispose()
      m.removeFromParent()
    }
    this.meshes.clear()
    this.depthMeshes.clear()
    this.cellTops.clear()
    for (const l of this.lineMeshes.values()) {
      l.geometry.dispose()
      l.removeFromParent()
    }
    this.lineMeshes.clear()
    this.resolution = -1
  }

  private rebuild() {
    this.clear()
    const o = this.options
    const opacity = clamp01(o.opacity)
    const isLights = o.mode === 'lights'
    const needsPrepass = opacity > 0 && opacity < 1
    const nextTransparent = opacity < 1
    const nextColorNode = isLights ? this.lightsAlbedoNode : null
    const nextEmissiveNode = isLights ? this.lightsEmissiveNode : null
    const shaderChanged =
      this.material.transparent !== nextTransparent ||
      this.material.colorNode !== nextColorNode ||
      this.material.emissiveNode !== nextEmissiveNode

    this.lightsActive.value = isLights ? 1 : 0
    this.material.transparent = nextTransparent
    this.material.depthWrite = opacity >= 1
    this.material.opacity = opacity
    this.material.visible = opacity > 0
    this.material.colorNode = nextColorNode
    this.material.emissiveNode = nextEmissiveNode
    if (shaderChanged) this.material.needsUpdate = true

    this.depthMaterial.visible = needsPrepass
    for (const d of this.depthMeshes.values()) d.visible = needsPrepass

    const ribbonAlpha = Math.min(1, opacity + 0.3)
    this.lineOpacity.value = ribbonAlpha
    this.lineMaterial.opacity = ribbonAlpha
    this.lineMaterial.visible = ribbonAlpha > 0

    this.update()
  }

  private autoResolution(): number {
    const { data } = this.population
    const o = this.options
    if (!this.camera) return data.resolution
    const f = data.grid.frame
    const p = this.camera.position
    const qx = p.x + o.origin[0] - f.origin[0],
      qy = p.y + o.origin[1] - f.origin[1],
      qz = p.z + o.origin[2] - f.origin[2]
    const x = qx * f.east[0] + qy * f.east[1] + qz * f.east[2]
    const y = qx * f.up[0] + qy * f.up[1] + qz * f.up[2]
    const z = -(qx * f.north[0] + qy * f.north[1] + qz * f.north[2])
    const [cx, cz] = data.options.center
    const d = Math.hypot(Math.max(0, Math.hypot(x - cx, z - cz) - data.options.radius), Math.max(1, y))
    const step = Math.floor(Math.log(Math.max(1, d / (o.autoDistance * data.cellEdge))) / Math.log(Math.sqrt(7)))
    return Math.max(0, data.resolution - Math.max(0, Math.min(o.coarsest, step)))
  }

  // World position of the region centre on the ground: geometry is stored relative to it (float32 precision).
  private anchor(): Vec3 {
    const { data } = this.population
    return data.grid.frame.toWorld(data.options.center[0], 0, data.options.center[1])
  }

  private buildCells(res: number): Mesh {
    const { data } = this.population
    const o = this.options
    const f = data.grid.frame
    const a = this.anchor()
    const gap = Math.max(0, Math.min(0.49, o.gap))
    const extrude = Math.max(0, o.extrude)
    const opacity = clamp01(o.opacity)
    const needsPrepass = opacity > 0 && opacity < 1
    const tops = new Map<string, number>()
    this.cellTops.set(res, tops)

    // H3 cells differ in shape (projection, rotation, pentagons), so all cells share one merged, non-indexed
    // geometry rather than instances of one hexagon. Pass 1 gathers rings and heights, pass 2 fills typed arrays.
    const prisms: {
      cx: number
      cz: number
      ring: [number, number][]
      base: number
      top: number
      light: number
      rgb: [number, number, number]
    }[] = []
    let count = 0
    for (const cell of aggregatePopulation(data, res).values()) {
      if (cell.landUse === 'water' && o.mode !== 'landUse') continue
      if (cell.population <= 0 && (o.mode === 'density' || o.mode === 'lights')) continue
      const [cx, cz] = data.grid.centerLocal(cell.cell)
      if (!Number.isFinite(cx) || !Number.isFinite(cz)) continue
      const ring = data.grid
        .boundaryLocal(cell.cell)
        .filter(([x, z]) => Number.isFinite(x) && Number.isFinite(z))
        .map(([x, z]): [number, number] => [x + (cx - x) * gap, z + (cz - z) * gap])
      if (ring.length < 3) continue
      let ground = f.height(cx, cz)
      for (const [x, z] of ring) ground = Math.max(ground, f.height(x, z))
      const base = ground + o.offset
      const t = o.mode === 'density' ? densityT(cell.density, o.style) : o.mode === 'lights' ? cell.light : 0
      const top = base + extrude * t
      tops.set(cell.cell, top)
      prisms.push({ cx, cz, ring, base, top, light: cell.light, rgb: cellColor(cell, o.mode, o.style) })
      count += ring.length * (top > base + 1e-3 ? 9 : 3)
    }

    const pos = new Float32Array(count * 3)
    const nor = new Float32Array(count * 3)
    const col = new Float32Array(count * 3)
    const aLight = new Float32Array(count * 2)
    const wa: Vec3 = [0, 0, 0]
    const wb: Vec3 = [0, 0, 0]
    const wc: Vec3 = [0, 0, 0]
    const w0: Vec3 = [0, 0, 0]
    const w1: Vec3 = [0, 0, 0]
    const c = new Color()
    const [ux, uy, uz] = f.up
    let v = 0
    let r2 = 0

    const pushVertex = (
      px: number,
      py: number,
      pz: number,
      nx: number,
      ny: number,
      nz: number,
      k: number,
      light: number,
      mask: number
    ) => {
      const i3 = v * 3
      const i2 = v * 2
      pos[i3] = px
      pos[i3 + 1] = py
      pos[i3 + 2] = pz
      nor[i3] = nx
      nor[i3 + 1] = ny
      nor[i3 + 2] = nz
      col[i3] = c.r * k
      col[i3 + 1] = c.g * k
      col[i3 + 2] = c.b * k
      aLight[i2] = light
      aLight[i2 + 1] = mask
      r2 = Math.max(r2, px * px + py * py + pz * pz)
      v++
    }

    // Emits one triangle with exact unit face normal, ensuring CCW front winding aligned with expectedDir.
    const pushTri = (
      ax: number,
      ay: number,
      az: number,
      ka: number,
      ma: number,
      bx: number,
      by: number,
      bz: number,
      kb: number,
      mb: number,
      cx: number,
      cy: number,
      cz: number,
      kc: number,
      mc: number,
      light: number,
      ex: number,
      ey: number,
      ez: number
    ) => {
      f.toWorld(ax, ay, az, wa)
      f.toWorld(bx, by, bz, wb)
      f.toWorld(cx, cy, cz, wc)
      const pax = wa[0] - a[0],
        pay = wa[1] - a[1],
        paz = wa[2] - a[2]
      const pbx = wb[0] - a[0],
        pby = wb[1] - a[1],
        pbz = wb[2] - a[2]
      const pcx = wc[0] - a[0],
        pcy = wc[1] - a[1],
        pcz = wc[2] - a[2]

      const e1x = pbx - pax,
        e1y = pby - pay,
        e1z = pbz - paz
      const e2x = pcx - pax,
        e2y = pcy - pay,
        e2z = pcz - paz
      let nx = e1y * e2z - e1z * e2y
      let ny = e1z * e2x - e1x * e2z
      let nz = e1x * e2y - e1y * e2x
      const nLen = Math.hypot(nx, ny, nz)

      let flip = false
      if (nLen > 1e-8) {
        nx /= nLen
        ny /= nLen
        nz /= nLen
        if (nx * ex + ny * ey + nz * ez < 0) {
          nx = -nx
          ny = -ny
          nz = -nz
          flip = true
        }
      } else {
        const eLen = Math.hypot(ex, ey, ez)
        if (eLen > 1e-8) {
          nx = ex / eLen
          ny = ey / eLen
          nz = ez / eLen
        } else {
          nx = ux
          ny = uy
          nz = uz
        }
      }

      pushVertex(pax, pay, paz, nx, ny, nz, ka, light, ma)
      if (flip) {
        pushVertex(pcx, pcy, pcz, nx, ny, nz, kc, light, mc)
        pushVertex(pbx, pby, pbz, nx, ny, nz, kb, light, mb)
      } else {
        pushVertex(pbx, pby, pbz, nx, ny, nz, kb, light, mb)
        pushVertex(pcx, pcy, pcz, nx, ny, nz, kc, light, mc)
      }
    }

    for (const p of prisms) {
      c.setRGB(p.rgb[0], p.rgb[1], p.rgb[2], SRGBColorSpace)
      const { ring, base, top, light } = p
      const extruded = top > base + 1e-3
      for (let i = 0; i < ring.length; i++) {
        const [x0, z0] = ring[i]
        const [x1, z1] = ring[(i + 1) % ring.length]
        pushTri(p.cx, top, p.cz, 1, 1, x0, top, z0, 1, 1, x1, top, z1, 1, 1, light, ux, uy, uz)
        if (extruded) {
          f.toWorld(p.cx, base, p.cz, w0)
          f.toWorld((x0 + x1) * 0.5, base, (z0 + z1) * 0.5, w1)
          const ox = w1[0] - w0[0],
            oy = w1[1] - w0[1],
            oz = w1[2] - w0[2]
          pushTri(x0, base, z0, 0.84, 0.62, x1, base, z1, 0.84, 0.62, x1, top, z1, 0.98, 0.8, light, ox, oy, oz)
          pushTri(x0, base, z0, 0.84, 0.62, x1, top, z1, 0.98, 0.8, x0, top, z0, 0.98, 0.8, light, ox, oy, oz)
        }
      }
    }

    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(pos, 3))
    geometry.setAttribute('normal', new BufferAttribute(nor, 3))
    geometry.setAttribute('color', new BufferAttribute(col, 3))
    geometry.setAttribute('aLight', new BufferAttribute(aLight, 2))
    geometry.boundingSphere = new Sphere(new Vector3(), Math.sqrt(r2))

    const mesh = new Mesh(geometry, this.material)
    mesh.name = 'population-cells'
    mesh.renderOrder = needsPrepass ? 2 : 1

    // Depth prepass renders before the translucent color pass so only the nearest front prism faces blend.
    const depthMesh = new Mesh(geometry, this.depthMaterial)
    depthMesh.name = 'population-cells-depth'
    depthMesh.renderOrder = 1
    depthMesh.castShadow = false
    depthMesh.receiveShadow = false
    depthMesh.visible = needsPrepass
    mesh.add(depthMesh)
    this.depthMeshes.set(res, depthMesh)

    return mesh
  }

  private buildLines(res: number): Mesh {
    const { data, network } = this.population
    const o = this.options
    const f = data.grid.frame
    const a = this.anchor()
    const tops = this.cellTops.get(res) ?? new Map<string, number>()
    const cellEdgeRes = data.grid.edgeLength(res)
    const widthUnit = Math.max(0.5, Math.min(cellEdgeRes, data.cellEdge * 0.55 + cellEdgeRes * 0.45))
    const step = Math.max(1e-3, Math.min(data.cellEdge * 0.5, cellEdgeRes * 0.35))
    const extrude = Math.max(0, o.extrude)
    const opacity = clamp01(o.opacity)
    const needsPrepass = opacity > 0 && opacity < 1

    const sortedEdges = [...network.edges].sort((p, q) => LAYER_ORDER[p.type] - LAYER_ORDER[q.type] || p.id - q.id)

    const ribbons: {
      type: NetworkType
      xs: number[]
      ys: number[]
      zs: number[]
      ox: number[]
      oz: number[]
      ds: number[]
    }[] = []
    let totalVertices = 0
    let totalIndices = 0

    for (const e of sortedEdges) {
      const hw = widthUnit * RIBBON_WIDTH_RATIO[e.type]
      const layerLift = LAYER_ORDER[e.type] * Math.max(0.02, o.networkOffset * 0.02)
      const refined = refinePolyline(
        e.points,
        step,
        cellEdgeRes,
        hw,
        extrude,
        o.networkOffset,
        layerLift,
        f,
        data.grid,
        res,
        tops
      )
      if (!refined) continue
      ribbons.push({ type: e.type, ...refined })
      totalVertices += refined.xs.length * 2
      totalIndices += (refined.xs.length - 1) * 6
    }

    const pos = new Float32Array(totalVertices * 3)
    const nor = new Float32Array(totalVertices * 3)
    const col = new Float32Array(totalVertices * 3)
    const uvs = new Float32Array(totalVertices * 2)
    const indices = totalVertices <= 65535 ? new Uint16Array(totalIndices) : new Uint32Array(totalIndices)

    const c = new Color()
    const wl: Vec3 = [0, 0, 0]
    const wr: Vec3 = [0, 0, 0]
    const wNext: Vec3 = [0, 0, 0]
    const wPrev: Vec3 = [0, 0, 0]
    const [ux, uy, uz] = f.up
    let v = 0
    let idx = 0
    let r2 = 0

    for (const r of ribbons) {
      c.set(o.style.networks[r.type]).convertSRGBToLinear()
      const { xs, ys, zs, ox, oz, ds } = r
      const n = xs.length
      const baseVertex = v

      for (let i = 0; i < n; i++) {
        f.toWorld(xs[i] - ox[i], ys[i], zs[i] - oz[i], wl)
        f.toWorld(xs[i] + ox[i], ys[i], zs[i] + oz[i], wr)

        const plx = wl[0] - a[0],
          ply = wl[1] - a[1],
          plz = wl[2] - a[2]
        const prx = wr[0] - a[0],
          pry = wr[1] - a[1],
          prz = wr[2] - a[2]

        // Ramp normal along 3D path tangent × rightward side vector, pointing upward.
        const i0 = Math.max(0, i - 1)
        const i1 = Math.min(n - 1, i + 1)
        f.toWorld(xs[i0], ys[i0], zs[i0], wPrev)
        f.toWorld(xs[i1], ys[i1], zs[i1], wNext)
        const ftx = wNext[0] - wPrev[0],
          fty = wNext[1] - wPrev[1],
          ftz = wNext[2] - wPrev[2]
        const fsx = prx - plx,
          fsy = pry - ply,
          fsz = prz - plz
        let nx = fsy * ftz - fsz * fty
        let ny = fsz * ftx - fsx * ftz
        let nz = fsx * fty - fsy * ftx
        const nLen = Math.hypot(nx, ny, nz)
        if (nLen > 1e-8) {
          nx /= nLen
          ny /= nLen
          nz /= nLen
          if (nx * ux + ny * uy + nz * uz < 0) {
            nx = -nx
            ny = -ny
            nz = -nz
          }
        } else {
          nx = ux
          ny = uy
          nz = uz
        }

        const il = v * 3
        pos[il] = plx
        pos[il + 1] = ply
        pos[il + 2] = plz
        nor[il] = nx
        nor[il + 1] = ny
        nor[il + 2] = nz
        col[il] = c.r
        col[il + 1] = c.g
        col[il + 2] = c.b
        uvs[v * 2] = -RIBBON_AA_MARGIN
        uvs[v * 2 + 1] = ds[i]
        r2 = Math.max(r2, plx * plx + ply * ply + plz * plz)
        v++

        const ir = v * 3
        pos[ir] = prx
        pos[ir + 1] = pry
        pos[ir + 2] = prz
        nor[ir] = nx
        nor[ir + 1] = ny
        nor[ir + 2] = nz
        col[ir] = c.r
        col[ir + 1] = c.g
        col[ir + 2] = c.b
        uvs[v * 2] = RIBBON_AA_MARGIN
        uvs[v * 2 + 1] = ds[i]
        r2 = Math.max(r2, prx * prx + pry * pry + prz * prz)
        v++
      }

      for (let i = 0; i < n - 1; i++) {
        const l0 = baseVertex + i * 2
        const r0 = l0 + 1
        const l1 = l0 + 2
        const r1 = l0 + 3
        indices[idx++] = l0
        indices[idx++] = r0
        indices[idx++] = l1
        indices[idx++] = r0
        indices[idx++] = r1
        indices[idx++] = l1
      }
    }

    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(pos, 3))
    geometry.setAttribute('normal', new BufferAttribute(nor, 3))
    geometry.setAttribute('color', new BufferAttribute(col, 3))
    geometry.setAttribute('uv', new BufferAttribute(uvs, 2))
    geometry.setIndex(new BufferAttribute(indices, 1))
    geometry.boundingSphere = new Sphere(new Vector3(), Math.sqrt(r2))

    const lines = new Mesh(geometry, this.lineMaterial)
    lines.name = 'population-networks'
    lines.renderOrder = needsPrepass ? 3 : 2
    lines.castShadow = false
    lines.receiveShadow = false
    return lines
  }
}

function createLightsEmissiveNode() {
  const lightAttr = attribute('aLight', 'vec2')
  const lightLevel = lightAttr.x.clamp(0, 1)
  const faceMask = lightAttr.y
  const sodium = vec3(1.0, 0.46, 0.08)
  const golden = vec3(1.0, 0.88, 0.56)
  const warmth = smoothstep(0.35, 0.95, lightLevel)
  const baseGlow = mix(sodium, golden, warmth)
  const tint = mix(baseGlow, max(vertexColor().rgb, baseGlow.mul(0.55)), 0.25)
  const safeLight = max(lightLevel, 1e-4)
  const radiance = pow(safeLight, float(0.85))
    .mul(3.2)
    .add(smoothstep(0.65, 1.0, lightLevel).mul(1.4))
    .mul(smoothstep(0, 0.02, lightLevel))
  return tint.mul(radiance).mul(faceMask)
}

function createRibbonMaterial(lightsActive: UniformNode<'float', number>, lineOpacity: UniformNode<'float', number>) {
  const m = new MeshStandardNodeMaterial({
    vertexColors: true,
    side: DoubleSide,
    transparent: true,
    depthWrite: false,
    roughness: 0.78,
    metalness: 0.05
  })
  const lineUv = uv()
  const across = abs(lineUv.x)
  const aa = fwidth(lineUv.x).max(0.015)
  const edge0 = float(1).sub(aa).max(0)
  const edge1 = float(1).add(aa).min(RIBBON_AA_MARGIN)
  const outerFade = float(1).sub(smoothstep(edge0, edge1, across))
  const subpixelFade = float(1).div(max(float(1), aa.mul(0.85)))
  const casingFade = float(1).sub(smoothstep(0.18, 0.45, aa))
  const casing = smoothstep(0.72, 0.8, across).mul(casingFade)
  const casedTint = mix(vec3(1), vec3(0.28), casing.mul(0.65))
  m.colorNode = vec4(casedTint, 1)
  m.opacityNode = outerFade.mul(subpixelFade).mul(lineOpacity)
  m.emissiveNode = casedTint.mul(vertexColor().rgb).mul(mix(float(0.22), float(1.15), lightsActive))
  return m
}

function refinePolyline(
  rawPoints: [number, number][],
  step: number,
  cellEdgeRes: number,
  hw: number,
  extrude: number,
  networkOffset: number,
  layerLift: number,
  frame: LocalFrame,
  grid: HexGrid,
  res: number,
  cellTops: Map<string, number>
): { xs: number[]; ys: number[]; zs: number[]; ox: number[]; oz: number[]; ds: number[] } | null {
  const deduped: [number, number][] = []
  for (const pt of rawPoints) {
    if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) continue
    const prev = deduped[deduped.length - 1]
    if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) > 1e-4) deduped.push(pt)
  }
  if (deduped.length < 2) return null

  const pts = resample(deduped, step)
  const outerW = hw * RIBBON_AA_MARGIN
  const probeW = outerW * 1.6
  const topAt = (x: number, z: number, lx: number, lz: number): number => {
    let top = cellTops.get(grid.cellAtLocal(x, z, res)) ?? -Infinity
    if (cellTops.size > 0 && probeW > 0) {
      const tl = cellTops.get(grid.cellAtLocal(x - lx, z - lz, res)) ?? -Infinity
      const tr = cellTops.get(grid.cellAtLocal(x + lx, z + lz, res)) ?? -Infinity
      if (tl > top) top = tl
      if (tr > top) top = tr
    }
    return top
  }

  const xs: number[] = []
  const zs: number[] = []
  const tops: number[] = []
  const pushStation = (x: number, z: number, top: number) => {
    const k = xs.length - 1
    if (k >= 0 && Math.hypot(x - xs[k], z - zs[k]) <= 1e-4) {
      if (top > tops[k]) tops[k] = top
      return
    }
    xs.push(x)
    zs.push(z)
    tops.push(top)
  }

  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i]
    const [bx, bz] = pts[i + 1]
    const segLen = Math.hypot(bx - ax, bz - az)
    const lx = segLen > 1e-6 ? (-(bz - az) / segLen) * probeW : 0
    const lz = segLen > 1e-6 ? ((bx - ax) / segLen) * probeW : 0

    // Sub-check quarters along the segment so corner clips of prisms or raised flat tiles are caught and cleared.
    const subTs = cellTops.size > 0 ? [0, 0.25, 0.5, 0.75, 1] : [0, 1]
    let prevT = 0
    let prevTop = topAt(ax, az, lx, lz)
    if (i === 0) pushStation(ax, az, prevTop)

    for (let s = 1; s < subTs.length; s++) {
      const t1 = subTs[s]
      const x1 = ax + (bx - ax) * t1
      const z1 = az + (bz - az) * t1
      const top1 = topAt(x1, z1, lx, lz)
      if (cellTops.size > 0 && Math.abs(top1 - prevTop) > 1e-2) {
        let lo = prevT
        let hi = t1
        const refTop = prevTop
        for (let it = 0; it < 6; it++) {
          const mid = (lo + hi) * 0.5
          const mt = topAt(ax + (bx - ax) * mid, az + (bz - az) * mid, lx, lz)
          if (Math.abs(mt - refTop) <= 1e-2) lo = mid
          else hi = mid
        }
        const bt = (lo + hi) * 0.5
        const mx = ax + (bx - ax) * bt
        const mz = az + (bz - az) * bt
        const boundaryTop = Math.max(prevTop, top1, topAt(mx, mz, lx, lz))
        pushStation(mx, mz, boundaryTop)
      }
      if (t1 === 1 || Math.abs(top1 - prevTop) > 1e-2) pushStation(x1, z1, top1)
      prevT = t1
      prevTop = top1
    }
  }

  if (xs.length < 2) return null

  const n = xs.length
  const ox = new Array<number>(n)
  const oz = new Array<number>(n)
  const ys = new Array<number>(n)
  const ds = new Array<number>(n)
  let distAcc = 0
  // The highest cell top under each segment between stations: both its ends clear it, so the straight ribbon between
  // them never dips into a prism whose edge the boundary search above missed (two edges within one quarter).
  const segTop = new Array<number>(Math.max(0, n - 1)).fill(-Infinity)
  if (cellTops.size > 0)
    for (let k = 0; k < n - 1; k++) {
      const dx = xs[k + 1] - xs[k],
        dz = zs[k + 1] - zs[k]
      const l = Math.hypot(dx, dz) || 1
      for (const t of [0.25, 0.5, 0.75])
        segTop[k] = Math.max(segTop[k], topAt(xs[k] + dx * t, zs[k] + dz * t, (-dz / l) * probeW, (dx / l) * probeW))
    }

  for (let k = 0; k < n; k++) {
    if (k > 0) distAcc += Math.hypot(xs[k] - xs[k - 1], zs[k] - zs[k - 1])
    ds[k] = distAcc

    let tx0 = 0,
      tz0 = 0,
      tx1 = 0,
      tz1 = 0
    if (k > 0) {
      const dx = xs[k] - xs[k - 1],
        dz = zs[k] - zs[k - 1]
      const l = Math.hypot(dx, dz) || 1
      tx0 = dx / l
      tz0 = dz / l
    }
    if (k < n - 1) {
      const dx = xs[k + 1] - xs[k],
        dz = zs[k + 1] - zs[k]
      const l = Math.hypot(dx, dz) || 1
      tx1 = dx / l
      tz1 = dz / l
    }
    if (k === 0) {
      tx0 = tx1
      tz0 = tz1
    } else if (k === n - 1) {
      tx1 = tx0
      tz1 = tz0
    }

    const sx0 = -tz0,
      sz0 = tx0
    const sx1 = -tz1,
      sz1 = tx1
    let sx = sx0 + sx1
    let sz = sz0 + sz1
    const sLen = Math.hypot(sx, sz)
    let miter = 1
    if (sLen > 1e-6) {
      sx /= sLen
      sz /= sLen
      miter = Math.min(1.6, 1 / Math.max(0.4, sx * sx0 + sz * sz0))
    } else {
      sx = sx1
      sz = sz1
    }

    ox[k] = sx * outerW * miter
    oz[k] = sz * outerW * miter

    const lx = xs[k] - ox[k],
      lz = zs[k] - oz[k]
    const rx = xs[k] + ox[k],
      rz = zs[k] + oz[k]
    const groundMax = Math.max(frame.height(xs[k], zs[k]), frame.height(lx, lz), frame.height(rx, rz))
    const cellMax = Math.max(
      tops[k],
      cellTops.get(grid.cellAtLocal(lx, lz, res)) ?? -Infinity,
      cellTops.get(grid.cellAtLocal(rx, rz, res)) ?? -Infinity,
      k > 0 ? segTop[k - 1] : -Infinity,
      k < n - 1 ? segTop[k] : -Infinity
    )
    ys[k] = Math.max(groundMax, cellMax) + networkOffset + layerLift
  }

  // When extruding prisms, clamp ramp slopes forward/backward so prism walls become smooth viaduct ramps;
  // when flat (extrude = 0), drape directly onto terrain and flat tiles without bridging valleys.
  if (extrude > 0) {
    const maxSlope = Math.max(2.5, extrude / Math.max(1, cellEdgeRes * 0.45))
    for (let k = 1; k < n; k++) {
      const d = Math.hypot(xs[k] - xs[k - 1], zs[k] - zs[k - 1])
      ys[k] = Math.max(ys[k], ys[k - 1] - maxSlope * d)
    }
    for (let k = n - 2; k >= 0; k--) {
      const d = Math.hypot(xs[k + 1] - xs[k], zs[k + 1] - zs[k])
      ys[k] = Math.max(ys[k], ys[k + 1] - maxSlope * d)
    }
  }

  return { xs, ys, zs, ox, oz, ds }
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v))
}

function resample(points: [number, number][], step: number): [number, number][] {
  const out: [number, number][] = [points[0]]
  for (let i = 1; i < points.length; i++) {
    const [ax, az] = points[i - 1],
      [bx, bz] = points[i]
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / step))
    for (let k = 1; k <= n; k++) out.push([ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n])
  }
  return out
}

function mergeOverlay(base: OverlayOptions, input: OverlayInput): OverlayOptions {
  const out: OverlayOptions = { ...base, style: { ...base.style } }
  for (const [k, v] of Object.entries(input)) {
    if (v === undefined) continue
    if (k === 'style') Object.assign(out.style, structuredClone(v))
    else (out as unknown as Record<string, unknown>)[k] = Array.isArray(v) ? [...v] : v
  }
  return out
}
