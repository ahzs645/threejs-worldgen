// Fast parallel headless Chromium CDP screenshot capture tool for threejs-worldgen examples & thumbnails.
//
// Usage:
//   node scripts/photorealism/capture.mjs --list
//   node scripts/photorealism/capture.mjs --all --round round-001 --concurrency 4
//   node scripts/photorealism/capture.mjs --target city --round round-001
//   node scripts/photorealism/capture.mjs --target "http://localhost:8460/demo/water/vanilla/water.html?preset=storm"
//   node scripts/photorealism/capture.mjs --thumbnails
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { SHOT_CATALOG, resolveTarget } from './catalog.mjs'
import { allocateReviewTimestamp, DEFAULT_STORE_ROOT, reviewPhotoPath, shotFileSlug } from './store.mjs'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const DEFAULT_BASE_URL = 'http://localhost:8460/demo/'

const CHROME_CANDIDATES = () => {
  const home = process.env.HOME || '/home/alice'
  const list = [process.env.CHROME]
  // Playwright Chromium builds
  const pwRoot = join(home, '.cache/ms-playwright')
  if (existsSync(pwRoot)) {
    for (const d of readdirSync(pwRoot).sort().reverse()) {
      list.push(join(pwRoot, d, 'chrome-linux64/chrome'))
      list.push(join(pwRoot, d, 'chrome-linux/chrome'))
    }
  }
  // Puppeteer Chromium builds
  const pupRoot = join(home, '.cache/puppeteer/chrome')
  if (existsSync(pupRoot)) {
    for (const d of readdirSync(pupRoot).sort().reverse()) {
      list.push(join(pupRoot, d, 'chrome-linux64/chrome'))
    }
  }
  list.push('/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium')
  return list.filter(Boolean)
}

export function findWorkingChrome() {
  for (const bin of CHROME_CANDIDATES()) {
    if (!existsSync(bin)) continue
    const check = spawnSync(bin, ['--version'], { stdio: 'pipe', timeout: 4000 })
    if (check.status === 0) return bin
  }
  throw new Error(
    'No runnable Chrome/Chromium binary found (note: system /usr/bin/chromium may fail shared lib checks). Set CHROME=/path/to/chrome.'
  )
}

/**
 * Screenshots the viewport through CDP. Headless Chrome started for WebGPU (`--disable-vulkan-surface`, no display)
 * never composites a WebGPU canvas into `Page.captureScreenshot`: the canvas area comes back black while the canvas
 * itself holds the frame. So with `webgpu`, the largest canvas is read back in the page (`toDataURL` inside a
 * `requestAnimationFrame`), the DOM is captured on a transparent background with that canvas hidden, and the two are
 * layered page background → canvas → DOM. Every headless WebGPU capture must go through here; picking between the
 * CDP image and a readback by file size returns the black CDP image whenever the frame compresses small.
 *
 * `cdp` needs `send(method, params)` and `evalJs(expression, awaitPromise)`. Returns the encoded image as a Buffer.
 * ponytail: only the largest canvas is read back; a page with two WebGPU canvases needs each one layered.
 */
export async function screenshotPage(cdp, { webgpu, format = 'jpeg', quality = 86, width, height }) {
  const clip = { x: 0, y: 0, width, height, scale: 1 }
  const cdpShot = async (fmt) =>
    (await cdp.send('Page.captureScreenshot', { format: fmt, ...(fmt === 'jpeg' ? { quality } : {}), clip })).data
  if (!webgpu) return Buffer.from(await cdpShot(format), 'base64')

  const read = await cdp
    .evalJs(
      `new Promise((resolve) => requestAnimationFrame(() => {
        try {
          const c = [...document.querySelectorAll('canvas')].sort((a, b) => b.width * b.height - a.width * a.height)[0];
          if (!c || !c.width || !c.height) return resolve(false);
          const r = c.getBoundingClientRect();
          const bg = [document.body, document.documentElement].map((e) => e && getComputedStyle(e).backgroundColor)
            .find((v) => v && v !== 'transparent' && v !== 'rgba(0, 0, 0, 0)') ?? '#fff';
          window.__shotLayers__ = { frame: c.toDataURL('image/png'), rect: [r.x, r.y, r.width, r.height], bg };
          window.__shotCanvas__ = c;
          c.dataset.shotVisibility = c.style.visibility;
          c.style.visibility = 'hidden';
          const s = document.createElement('style');
          s.id = '__shot_transparent__';
          s.textContent = 'html, body { background: transparent !important; }';
          document.head.appendChild(s);
          resolve(true);
        } catch { resolve(false); }
      }))`,
      true
    )
    .catch(() => false)
  if (!read) return Buffer.from(await cdpShot(format), 'base64')

  let dom
  try {
    await cdp.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } })
    dom = await cdpShot('png')
  } finally {
    await cdp.send('Emulation.setDefaultBackgroundColorOverride').catch(() => {})
    await cdp
      .evalJs(`(() => {
        document.getElementById('__shot_transparent__')?.remove();
        const c = window.__shotCanvas__;
        if (c) { c.style.visibility = c.dataset.shotVisibility ?? ''; delete c.dataset.shotVisibility; }
        delete window.__shotCanvas__;
      })()`)
      .catch(() => {})
  }
  const mime = format === 'png' ? 'image/png' : 'image/jpeg'
  const merged = await cdp.evalJs(
    `(async () => {
      const { frame, rect, bg } = window.__shotLayers__;
      delete window.__shotLayers__;
      const load = (src) => new Promise((ok, err) => { const i = new Image(); i.onload = () => ok(i); i.onerror = err; i.src = src; });
      const [canvasImg, domImg] = await Promise.all([load(frame), load('data:image/png;base64,${dom}')]);
      const out = document.createElement('canvas');
      out.width = ${width};
      out.height = ${height};
      const ctx = out.getContext('2d');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, out.width, out.height);
      ctx.drawImage(canvasImg, rect[0], rect[1], rect[2], rect[3]);
      ctx.drawImage(domImg, 0, 0, out.width, out.height);
      return out.toDataURL('${mime}', ${quality / 100}).split(',')[1];
    })()`,
    true
  )
  return Buffer.from(merged, 'base64')
}

class ChromeWorker {
  constructor(bin, useWebGpu, viewport) {
    this.bin = bin
    this.useWebGpu = useWebGpu
    this.viewport = viewport
    this.tmp = mkdtempSync(join(tmpdir(), 'wg-shot-'))
    this.profile = join(this.tmp, 'profile')
    this.chrome = null
    this.ws = null
    this.nextId = 0
    this.pending = new Map()
    this.consoleErrors = []
    this.pageErrors = []
    this.network504 = false
    this.crashed = false
  }

  async start() {
    const flags = [
      '--headless=new',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      `--user-data-dir=${this.profile}`,
      '--remote-debugging-port=0',
      '--no-first-run',
      '--no-default-browser-check',
      '--hide-scrollbars',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--ignore-gpu-blocklist',
      '--disable-gpu-sandbox',
      '--enable-features=Vulkan',
      ...(this.useWebGpu ? ['--disable-vulkan-surface', '--enable-unsafe-webgpu'] : []),
      '--use-gl=angle',
      '--use-angle=vulkan',
      '--enable-gpu',
      'about:blank'
    ]
    const spawnEnv = { ...process.env }
    if (this.useWebGpu) delete spawnEnv.DISPLAY
    this.chrome = spawn(this.bin, flags, { stdio: 'ignore', env: spawnEnv })
    const portFile = join(this.profile, 'DevToolsActivePort')
    for (let i = 0; i < 120 && !existsSync(portFile); i++) await sleep(100)
    if (!existsSync(portFile)) throw new Error('Chrome failed to start DevToolsActivePort')
    const port = readFileSync(portFile, 'utf8').split('\n')[0].trim()
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    const pageTarget = targets.find((t) => t.type === 'page')
    if (!pageTarget) throw new Error('No page target in Chrome DevTools')
    this.ws = new WebSocket(pageTarget.webSocketDebuggerUrl)
    await new Promise((res, rej) => {
      this.ws.onopen = res
      this.ws.onerror = rej
    })
    this.ws.onmessage = ({ data }) => {
      const msg = JSON.parse(data)
      if (msg.id) {
        const p = this.pending.get(msg.id)
        if (!p) return
        this.pending.delete(msg.id)
        msg.error ? p.rej(new Error(msg.error.message)) : p.res(msg.result)
        return
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const text =
          msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || 'exception'
        this.pageErrors.push(text.slice(0, 260))
      } else if (msg.method === 'Log.entryAdded') {
        const e = msg.params?.entry
        if (e?.level === 'error' && !String(e.url ?? '').endsWith('/favicon.ico')) {
          if (String(e.text).includes('504')) this.network504 = true
          this.consoleErrors.push(String(e.text).slice(0, 260))
        }
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const text = (msg.params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ')
        this.consoleErrors.push(text.slice(0, 260))
      } else if (msg.method === 'Inspector.targetCrashed') {
        this.crashed = true
      }
    }
    await this.send('Page.enable')
    await this.send('Runtime.enable')
    await this.send('Log.enable')
    await this.send('Emulation.setDeviceMetricsOverride', {
      width: this.viewport.width,
      height: this.viewport.height,
      deviceScaleFactor: 1,
      mobile: false
    })
  }

  send(method, params = {}, timeoutMs = 45_000) {
    const id = ++this.nextId
    return new Promise((res, rej) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) rej(new Error(`CDP timeout: ${method}`))
      }, timeoutMs)
      this.pending.set(id, {
        res: (v) => {
          clearTimeout(timer)
          res(v)
        },
        rej: (e) => {
          clearTimeout(timer)
          rej(e)
        }
      })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async evalJs(expr, awaitPromise = false, timeoutMs = 60_000) {
    const r = await this.send(
      'Runtime.evaluate',
      {
        expression: expr,
        awaitPromise,
        returnByValue: true
      },
      timeoutMs
    )
    if (r?.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'JS eval error')
    }
    return r?.result?.value
  }

  async captureShot(shot, { baseUrl, clean, format, quality, maxWaitMs = 60_000 }) {
    this.consoleErrors = []
    this.pageErrors = []
    this.network504 = false

    const fullUrl = buildShotUrl(shot, baseUrl, clean)
    await this.send('Page.navigate', { url: fullUrl })

    // Wait for canvas > 0 and HUD not ending in '...'
    const start = Date.now()
    let readyInfo = null
    while (Date.now() - start < maxWaitMs) {
      await sleep(250)
      readyInfo = await this.evalJs(`(() => {
        const c = [...document.querySelectorAll('canvas')].sort((a, b) => b.width * b.height - a.width * a.height)[0];
        const hud = document.querySelector('#hud, #status, .hud')?.textContent?.trim() ?? '';
        const errEl = document.body?.textContent?.includes('Failed to initialize') || false;
        return {
          hasCanvas: !!(c && c.width > 0 && c.height > 0),
          w: c?.width ?? 0,
          h: c?.height ?? 0,
          hud: hud.slice(0, 180),
          // #demo-loader is hidden by ?clean, so also wait on the flag it keeps on <body> while it is up.
          hudLoading:
            hud.endsWith('…') ||
            hud.endsWith('...') ||
            hud === 'generating trees…' ||
            'demoLoading' in document.body.dataset,
          hasErrorText: errEl
        };
      })()`).catch(() => null)
      if (this.network504) break
      if (readyInfo?.hasCanvas && !readyInfo.hudLoading) break
    }

    if (this.network504) {
      await this.send('Page.reload', { ignoreCache: true })
      await sleep(1200)
    }

    // Settle initial frames
    const settleFrames = shot.setup?.settleFrames ?? 12
    await this.evalJs(
      `new Promise(res => { let i = 0; const f = () => (++i >= ${settleFrames} ? res(true) : requestAnimationFrame(f)); requestAnimationFrame(f); })`,
      true
    ).catch(() => null)

    if (shot.setup?.waitMs) {
      await sleep(Math.min(shot.setup.waitMs, 12_000))
    }

    // Apply optional custom JS & camera override
    if (shot.setup?.evalJs) {
      await this.evalJs(`(async () => { ${shot.setup.evalJs} })()`, true).catch((err) => {
        this.pageErrors.push(`setup.evalJs: ${err.message}`)
      })
      await sleep(450)
    }
    if (shot.setup?.camera) {
      const cam = JSON.stringify(shot.setup.camera)
      const tgt = shot.setup.target ? JSON.stringify(shot.setup.target) : 'undefined'
      await this.evalJs(`window.__DEMO_SHOT__?.setCamera(${cam}, ${tgt})`).catch(() => null)
    }
    if (clean) {
      await this.evalJs(`
        window.__DEMO_SHOT__?.setChrome(false);
        if (!document.getElementById('shot-clean-inject')) {
          const st = document.createElement('style');
          st.id = 'shot-clean-inject';
          st.textContent = '#hud, #help, #map, #toolbar, #controls-bar, #panel, #ui, #controls, .lil-gui, #leva__root { display: none !important; }';
          document.head.appendChild(st);
        }
      `).catch(() => null)
    }

    // Wait 6 more rendered frames so updated camera/scene renders cleanly
    await this.evalJs(
      `new Promise(res => { let i = 0; const f = () => (++i >= 6 ? res(true) : requestAnimationFrame(f)); requestAnimationFrame(f); })`,
      true
    ).catch(() => null)

    const buf = await screenshotPage(this, { webgpu: this.useWebGpu, format, quality, ...this.viewport })

    // Non-blank sanity check via canvas sampling if possible + minimum byte size
    const pixelStats = await this.evalJs(`(() => {
      const c = [...document.querySelectorAll('canvas')].sort((a, b) => b.width * b.height - a.width * a.height)[0];
      if (!c) return { ok: false, reason: 'no canvas' };
      return { ok: true, w: c.width, h: c.height };
    })()`).catch(() => ({ ok: true }))

    const nonBlank = buf.length > 6500 && Boolean(pixelStats?.ok)
    return {
      ok: nonBlank,
      bytes: buf.length,
      buffer: buf,
      url: fullUrl,
      canvas: readyInfo ? `${readyInfo.w}x${readyInfo.h}` : 'unknown',
      consoleErrors: [...this.consoleErrors],
      pageErrors: [...this.pageErrors]
    }
  }

  async stop() {
    try {
      this.ws?.close()
    } catch {}
    try {
      this.chrome?.kill('SIGKILL')
    } catch {}
    rmSync(this.tmp, { recursive: true, force: true })
  }
}

function buildShotUrl(shot, baseUrl, clean) {
  const [pathAndQuery, hashPart] = shot.url.split('#')
  const [page, query = ''] = pathAndQuery.split('?')
  const params = new URLSearchParams(query)
  if (shot.renderer === 'webgl' && !params.has('webgl')) params.set('webgl', '')
  if (clean && !params.has('clean')) params.set('clean', '')
  const qs = params.toString().replace(/=(?=&|$)/g, '') // keeps bare boolean flags like `?webgl&clean`
  return `${baseUrl.replace(/\/?$/, '/')}${page}${qs ? `?${qs}` : ''}${hashPart ? `#${hashPart}` : ''}`
}

async function runPool(shots, { concurrency, useWebGpu, viewport, baseUrl, clean, format, quality, onCaptured }) {
  if (shots.length === 0) return []
  const chromeBin = findWorkingChrome()
  const count = Math.min(concurrency, shots.length)
  const queue = [...shots]
  const results = []

  const workerFn = async () => {
    let worker = new ChromeWorker(chromeBin, useWebGpu, viewport)
    await worker.start()
    let shotsOnWorker = 0
    try {
      while (queue.length > 0) {
        if (worker.crashed || (useWebGpu && shotsOnWorker > 0)) {
          await worker.stop()
          worker = new ChromeWorker(chromeBin, useWebGpu, viewport)
          await worker.start()
          shotsOnWorker = 0
        }
        const shot = queue.shift()
        if (!shot) break
        shotsOnWorker++
        const t0 = Date.now()
        let res = null
        try {
          res = await worker.captureShot(shot, { baseUrl, clean, format, quality })
          if (!res.ok) {
            // Restart worker with a fresh profile if page seems stuck/blank, then retry once
            await worker.stop()
            worker = new ChromeWorker(chromeBin, useWebGpu, viewport)
            await worker.start()
            await sleep(500)
            res = await worker.captureShot(shot, { baseUrl, clean, format, quality })
          }
        } catch (err) {
          // Recover cleanly from crashed/detached tab and retry once
          try {
            await worker.stop()
            worker = new ChromeWorker(chromeBin, useWebGpu, viewport)
            await worker.start()
            res = await worker.captureShot(shot, { baseUrl, clean, format, quality })
          } catch (retryErr) {
            res = {
              ok: false,
              bytes: 0,
              buffer: null,
              url: buildShotUrl(shot, baseUrl, clean),
              consoleErrors: [...worker.consoleErrors],
              pageErrors: [...worker.pageErrors, retryErr.message || err.message]
            }
          }
        }
        const elapsedMs = Date.now() - t0
        const record = await onCaptured(shot, res, elapsedMs)
        results.push(record)
      }
    } finally {
      await worker.stop()
    }
  }

  await Promise.all(Array.from({ length: count }, () => workerFn()))
  return results
}

export async function captureShots({
  shots,
  roundId = 'round-001',
  baseUrl = DEFAULT_BASE_URL,
  storeRoot = DEFAULT_STORE_ROOT,
  concurrency = 4,
  forceWebGpu = false,
  clean = true,
  merge = false,
  outDir = null,
  width = 1280,
  height = 720,
  format = 'jpeg',
  quality = 86
}) {
  const effectiveShots = forceWebGpu ? shots.map((s) => ({ ...s, renderer: 'webgpu' })) : shots
  const webglShots = effectiveShots.filter((s) => s.renderer !== 'webgpu')
  const webgpuShots = effectiveShots.filter((s) => s.renderer === 'webgpu')
  const ext = format === 'png' ? 'png' : 'jpg'

  const saveResult = async (shot, res, elapsedMs) => {
    const slug = shotFileSlug(shot.shotId, shot.pkg)
    let reviewTimestamp = null
    let photo = null
    let outPath = shot.outPath ?? null
    if (!outPath) {
      if (outDir) {
        outPath = join(outDir, `${shot.pkg}__${slug}.${ext}`)
      } else if (res.ok) {
        reviewTimestamp = allocateReviewTimestamp(storeRoot, shot.pkg)
        photo = `review-${reviewTimestamp}-photo.${ext}`
        outPath =
          ext === 'jpg' ? reviewPhotoPath(storeRoot, shot.pkg, reviewTimestamp) : join(storeRoot, shot.pkg, photo)
      } else {
        outPath = join(storeRoot, 'runs', roundId, 'failed', `${shot.pkg}__${slug}.${ext}`)
      }
    }
    mkdirSync(dirname(outPath), { recursive: true })
    if (res.buffer) writeFileSync(outPath, res.buffer)
    const status = res.ok ? 'OK' : 'FAIL'
    console.log(
      `[${status}] ${shot.shotId} (${shot.renderer}) ${(res.bytes / 1024).toFixed(0)} KB in ${(elapsedMs / 1000).toFixed(1)}s` +
        (res.pageErrors.length || res.consoleErrors.length
          ? ` errors=${res.pageErrors.length + res.consoleErrors.length}`
          : '')
    )
    return {
      shotId: shot.shotId,
      pkg: shot.pkg,
      scene: shot.scene,
      url: shot.url,
      fullUrl: res.url,
      kind: shot.kind,
      subject: shot.subject,
      sourceFiles: shot.sourceFiles,
      renderer: shot.renderer,
      reviewTimestamp,
      photo: res.buffer ? photo : null,
      imagePath: res.buffer ? outPath : null,
      ok: res.ok,
      bytes: res.bytes,
      elapsedMs,
      canvas: res.canvas,
      consoleErrors: res.consoleErrors,
      pageErrors: res.pageErrors
    }
  }

  const allResults = []
  if (webglShots.length > 0) {
    const r = await runPool(webglShots, {
      concurrency,
      useWebGpu: false,
      viewport: { width, height },
      baseUrl,
      clean,
      format,
      quality,
      onCaptured: saveResult
    })
    allResults.push(...r)
  }
  if (webgpuShots.length > 0) {
    const r = await runPool(webgpuShots, {
      concurrency: Math.min(2, concurrency),
      useWebGpu: true,
      viewport: { width, height },
      baseUrl,
      clean,
      format,
      quality,
      onCaptured: saveResult
    })
    allResults.push(...r)
  }

  const runManifestPath = join(storeRoot, 'runs', roundId, 'capture-manifest.json')
  mkdirSync(dirname(runManifestPath), { recursive: true })
  let finalResults = allResults
  if (merge && existsSync(runManifestPath)) {
    try {
      const prev = JSON.parse(readFileSync(runManifestPath, 'utf8'))
      const byId = new Map((prev.shots ?? []).map((s) => [s.shotId, s]))
      for (const r of allResults) byId.set(r.shotId, r)
      finalResults = [...byId.values()]
    } catch {}
  }
  const manifest = {
    roundId,
    capturedAt: new Date().toISOString(),
    baseUrl,
    total: finalResults.length,
    succeeded: finalResults.filter((r) => r.ok).length,
    failed: finalResults.filter((r) => !r.ok).length,
    shots: finalResults
  }
  writeFileSync(runManifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  return { manifest, manifestPath: runManifestPath }
}

function allDemoThumbnailJobs() {
  const wfcDir = join(ROOT, 'landing/media/wave-function-collapse')
  const byId = new Map(SHOT_CATALOG.map((s) => [s.shotId, s]))
  const thumb = (id, relPath, overrides = {}) => ({
    ...byId.get(id),
    shotId: `thumb/${relPath}`,
    outPath: join(ROOT, relPath),
    ...overrides
  })
  return [
    thumb('grass/fg-meadow-hero', 'media/hero.jpg'),
    thumb('grass/fg-corn-overview', 'landing/media/corn/thumb.jpg'),
    thumb('heightfield/env-valley-overview', 'landing/media/heightfield/thumb.jpg'),
    thumb('biomes/env-coast', 'landing/media/biomes/thumb.jpg'),
    thumb('water/env-coast-breeze', 'landing/media/water/thumb.jpg'),
    thumb('scatter/env-mixed-forest', 'landing/media/scatter/thumb.jpg'),
    thumb('sky/env-ground-day', 'landing/media/sky/thumb.jpg'),
    thumb('city/env-town-aerial', 'landing/media/city/thumb.jpg'),
    thumb('props/fg-street-junction', 'landing/media/props/thumb.jpg'),
    thumb('vehicles/fg-gallery-cars', 'landing/media/vehicles/thumb.jpg'),
    thumb('weathering/env-plane-rain-storm', 'landing/media/weathering/thumb.jpg'),
    thumb('fauna/fg-fish-gallery', 'landing/media/fauna/thumb.jpg'),
    thumb('wave-function-collapse/fg-socket-lshape', 'landing/media/wave-function-collapse/hero.jpg'),
    thumb('wave-function-collapse/fg-socket-lshape', 'landing/media/wave-function-collapse/thumb.jpg'),
    thumb('wave-function-collapse/fg-socket-courtyard', 'landing/media/wave-function-collapse/courtyard.jpg'),
    {
      shotId: 'thumb/wave-function-collapse/r3f.jpg',
      pkg: 'wave-function-collapse',
      scene: 'wave-function-collapse/react/wfc-r3f.html',
      url: 'wave-function-collapse/react/wfc-r3f.html',
      kind: 'foreground',
      subject: 'WFC R3F demo',
      renderer: 'webgl',
      sourceFiles: [],
      setup: { waitMs: 2000, settleFrames: 14 },
      outPath: join(wfcDir, 'r3f.jpg')
    },
    thumb('wave-function-collapse/fg-volume-courtyard', 'landing/media/wave-function-collapse/volume-hero.jpg'),
    thumb('wave-function-collapse/fg-volume-courtyard', 'landing/media/wave-function-collapse/volume-thumb.jpg'),
    thumb('wave-function-collapse/fg-volume-stepped', 'landing/media/wave-function-collapse/stepped.jpg'),
    thumb('wave-function-collapse/fg-volume-r3f', 'landing/media/wave-function-collapse/volume-r3f.jpg'),
    thumb('wave-function-collapse/fg-grammar-building', 'landing/media/wave-function-collapse/grammar-thumb.jpg'),
    thumb('particles/fg-bonfire-hero', 'landing/media/particles/thumb.jpg'),
    thumb('particles/fg-mpm-jelly', 'landing/media/particles/mpm-thumb.jpg'),
    thumb('particles/fg-mpm-snow-footprints', 'landing/media/particles/mpm-snow-thumb.jpg'),
    thumb('particles/fg-mpm-water-rain-puddles', 'landing/media/particles/mpm-water-thumb.jpg'),
    thumb('particles/fg-mpm-lava-day', 'landing/media/particles/mpm-lava-thumb.jpg'),
    thumb('worldgen/env-world-coastal', 'landing/media/worldgen/thumb.jpg'),
    thumb('worldgen/fg-asset-gallery', 'landing/media/worldgen/gallery-thumb.jpg')
  ]
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const flag = (name, def = null) => {
    const idx = args.indexOf(`--${name}`)
    return idx !== -1 ? args[idx + 1] : def
  }
  const has = (name) => args.includes(`--${name}`)

  if (has('list')) {
    console.log(
      JSON.stringify(
        {
          total: SHOT_CATALOG.length,
          shots: SHOT_CATALOG.map((s) => ({ shotId: s.shotId, kind: s.kind, renderer: s.renderer, url: s.url }))
        },
        null,
        2
      )
    )
    process.exit(0)
  }

  let shots
  let format = flag('format', 'jpeg')
  let quality = Number(flag('quality', '86'))
  const roundId = flag('round', has('thumbnails') ? 'thumbnails' : 'round-001')

  if (has('thumbnails')) {
    shots = allDemoThumbnailJobs()
    format = 'jpeg'
    quality = 82
  } else {
    const target = has('all') ? 'all' : flag('target', 'all')
    shots = resolveTarget(target).shots
  }
  const filter = flag('filter')
  if (filter) {
    const rx = new RegExp(filter, 'i')
    shots = shots.filter((s) => rx.test(s.shotId) || rx.test(s.url) || rx.test(s.pkg))
  }

  const res = await captureShots({
    shots,
    roundId,
    baseUrl: flag('base-url', DEFAULT_BASE_URL),
    concurrency: Number(flag('concurrency', '4')),
    forceWebGpu: has('webgpu-all'),
    merge: Boolean(filter) || has('merge'),
    outDir: flag('out-dir', null),
    clean: !has('with-hud'),
    width: Number(flag('width', '1280')),
    height: Number(flag('height', '720')),
    format,
    quality
  })
  console.log(`capture complete: ${res.manifest.succeeded}/${res.manifest.total} succeeded -> ${res.manifestPath}`)
  process.exit(res.manifest.failed > 0 ? 1 : 0)
}
