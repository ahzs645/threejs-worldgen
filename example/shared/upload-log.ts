import * as THREE from 'three/webgpu'

/**
 * Debug hook, opt-in with `?texlog` (common 107): logs every GPU upload per frame. Texture uploads are keyed by
 * texture (name, size, bytes and the code that last set `needsUpdate`), attribute and uniform uploads are summed.
 * `window.__UPLOADS__.start()` resets the counters and `.report()` returns per-frame averages since then (also printed
 * with `console.table`). Bytes are what reached `GPUQueue.writeTexture`/`writeBuffer` (WebGPU) or `tex(Sub)Image*`/
 * `buffer(Sub)Data` (WebGL2) inside three's backend update call. No-op without the flag.
 */
export function installUploadLog(getRenderer: () => THREE.WebGPURenderer | null | undefined): void {
  if (typeof window === 'undefined' || !new URLSearchParams(location.search).has('texlog')) return
  if ((window as { __UPLOADS__?: unknown }).__UPLOADS__) return

  const callers = new WeakMap<THREE.Texture, string>()
  const setter = Object.getOwnPropertyDescriptor(THREE.Texture.prototype, 'needsUpdate')?.set
  if (!setter) return
  Object.defineProperty(THREE.Texture.prototype, 'needsUpdate', {
    configurable: true,
    set(this: THREE.Texture, value: boolean) {
      setter.call(this, value)
      if (value) callers.set(this, caller(new Error().stack ?? ''))
    }
  })

  type Row = { name: string; size: string; uploads: number; bytes: number; caller: string }
  let rows = new Map<object, Row>()
  let other = { attributes: 0, attributeBytes: 0, uniformBytes: 0, unattributedBytes: 0 }
  let frames = 0
  let bytesInto: ((n: number) => void) | null = null
  const count = (n: number) => (bytesInto ? bytesInto(n) : (other.unattributedBytes += n))

  // Raw byte counters, attributed to whichever three update call is running.
  const wrapBytes = (proto: object | undefined, name: string, bytes: (a: unknown[]) => number) => {
    const p = proto as Methods | undefined
    const fn = p?.[name]
    if (!p || !fn) return
    p[name] = function (this: unknown, ...a: unknown[]) {
      count(bytes(a))
      return fn.apply(this, a)
    }
  }
  const len = (d: unknown) => (d as ArrayBufferView | undefined)?.byteLength ?? 0
  const G = globalThis as { GPUQueue?: { prototype: object }; WebGL2RenderingContext?: { prototype: object } }
  wrapBytes(G.GPUQueue?.prototype, 'writeTexture', (a) => len(a[1]))
  wrapBytes(G.GPUQueue?.prototype, 'writeBuffer', (a) =>
    a[4] != null ? (a[4] as number) * ((a[2] as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1) : len(a[2])
  )
  const gl = G.WebGL2RenderingContext?.prototype
  wrapBytes(gl, 'texImage2D', (a) => len(a.length === 6 ? a[5] : a[8]))
  wrapBytes(gl, 'texSubImage2D', (a) => len(a.length === 7 ? a[6] : a[8]))
  wrapBytes(gl, 'texImage3D', (a) => len(a[9]))
  wrapBytes(gl, 'texSubImage3D', (a) => len(a[10]))
  wrapBytes(gl, 'bufferData', (a) => (typeof a[1] === 'number' ? 0 : len(a[1])))
  wrapBytes(gl, 'bufferSubData', (a) => len(a[2]))

  let hooked: object | null = null
  const hook = (backend: Methods) => {
    const around = (name: string, into: (target: unknown) => (n: number) => void) => {
      const fn = backend[name]
      backend[name] = function (this: unknown, ...a: unknown[]) {
        const prev = bytesInto
        bytesInto = into(a[0])
        try {
          return fn.apply(this, a)
        } finally {
          bytesInto = prev
        }
      }
    }
    around('updateTexture', (target) => {
      const t = target as THREE.Texture
      let row = rows.get(t)
      if (!row) {
        const img = t.image as { width?: number; height?: number; depth?: number } | undefined
        const size = `${img?.width ?? '?'}×${img?.height ?? '?'}${img?.depth ? `×${img.depth}` : ''}`
        const name = t.name || `${t.constructor.name}#${t.id}`
        row = { name, size, uploads: 0, bytes: 0, caller: callers.get(t) ?? '(version bump)' }
        rows.set(t, row)
      }
      row.uploads++
      row.caller = callers.get(t) ?? row.caller
      const r = row
      return (n) => (r.bytes += n)
    })
    around('updateAttribute', () => {
      other.attributes++
      return (n) => (other.attributeBytes += n)
    })
    around('updateBinding', () => (n) => (other.uniformBytes += n))
    around('updateBindings', () => (n) => (other.uniformBytes += n))
  }

  const tick = () => {
    frames++
    const backend = getRenderer()?.backend as unknown as Methods | undefined
    if (backend && backend !== hooked) {
      hook(backend)
      hooked = backend
    }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)

  const api = {
    start() {
      rows = new Map()
      other = { attributes: 0, attributeBytes: 0, uniformBytes: 0, unattributedBytes: 0 }
      frames = 0
    },
    report() {
      const f = Math.max(1, frames)
      const textures = [...rows.values()]
        .map((r) => ({ ...r, perFrame: +(r.uploads / f).toFixed(2), kbPerFrame: +(r.bytes / f / 1024).toFixed(1) }))
        .sort((a, b) => b.kbPerFrame - a.kbPerFrame || b.perFrame - a.perFrame)
      const kb = (n: number) => +(n / f / 1024).toFixed(1)
      const textureKB = kb(textures.reduce((s, r) => s + r.bytes, 0))
      const summary = {
        frames,
        textureKB,
        attributeKB: kb(other.attributeBytes),
        attributesPerFrame: +(other.attributes / f).toFixed(1),
        uniformKB: kb(other.uniformBytes),
        unattributedKB: kb(other.unattributedBytes)
      }
      console.table(textures)
      console.log('uploads per frame', summary)
      return { summary, textures }
    }
  }
  Object.assign(window, { __UPLOADS__: api })
}

type Methods = Record<string, (...a: unknown[]) => unknown>

/**
 * The first two stack frames outside three and this file, e.g. `uploadFft water/src/material.ts:502 < Ocean.update
 * water/src/ocean.ts:354` (served line numbers: a dev server's transpiled TypeScript drifts from the source's).
 */
function caller(stack: string): string {
  const frames = stack
    .split('\n')
    .slice(1)
    .map((l) => l.match(/at (?:(\S+) \()?.*\/(?:packages|example)\/([^?:)\s]+)[^:]*:(\d+)/))
    .filter((m): m is RegExpMatchArray => !!m && !m[2].includes('upload-log'))
    .slice(0, 2)
    .map((m) => `${m[1] ? `${m[1]} ` : ''}${m[2]}:${m[3]}`)
  return frames.join(' < ') || '(three)'
}
