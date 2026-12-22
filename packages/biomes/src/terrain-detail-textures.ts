import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, RGBAFormat } from 'three/webgpu'

/** Internal procedural mipmapped detail textures for {@link createTerrainMaterial}. */
export interface TerrainDetailTextures {
  /** Tangent-space soil normal `(R=nx, G=ny)` + `B=microAO` + `A=normalizedHeight` (`512x512`). */
  soilNormalMap: DataTexture
  /** `R=albedoVar` (mean 0.5), `G=roughness` (0.38..0.96), `B=mineralSpec` (0.16..0.88), `A=pebbleMask`. */
  soilSurfaceMap: DataTexture
  /** Wind-blown beach sand ripples: `R=nx, G=ny, B=sandCrest (mean 0.5), A=sandRoughness (0.56..0.82)`. */
  sandNormalMap: DataTexture
}

const SOIL_SIZE = 512
const SAND_SIZE = 256

let cachedTextures: TerrainDetailTextures | null = null

function hash2i(x: number, y: number, seed: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  h = h ^ (h >>> 16)
  return (h >>> 0) / 4294967296
}

function hash1i(i: number, seed: number): number {
  return hash2i(i, seed, 97)
}

function quintic(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10)
}

function wrapMod(n: number, period: number): number {
  const m = n % period
  return m < 0 ? m + period : m
}

/** Periodic seamless 2D value noise in `[-1, 1]` over `[0, 1)^2` with exact integer `period`. */
function periodicValue(u: number, v: number, period: number, seed: number): number {
  const p = Math.max(1, Math.round(period))
  const px = u * p
  const py = v * p
  const ix = Math.floor(px)
  const iy = Math.floor(py)
  const fx = quintic(px - ix)
  const fy = quintic(py - iy)

  const x0 = wrapMod(ix, p)
  const y0 = wrapMod(iy, p)
  const x1 = wrapMod(ix + 1, p)
  const y1 = wrapMod(iy + 1, p)

  const a = hash2i(x0, y0, seed)
  const b = hash2i(x1, y0, seed)
  const c = hash2i(x0, y1, seed)
  const d = hash2i(x1, y1, seed)

  const ab = a + (b - a) * fx
  const cd = c + (d - c) * fx
  return (ab + (cd - ab) * fy) * 2 - 1
}

function periodicFbm(u: number, v: number, basePeriod: number, octaves: number, seed: number): number {
  let sum = 0
  let amp = 0.5
  let norm = 0
  let period = basePeriod
  for (let o = 0; o < octaves; o++) {
    sum += periodicValue(u, v, period, seed + o * 131) * amp
    norm += amp
    amp *= 0.5
    period *= 2
  }
  return norm > 0 ? sum / norm : 0
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

function toByte(v: number): number {
  return Math.round(clamp(v, 0, 1) * 255)
}

function configureDetailTexture(data: Uint8Array, size: number): DataTexture {
  const tex = new DataTexture(data, size, size, RGBAFormat)
  tex.wrapS = RepeatWrapping
  tex.wrapT = RepeatWrapping
  tex.minFilter = LinearMipmapLinearFilter
  tex.magFilter = LinearFilter
  tex.generateMipmaps = true
  tex.anisotropy = 8
  tex.needsUpdate = true
  return tex
}

function normalizeHeightField(height: Float32Array): { hNorm: Float32Array; minN: number; maxN: number } {
  const count = height.length
  let sum = 0
  for (let i = 0; i < count; i++) sum += height[i]
  const mean = sum / count

  let sumSq = 0
  for (let i = 0; i < count; i++) {
    const d = height[i] - mean
    sumSq += d * d
  }
  const std = Math.max(1e-4, Math.sqrt(sumSq / count))
  const invStd = 1 / std

  const hNorm = new Float32Array(count)
  let minN = Infinity
  let maxN = -Infinity
  for (let i = 0; i < count; i++) {
    const v = (height[i] - mean) * invStd
    hNorm[i] = v
    if (v < minN) minN = v
    if (v > maxN) maxN = v
  }
  return { hNorm, minN, maxN }
}

function computeSoilNormalsAndAO(
  hNorm: Float32Array,
  pebbleMask: Float32Array,
  size: number,
  slopeGain: number,
  minNz: number
): { nx: Float32Array; ny: Float32Array; ao: Float32Array } {
  const count = size * size
  const nx = new Float32Array(count)
  const ny = new Float32Array(count)
  const ao = new Float32Array(count)
  const maxHoriz = Math.sqrt(Math.max(0.01, 1 - minNz * minNz)) / minNz

  for (let y = 0; y < size; y++) {
    const ym1 = wrapMod(y - 1, size)
    const yp1 = wrapMod(y + 1, size)
    const ym2 = wrapMod(y - 2, size)
    const yp2 = wrapMod(y + 2, size)
    const ym3 = wrapMod(y - 3, size)
    const yp3 = wrapMod(y + 3, size)
    const ym4 = wrapMod(y - 4, size)
    const yp4 = wrapMod(y + 4, size)
    const ym5 = wrapMod(y - 5, size)
    const yp5 = wrapMod(y + 5, size)
    const ym7 = wrapMod(y - 7, size)
    const yp7 = wrapMod(y + 7, size)
    const row = y * size

    for (let x = 0; x < size; x++) {
      const xm1 = wrapMod(x - 1, size)
      const xp1 = wrapMod(x + 1, size)
      const xm2 = wrapMod(x - 2, size)
      const xp2 = wrapMod(x + 2, size)
      const xm3 = wrapMod(x - 3, size)
      const xp3 = wrapMod(x + 3, size)
      const xm4 = wrapMod(x - 4, size)
      const xp4 = wrapMod(x + 4, size)
      const xm5 = wrapMod(x - 5, size)
      const xp5 = wrapMod(x + 5, size)
      const xm7 = wrapMod(x - 7, size)
      const xp7 = wrapMod(x + 7, size)
      const idx = row + x

      let dx =
        ((hNorm[row + xp1] - hNorm[row + xm1]) * 0.66 +
          (hNorm[row + xp2] - hNorm[row + xm2]) * 0.24 +
          (hNorm[row + xp4] - hNorm[row + xm4]) * 0.1) *
        slopeGain
      let dy =
        ((hNorm[yp1 * size + x] - hNorm[ym1 * size + x]) * 0.66 +
          (hNorm[yp2 * size + x] - hNorm[ym2 * size + x]) * 0.24 +
          (hNorm[yp4 * size + x] - hNorm[ym4 * size + x]) * 0.1) *
        slopeGain

      const horizLen = Math.hypot(dx, dy)
      if (horizLen > maxHoriz) {
        const s = maxHoriz / horizLen
        dx *= s
        dy *= s
      }
      const invLen = 1 / Math.hypot(dx, dy, 1)
      nx[idx] = -dx * invLen
      ny[idx] = -dy * invLen

      const blur3 =
        (hNorm[row + xm3] +
          hNorm[row + xp3] +
          hNorm[ym3 * size + x] +
          hNorm[yp3 * size + x] +
          hNorm[ym2 * size + xm2] +
          hNorm[ym2 * size + xp2] +
          hNorm[yp2 * size + xm2] +
          hNorm[yp2 * size + xp2]) *
        0.125

      const blur7 =
        (hNorm[row + xm7] +
          hNorm[row + xp7] +
          hNorm[ym7 * size + x] +
          hNorm[yp7 * size + x] +
          hNorm[ym5 * size + xm5] +
          hNorm[ym5 * size + xp5] +
          hNorm[yp5 * size + xm5] +
          hNorm[yp5 * size + xp5]) *
        0.125

      const blur = blur3 * 0.6 + blur7 * 0.4
      const concavity = clamp(blur - hNorm[idx], -1.2, 2.2)
      ao[idx] = clamp(0.9 - concavity * 0.28 + pebbleMask[idx] * 0.1, 0.44, 1)
    }
  }

  return { nx, ny, ao }
}

function computeMultiTapNormals(
  hNorm: Float32Array,
  size: number,
  slopeGain: number,
  minNz: number
): { nx: Float32Array; ny: Float32Array } {
  const count = size * size
  const nx = new Float32Array(count)
  const ny = new Float32Array(count)
  const maxHoriz = Math.sqrt(Math.max(0.01, 1 - minNz * minNz)) / minNz

  for (let y = 0; y < size; y++) {
    const ym1 = wrapMod(y - 1, size)
    const yp1 = wrapMod(y + 1, size)
    const ym3 = wrapMod(y - 3, size)
    const yp3 = wrapMod(y + 3, size)
    const row = y * size

    for (let x = 0; x < size; x++) {
      const xm1 = wrapMod(x - 1, size)
      const xp1 = wrapMod(x + 1, size)
      const xm3 = wrapMod(x - 3, size)
      const xp3 = wrapMod(x + 3, size)
      const idx = row + x

      let dx = ((hNorm[row + xp1] - hNorm[row + xm1]) * 0.6 + (hNorm[row + xp3] - hNorm[row + xm3]) * 0.4) * slopeGain
      let dy =
        ((hNorm[yp1 * size + x] - hNorm[ym1 * size + x]) * 0.6 +
          (hNorm[yp3 * size + x] - hNorm[ym3 * size + x]) * 0.4) *
        slopeGain

      const horizLen = Math.hypot(dx, dy)
      if (horizLen > maxHoriz) {
        const s = maxHoriz / horizLen
        dx *= s
        dy *= s
      }
      const invLen = 1 / Math.hypot(dx, dy, 1)
      nx[idx] = -dx * invLen
      ny[idx] = -dy * invLen
    }
  }

  return { nx, ny }
}

function buildSoilTextures(): { soilNormalMap: DataTexture; soilSurfaceMap: DataTexture } {
  const n = SOIL_SIZE * SOIL_SIZE
  const hSoil = new Float32Array(n)
  const pebbleMask = new Float32Array(n)
  const mineralFlake = new Float32Array(n)
  const gritField = new Float32Array(n)

  for (let y = 0; y < SOIL_SIZE; y++) {
    const v = y / SOIL_SIZE
    const row = y * SOIL_SIZE
    for (let x = 0; x < SOIL_SIZE; x++) {
      const u = x / SOIL_SIZE
      const idx = row + x

      const warpU = periodicFbm(u, v, 4, 2, 101) * 0.032
      const warpV = periodicFbm(u + 0.31, v + 0.77, 4, 2, 203) * 0.032
      const wu = u + warpU
      const wv = v + warpV

      const clodMacro = (1 - Math.abs(periodicValue(wu + 0.13, wv - 0.19, 12, 409))) * 0.24
      const clodMed = (1 - Math.abs(periodicValue(wu - 0.27, wv + 0.33, 24, 461))) * 0.38
      const clodFine = (1 - Math.abs(periodicValue(u + warpU * 0.5, v + warpV * 0.5, 48, 503))) * 0.36
      const washBase = periodicValue(wu, wv, 4, 613) * 0.5 + periodicValue(wu, wv, 8, 619) * 0.5
      const wash = Math.abs(washBase) ** 0.8 * 0.05
      const grit = periodicValue(u, v, 96, 557) * 0.28 + periodicValue(u, v, 144, 571) * 0.2
      const mica = clamp((periodicValue(wu + 0.07, wv + 0.11, 48, 647) - 0.28) / 0.52, 0, 1)

      hSoil[idx] = clodMacro + clodMed + clodFine + wash + grit
      gritField[idx] = grit
      mineralFlake[idx] = mica
    }
  }

  // Scatter ~560 clustered gravel & fieldstones wrapping cleanly across tile seams.
  const targetPebbles = 560
  let placed = 0
  for (let cand = 0; cand < 1400 && placed < targetPebbles; cand++) {
    const u = hash1i(cand, 701)
    const v = hash1i(cand, 709)
    if (cand < 1050 && periodicValue(u, v, 5, 751) <= -0.18) continue

    const isFieldstone = placed < 150
    const cx = u * SOIL_SIZE
    const cy = v * SOIL_SIZE
    const radius = isFieldstone ? 4.5 + hash1i(cand, 719) * 3.5 : 2.2 + hash1i(cand, 719) * 2.4
    const amp = isFieldstone ? 0.28 + hash1i(cand, 727) * 0.2 : 0.18 + hash1i(cand, 727) * 0.16
    const rx = radius * (0.78 + hash1i(cand, 733) * 0.44)
    const ry = radius * (0.78 + hash1i(cand, 739) * 0.44)
    const ang = hash1i(cand, 743) * Math.PI
    const phase = hash1i(cand, 757) * Math.PI * 2
    const cosA = Math.cos(ang)
    const sinA = Math.sin(ang)
    const boxR = Math.ceil(Math.max(rx, ry) * 1.65)

    const bx = Math.floor(cx)
    const by = Math.floor(cy)
    for (let dy = -boxR; dy <= boxR; dy++) {
      const py = wrapMod(by + dy, SOIL_SIZE)
      let oy = py - cy
      if (oy > SOIL_SIZE * 0.5) oy -= SOIL_SIZE
      if (oy < -SOIL_SIZE * 0.5) oy += SOIL_SIZE
      const row = py * SOIL_SIZE

      for (let dx = -boxR; dx <= boxR; dx++) {
        const px = wrapMod(bx + dx, SOIL_SIZE)
        let ox = px - cx
        if (ox > SOIL_SIZE * 0.5) ox -= SOIL_SIZE
        if (ox < -SOIL_SIZE * 0.5) ox += SOIL_SIZE

        const lx = (ox * cosA + oy * sinA) / rx
        const ly = (-ox * sinA + oy * cosA) / ry
        const angWobble = 1 + 0.12 * Math.cos(3 * (Math.atan2(ly, lx) + phase))
        const d2 = (lx * lx + ly * ly) / (angWobble * angWobble)
        if (d2 >= 2.0) continue

        const dome = (1 - d2 / 2.0) ** 1.15
        const idx = row + px
        hSoil[idx] += amp * dome
        const stoneMask = clamp(dome * 1.25, 0, 1)
        if (stoneMask > pebbleMask[idx]) pebbleMask[idx] = stoneMask
      }
    }
    placed++
  }

  const { hNorm, minN, maxN } = normalizeHeightField(hSoil)
  const hSpan = Math.max(1e-4, maxN - minN)
  const { nx, ny, ao } = computeSoilNormalsAndAO(hNorm, pebbleMask, SOIL_SIZE, 1.48, 0.5)

  const normalBytes = new Uint8Array(n * 4)
  const surfaceBytes = new Uint8Array(n * 4)

  for (let i = 0; i < n; i++) {
    const hn = hNorm[i]
    const peb = pebbleMask[i]
    const mica = mineralFlake[i]
    const grit = gritField[i]
    const microAO = ao[i]

    const ni = i * 4
    normalBytes[ni] = toByte(nx[i] * 0.5 + 0.5)
    normalBytes[ni + 1] = toByte(ny[i] * 0.5 + 0.5)
    normalBytes[ni + 2] = toByte(microAO)
    normalBytes[ni + 3] = toByte((hn - minN) / hSpan)

    const albedoVar = clamp(0.5 + hn * 0.14 + grit * 0.32 + peb * 0.12 - (1 - microAO) * 0.26, 0.14, 0.86)
    const mineralFacet = clamp(Math.max(peb, mica * 0.7), 0, 1)
    const drySoilRough = clamp(0.82 - hn * 0.1 + (1 - microAO) * 0.2, 0.66, 0.96)
    const facetRough = 0.38 + Math.abs(grit) * 1.6
    const roughness = drySoilRough + (facetRough - drySoilRough) * mineralFacet

    const baseSpec = clamp(0.34 + hn * 0.09 - (1 - microAO) * 0.24, 0.16, 0.52)
    const facetSpec = 0.68 + peb * 0.2
    const mineralSpec = clamp(baseSpec + (facetSpec - baseSpec) * mineralFacet, 0.16, 0.88)

    surfaceBytes[ni] = toByte(albedoVar)
    surfaceBytes[ni + 1] = toByte(roughness)
    surfaceBytes[ni + 2] = toByte(mineralSpec)
    surfaceBytes[ni + 3] = toByte(peb)
  }

  return {
    soilNormalMap: configureDetailTexture(normalBytes, SOIL_SIZE),
    soilSurfaceMap: configureDetailTexture(surfaceBytes, SOIL_SIZE)
  }
}

function buildSandNormalTexture(): DataTexture {
  const n = SAND_SIZE * SAND_SIZE
  const hSand = new Float32Array(n)

  for (let y = 0; y < SAND_SIZE; y++) {
    const v = y / SAND_SIZE
    const row = y * SAND_SIZE
    for (let x = 0; x < SAND_SIZE; x++) {
      const u = x / SAND_SIZE
      const idx = row + x

      const wu = u + periodicFbm(u, v, 2, 2, 811) * 0.09
      const wv = v + periodicFbm(u + 0.37, v - 0.23, 2, 2, 823) * 0.09
      const hummocks = periodicFbm(wu, wv, 4, 2, 839) * 0.36 + periodicFbm(wu + 0.29, wv - 0.17, 10, 2, 853) * 0.32
      const grain = periodicValue(u, v, 24, 863) * 0.22 + periodicValue(u, v, 48, 877) * 0.15

      hSand[idx] = hummocks + grain
    }
  }

  // Scatter ~90 tiny smooth rounded shell/quartz grains wrapping across tile borders.
  for (let k = 0; k < 90; k++) {
    const cx = hash1i(k, 881) * SAND_SIZE
    const cy = hash1i(k, 887) * SAND_SIZE
    const radius = 2.0 + hash1i(k, 907) * 2.5
    const amp = 0.14 + hash1i(k, 929) * 0.1
    const rx = radius * (0.8 + hash1i(k, 911) * 0.4)
    const ry = radius * (0.8 + hash1i(k, 919) * 0.4)
    const ang = hash1i(k, 937) * Math.PI
    const cosA = Math.cos(ang)
    const sinA = Math.sin(ang)
    const boxR = Math.ceil(Math.max(rx, ry) * 1.55)

    const bx = Math.floor(cx)
    const by = Math.floor(cy)
    for (let dy = -boxR; dy <= boxR; dy++) {
      const py = wrapMod(by + dy, SAND_SIZE)
      let oy = py - cy
      if (oy > SAND_SIZE * 0.5) oy -= SAND_SIZE
      if (oy < -SAND_SIZE * 0.5) oy += SAND_SIZE
      const row = py * SAND_SIZE

      for (let dx = -boxR; dx <= boxR; dx++) {
        const px = wrapMod(bx + dx, SAND_SIZE)
        let ox = px - cx
        if (ox > SAND_SIZE * 0.5) ox -= SAND_SIZE
        if (ox < -SAND_SIZE * 0.5) ox += SAND_SIZE

        const lx = (ox * cosA + oy * sinA) / rx
        const ly = (-ox * sinA + oy * cosA) / ry
        const d2 = lx * lx + ly * ly
        if (d2 >= 2.0) continue

        const dome = (1 - d2 / 2.0) ** 1.35
        hSand[row + px] += amp * dome
      }
    }
  }

  const { hNorm } = normalizeHeightField(hSand)
  const { nx, ny } = computeMultiTapNormals(hNorm, SAND_SIZE, 0.72, 0.74)
  const bytes = new Uint8Array(n * 4)

  for (let i = 0; i < n; i++) {
    const hn = hNorm[i]
    const crest = clamp(0.5 + hn * 0.14, 0.18, 0.82)
    const rough = clamp(0.68 - hn * 0.06, 0.56, 0.82)

    const ni = i * 4
    bytes[ni] = toByte(nx[i] * 0.5 + 0.5)
    bytes[ni + 1] = toByte(ny[i] * 0.5 + 0.5)
    bytes[ni + 2] = toByte(crest)
    bytes[ni + 3] = toByte(rough)
  }

  return configureDetailTexture(bytes, SAND_SIZE)
}

/** Lazily builds and caches the deterministic mipmapped ground detail textures. */
export function getTerrainDetailTextures(): TerrainDetailTextures {
  if (!cachedTextures) {
    const { soilNormalMap, soilSurfaceMap } = buildSoilTextures()
    const sandNormalMap = buildSandNormalTexture()
    cachedTextures = { soilNormalMap, soilSurfaceMap, sandNormalMap }
  }
  return cachedTextures
}
