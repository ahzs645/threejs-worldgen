#!/usr/bin/env node
/**
 * Headless three.js GLTFLoader verifier for per-asset GLB exports (ticket 39).
 *
 * Loads every GLB listed in `<manifest>` (default: `scripts/blender/assets/glb/manifest.json`)
 * with three.js `GLTFLoader`, verifies:
 *   1. File exists and byte size matches manifest.
 *   2. GLB parses cleanly with `GLTFLoader` (including `EXT_texture_webp` external textures).
 *   3. Every external texture exists on disk, has a valid WebP/PNG/JPEG header, and fits its
 *      category resolution cap (`<= 1024px` props/vehicles/etc., `<= 2048px` buildings/modules/roads/RVs).
 *   4. Three.js `Box3().setFromObject(gltf.scene)` matches `entry.bounds.{min,max}` within 1 mm.
 *   5. Asset is grounded (`Math.abs(box.min.y) <= 1 mm`, origin on the ground).
 *   6. Rendered triangle count matches `entry.triangles`.
 *   7. Every `buildingTypes` module slot and clutter reference resolves to an exported asset.
 *   8. Zero orphan files in `textures/` and zero embedded image buffers inside GLBs.
 *
 * Usage:
 *   node --conditions=worldgen-source scripts/blender/check_glb.ts [path/to/manifest.json]
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, normalize, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { Box3, DataTexture, LoadingManager, type Mesh, RGBAFormat, UnsignedByteType } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'

if (typeof (globalThis as Record<string, unknown>).self === 'undefined') {
  ;(globalThis as Record<string, unknown>).self = globalThis
}

interface AssetEntry {
  id: string
  name: string
  category: string
  subcategory?: string
  file: string
  fileSize: number
  bounds: { min: [number, number, number]; max: [number, number, number]; size: [number, number, number] }
  triangles: number
  uniqueTriangles: number
  instances: number
  meshes: number
  materials: string[]
  textures: string[]
  maxTextureDim: number
  sourceScript: string
  seed: number
  groundOffsetY: number
  cellOffsetY?: number
  overBudget?: string[]
}

interface BuildingTypeEntry {
  name: string
  buildingAsset: string
  modules: Record<string, string | null>
  clutter: string[]
}

interface Manifest {
  name: string
  version: number
  seed: number
  textureBudget: {
    format: string
    externalizedDir: string
    maxDimByCategory: Record<string, number>
    uniqueTextures: number
    totalTextureBytes: number
  }
  totals: {
    assetCount: number
    totalGlbBytes: number
    totalTextureBytes: number
    totalBytes: number
  }
  buildingTypes: Record<string, BuildingTypeEntry>
  assets: AssetEntry[]
}

interface ImageDims {
  width: number
  height: number
  format: 'webp' | 'png' | 'jpeg'
}

/** Parse pixel dimensions directly from WebP (VP8 / VP8L / VP8X), PNG, or JPEG file bytes. */
function parseImageHeader(buf: Buffer, filePath: string): ImageDims {
  if (
    buf.length >= 30 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    const chunk = buf.toString('ascii', 12, 16)
    if (chunk === 'VP8X' && buf.length >= 30) {
      const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16))
      const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16))
      return { width: w, height: h, format: 'webp' }
    }
    if (chunk === 'VP8 ' && buf.length >= 30) {
      const w = buf.readUInt16LE(26) & 0x3fff
      const h = buf.readUInt16LE(28) & 0x3fff
      return { width: w, height: h, format: 'webp' }
    }
    if (chunk === 'VP8L' && buf.length >= 25) {
      const bits = buf.readUInt32LE(21)
      const w = (bits & 0x3fff) + 1
      const h = ((bits >> 14) & 0x3fff) + 1
      return { width: w, height: h, format: 'webp' }
    }
    throw new Error(`Unsupported WebP chunk ${chunk} in ${filePath}`)
  }

  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), format: 'png' }
  }

  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i++
        continue
      }
      const marker = buf[i + 1]
      const len = buf.readUInt16BE(i + 2)
      if (marker >= 0xc0 && marker <= 0xc3 && i + 9 < buf.length) {
        return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5), format: 'jpeg' }
      }
      i += 2 + len
    }
  }

  throw new Error(`Unrecognized image header for ${filePath}`)
}

/** Verify GLB JSON chunk has zero embedded image bufferViews. */
function checkNoEmbeddedImages(buf: Buffer, label: string): void {
  const jLen = buf.readUInt32LE(12)
  const gltf = JSON.parse(buf.subarray(20, 20 + jLen).toString('utf8')) as {
    images?: Array<{ bufferView?: number; uri?: string }>
  }
  for (const [idx, im] of (gltf.images ?? []).entries()) {
    if (im.bufferView !== undefined) {
      throw new Error(`${label}: image[${idx}] is still embedded in a bufferView (should be externalized)`)
    }
    if (!im.uri) {
      throw new Error(`${label}: image[${idx}] has no external URI`)
    }
  }
}

function countSceneTriangles(root: { traverse: (cb: (o: unknown) => void) => void }): {
  meshes: number
  triangles: number
} {
  let meshes = 0
  let triangles = 0
  root.traverse((obj) => {
    const m = obj as Mesh
    if (!m.isMesh || !m.geometry) return
    meshes++
    const geom = m.geometry
    if (geom.index) {
      triangles += Math.floor(geom.index.count / 3)
    } else if (geom.attributes.position) {
      triangles += Math.floor(geom.attributes.position.count / 3)
    }
  })
  return { meshes, triangles }
}

async function main() {
  const here = dirname(fileURLToPath(import.meta.url))
  const manifestPath = resolve(process.argv[2] ?? join(here, 'assets', 'glb', 'manifest.json'))
  const baseDir = dirname(manifestPath)

  if (!existsSync(manifestPath)) {
    console.error(`check_glb: manifest not found: ${manifestPath}`)
    process.exit(1)
  }

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest
  const byId = new Map(manifest.assets.map((a) => [a.id, a]))

  const texHeaderCache = new Map<string, ImageDims>()
  const referencedTexFiles = new Set<string>()
  const errors: string[] = []
  let maxBoundsErr = 0
  let maxGroundErr = 0
  let totalTris = 0

  // Verify buildingTypes references first
  const requiredSlots = [
    'ground',
    'garage',
    'entrance',
    'wall',
    'wall_alt',
    'feature',
    'attic',
    'corner',
    'cornice',
    'roof',
    'roof_corner',
    'landmark'
  ]
  for (const [slug, bt] of Object.entries(manifest.buildingTypes)) {
    if (!byId.has(bt.buildingAsset)) {
      errors.push(`buildingTypes.${slug}: missing buildingAsset ${bt.buildingAsset}`)
    }
    for (const slot of requiredSlots) {
      if (!(slot in bt.modules)) {
        errors.push(`buildingTypes.${slug}: missing slot key "${slot}"`)
        continue
      }
      const ref = bt.modules[slot]
      if (ref !== null && !byId.has(ref)) {
        errors.push(`buildingTypes.${slug}.modules.${slot}: unknown asset id "${ref}"`)
      }
    }
    for (const cid of bt.clutter) {
      if (!byId.has(cid)) {
        errors.push(`buildingTypes.${slug}.clutter: unknown asset id "${cid}"`)
      }
    }
  }

  // Headless Node LoadingManager texture handler that validates real WebP/PNG/JPG files on disk
  let activeAssetId = ''
  let activeTexCap = 2048
  const loadedTexPaths = new Set<string>()

  const manager = new LoadingManager()
  manager.addHandler(/\.(webp|png|jpe?g)$/i, {
    load(
      url: string,
      onLoad?: (tex: DataTexture) => void,
      _onProgress?: unknown,
      onError?: (err: unknown) => void
    ) {
      try {
        const cleanPath = normalize(url.startsWith('file://') ? fileURLToPath(url) : url)
        if (!existsSync(cleanPath)) {
          throw new Error(`missing texture file ${cleanPath}`)
        }
        let dims = texHeaderCache.get(cleanPath)
        if (!dims) {
          const raw = readFileSync(cleanPath)
          if (raw.length === 0) throw new Error(`empty texture file ${cleanPath}`)
          dims = parseImageHeader(raw, cleanPath)
          texHeaderCache.set(cleanPath, dims)
        }
        const relTex = relative(baseDir, cleanPath).replaceAll('\\', '/')
        referencedTexFiles.add(relTex)
        loadedTexPaths.add(relTex)
        if (Math.max(dims.width, dims.height) > activeTexCap) {
          errors.push(
            `${activeAssetId}: texture ${relTex} is ${dims.width}x${dims.height} (> cap ${activeTexCap}px)`
          )
        }
        const tex = new DataTexture(new Uint8Array(4), 1, 1, RGBAFormat, UnsignedByteType)
        tex.userData = { file: relTex, width: dims.width, height: dims.height, format: dims.format }
        tex.needsUpdate = true
        if (onLoad) onLoad(tex)
        return tex
      } catch (err) {
        if (onError) onError(err)
        else throw err
        return new DataTexture(new Uint8Array(4), 1, 1, RGBAFormat, UnsignedByteType)
      }
    }
  } as unknown as Parameters<LoadingManager['addHandler']>[1])

  const loader = new GLTFLoader(manager)

  for (const entry of manifest.assets) {
    const glbPath = join(baseDir, entry.file)
    if (!existsSync(glbPath)) {
      errors.push(`${entry.id}: missing GLB file ${entry.file}`)
      continue
    }

    const diskSize = statSync(glbPath).size
    if (diskSize !== entry.fileSize) {
      errors.push(`${entry.id}: fileSize mismatch (manifest=${entry.fileSize}, disk=${diskSize})`)
    }

    const rawBuf = readFileSync(glbPath)
    try {
      checkNoEmbeddedImages(rawBuf, entry.id)
    } catch (e) {
      errors.push(String(e))
    }

    const ab = rawBuf.buffer.slice(rawBuf.byteOffset, rawBuf.byteOffset + rawBuf.byteLength)
    const resourcePath = `${dirname(glbPath)}/`

    activeAssetId = entry.id
    activeTexCap = manifest.textureBudget.maxDimByCategory[entry.category] ?? 1024
    loadedTexPaths.clear()

    try {
      const gltf = await loader.parseAsync(ab, resourcePath)
      gltf.scene.updateMatrixWorld(true)

      const { meshes, triangles } = countSceneTriangles(gltf.scene)
      if (meshes === 0 || triangles === 0) {
        errors.push(`${entry.id}: loaded 0 meshes/triangles`)
        continue
      }
      totalTris += triangles
      if (triangles !== entry.triangles) {
        errors.push(`${entry.id}: triangle count mismatch (manifest=${entry.triangles}, GLTFLoader=${triangles})`)
      }

      const box = new Box3().setFromObject(gltf.scene)
      const gotMin = [box.min.x, box.min.y, box.min.z]
      const gotMax = [box.max.x, box.max.y, box.max.z]
      const tol = 1e-3

      for (let axis = 0; axis < 3; axis++) {
        const dMin = Math.abs(gotMin[axis] - entry.bounds.min[axis])
        const dMax = Math.abs(gotMax[axis] - entry.bounds.max[axis])
        maxBoundsErr = Math.max(maxBoundsErr, dMin, dMax)
        if (dMin > tol || dMax > tol) {
          errors.push(
            `${entry.id}: bounds mismatch on axis ${axis} (manifest=[${entry.bounds.min[axis]}, ${entry.bounds.max[axis]}], ` +
              `GLTFLoader=[${gotMin[axis].toFixed(5)}, ${gotMax[axis].toFixed(5)}])`
          )
        }
      }

      const groundErr = Math.abs(box.min.y)
      maxGroundErr = Math.max(maxGroundErr, groundErr)
      if (groundErr > tol) {
        errors.push(`${entry.id}: not grounded on Y=0 (box.min.y=${box.min.y.toFixed(5)})`)
      }

      // Check that every texture listed in manifest was actually resolved by GLTFLoader
      for (const expectedTex of entry.textures) {
        if (!loadedTexPaths.has(expectedTex)) {
          errors.push(`${entry.id}: manifest texture ${expectedTex} was not loaded by GLTFLoader`)
        }
      }
    } catch (err) {
      errors.push(`${entry.id}: GLTFLoader failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  // Check for orphan textures on disk
  const texDir = join(baseDir, manifest.textureBudget.externalizedDir)
  if (existsSync(texDir)) {
    const onDisk = readdirSync(texDir).filter((f) => /\.(webp|png|jpe?g)$/i.test(f))
    for (const f of onDisk) {
      const rel = `${manifest.textureBudget.externalizedDir}/${f}`
      if (!referencedTexFiles.has(rel)) {
        errors.push(`orphan texture on disk not referenced by any GLB: ${rel}`)
      }
    }
  }

  console.log(
    `check_glb: checked ${manifest.assets.length} GLBs (${Object.keys(manifest.buildingTypes).length} building types, ` +
      `${totalTris.toLocaleString()} total rendered tris, ${referencedTexFiles.size} unique verified textures)`
  )
  console.log(
    `check_glb: max bounds error = ${maxBoundsErr.toExponential(2)} m, max ground-origin error = ${maxGroundErr.toExponential(2)} m`
  )

  if (errors.length > 0) {
    console.error(`check_glb: FAILED with ${errors.length} error(s):`)
    for (const err of errors.slice(0, 40)) console.error(`  - ${err}`)
    if (errors.length > 40) console.error(`  ... and ${errors.length - 40} more`)
    process.exit(1)
  }

  console.log('check_glb: PASS (all GLBs load cleanly in three.js GLTFLoader, bounds & textures verified)')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
