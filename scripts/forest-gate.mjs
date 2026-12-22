#!/usr/bin/env node
// Forest perf and shot gate (common 110). Opens the forest reference views (ground, treetop, 500 m, 5 km, 30 km,
// orbit) and the four gallery views (common 127) on WebGPU and `?webgl`, in the vanilla and R3F page, and records per
// view: fps (60 Hz-capped rAF), main-thread ms/frame (CDP TaskDuration), GPU upload KB/frame (hooked
// writeBuffer/writeTexture, bufferData/texImage), the Chrome GPU process's memory (nvidia-smi) and every console error,
// exception and GPU validation error. Saves a shot per view.
// Needs a GPU, so it is not part of `npm test`.
//
//   npm run gate:forest -- [--base http://host:port/demo/] [--shots DIR] [--only text] [--backend webgpu|webgl]
//                          [--enforce] [--record [--runs N]] [--no-lock] [--lock-wait S]
//
// Exits 1 when a page fails to load, a view logs an error the baseline's `knownErrors` for its page and backend does
// not list, or a metric that is over its budget is also worse than the view's entry in
// scripts/forest-gate.baseline.json by more than TOLERANCE (after one re-measure that keeps each metric's better value,
// for load bursts from other processes; while the machine's 1-minute load is at or above its core count, regressions
// are only reported). The absolute budgets (60/30 fps, 1/2 ms main thread, 256 KB upload, 290/110 MB GPU) are reported
// for every view but only fail with --enforce, since most pages are under them today (common 106).
//
// --record writes the run's numbers and errors as the baseline, merged per view (so --only records just those). It
// loads every page --runs N times (default 2, one pass after the other) and keeps per view the better fps and the worse
// main thread, upload and GPU memory: the gallery reads about 460 or 800 KB of upload per frame from one measurement to
// the next on the same commit, and a baseline from the low reading fails the next high one (common 143). A pass measured
// while the 1-minute load was at or above the core count is not recorded; a view with no other pass keeps its previous
// entry (or stays absent), gets a `skip` line, and is named in the closing summary. The run then exits 75 (retry later:
// re-record those views with --only once the machine is quiet), unless a view failed (1).
//
// Without --base it starts its own Vite dev server. It takes the shared GPU lock (flock on $GPU_LOCK, default
// ~/.cache/threejs-worldgen-coord/gpu.lock) unless --no-lock, waiting up to --lock-wait S or $GPU_LOCK_WAIT seconds
// (default 900). A lock still busy after the wait exits 75 (EX_TEMPFAIL: retry later) with
// `forest-gate: GPU lock busy for N s`, so it never reads as a failed gate (1). One Chrome at a time, ~5 minutes a pass.
//
// A page load that Chrome aborts with net::ERR_NETWORK_CHANGED (seen in the navigation's result or the page's console;
// the host's network interfaces changed, as when Docker starts or stops a container) is navigated to once more
// (common 157). If that load is aborted the same way, the page gets a `LATER` line, its views are not run, and the gate
// exits 75 (retry later), unless another view failed (1). A page not ready for any other reason fails as before.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism, homedir, loadavg, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { exitStatus, NETWORK_CHANGED, pageLoadStatus, recordViews, TEMPFAIL } from './forest-gate-record.mjs'
import { findWorkingChrome, screenshotPage } from './photorealism/capture.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const BASELINE = join(ROOT, 'scripts/forest-gate.baseline.json')
const W = 1280
const H = 720

/**
 * Reference views over the forest at (100, 100), looking north-west: `cam=x,y,z,tx,ty,tz` in world metres (see
 * installDemoShot in example/shared/demo-shot.ts; the scatter page also keeps a small clearing at a `cam` it loads
 * with, so ground and treetop share their x, z). Altitudes are above the 120 km planet's surface.
 */
const FOREST_VIEWS = [
  { name: 'ground', cam: '100,18.8,100,71.7,21.8,128.3', settleMs: 4000 },
  { name: 'treetop', cam: '100,49.1,100,-182.8,49.8,382.8', settleMs: 4000 },
  { name: '500m', cam: '597.4,497.9,-396.6,29.3,16.3,170.7', settleMs: 6000 },
  { name: '5km', cam: '5251.2,4787.8,-5043.2,-253.6,49,453.6', settleMs: 7000 },
  { name: '30km', cam: '33659.6,22302.4,-33422.4,-1314.2,111.7,1514.2', settleMs: 7000 },
  { name: 'orbit', cam: '283.3,219999.8,283.3,0,-120000,0', settleMs: 7000 }
]
/**
 * The worldgen gallery on its seed-7 world (common 75, 127): the opening overview (the page's own framing, `js` on
 * `window.__GALLERY__`), the forested hills west of the exhibits (Alice's original bare-hills screenshot had no camera
 * recorded; this looks the same way, past the exhibits at the western hills), a 1 km aerial over the gallery, and a
 * pickup placed in the deep forest at (-450, -150) and framed, which cuts its clearing and sightline (`js` after the
 * view's `cam`).
 */
const GALLERY_VIEWS = [
  { name: 'overview', js: '__GALLERY__.frameOverview(true)', settleMs: 5000 },
  { name: 'hills', cam: '60,16,20,-600,120,0', settleMs: 5000 },
  { name: '1km', cam: '520,1000,-520,0,10,0', settleMs: 7000 },
  {
    name: 'focus',
    cam: '-420,160,-120,-450,142.4,-150',
    js: `(async (g) => {
      g.select(g.registry.get('vehicles/pickup'))
      await g.place(-450, -150)
      g.frameAsset(g.focused, true)
    })(__GALLERY__)`,
    settleMs: 7000
  }
]
/** Gated pages: each loads once per backend, then steps through its views in place. `query`: seed and time of day. */
const PAGES = [
  // The threejs-scatter forest on the createDemoWorld planet; sun at elevation 28°, azimuth 50°.
  { id: 'scatter', page: 'scatter/vanilla/scatter.html', views: FOREST_VIEWS, query: 'worldseed=11&sun=28,50' },
  { id: 'scatter-r3f', page: 'scatter/react/scatter-r3f.html', views: FOREST_VIEWS, query: 'worldseed=11&sun=28,50' },
  // The asset gallery on the shared world, at its own paused noon sun.
  { id: 'gallery', page: 'worldgen/vanilla/gallery.html', views: GALLERY_VIEWS, query: 'seed=7' },
  { id: 'gallery-r3f', page: 'worldgen/react/gallery-r3f.html', views: GALLERY_VIEWS, query: 'seed=7' }
]
/** No UI in the shots, and no adaptive resolution on R3F pages (`shot=`), so slow frames are not hidden. */
const SHOT_QUERY = 'clean&shot=gate'
const BACKENDS = ['webgpu', 'webgl']
const MEASURE_MS = 3000

/** Absolute budgets (spec common 109, "Budgets"); report-only unless --enforce. */
const BUDGET = {
  webgpu: { fps: 60, mainMs: 1, uploadKB: 256, gpuMB: 290 },
  webgl: { fps: 30, mainMs: 2, uploadKB: 256, gpuMB: 110 }
}
// A capped rAF reads 59.5 at full speed, so fps meets its floor within 5 %.
const FPS_SLACK = 0.95
/** Regression against the recorded baseline: worse than `base * (1 + rel) + abs` fails (fps: below `base * (1 - rel)`). */
const TOLERANCE = {
  fps: { rel: 0.2 },
  mainMs: { rel: 0.3, abs: 0.5 },
  uploadKB: { rel: 0.3, abs: 16 },
  gpuMB: { rel: 0.15, abs: 48 }
}
/** At or above this 1-minute load the timings say more about other processes than about the page. */
const BUSY_LOAD = availableParallelism()

const args = process.argv.slice(2)
const flag = (k, def = null) => {
  const i = args.indexOf(k)
  return i >= 0 && i + 1 < args.length ? args[i + 1] : def
}
const has = (k) => args.includes(k)

// Re-run under the shared GPU lock: the NVIDIA driver wedges when several headless WebGPU Chromes run at once.
const LOCK = process.env.GPU_LOCK ?? join(homedir(), '.cache/threejs-worldgen-coord/gpu.lock')
if (!has('--no-lock') && !process.env.FOREST_GATE_LOCKED) {
  if (spawnSync('flock', ['--version']).status === 0 && existsSync(dirname(LOCK))) {
    const wait = flag('--lock-wait', process.env.GPU_LOCK_WAIT ?? '900')
    const gate = [process.execPath, fileURLToPath(import.meta.url), ...args]
    const r = spawnSync('flock', ['-w', wait, '-E', String(TEMPFAIL), LOCK, ...gate], {
      stdio: 'inherit',
      env: { ...process.env, FOREST_GATE_LOCKED: '1' }
    })
    if (r.status === TEMPFAIL)
      console.error(`forest-gate: GPU lock busy for ${wait} s (${LOCK}); retry, or wait longer with --lock-wait S`)
    process.exit(r.status ?? 1)
  }
  console.warn(`forest-gate: no flock or no ${dirname(LOCK)}, running without the GPU lock`)
}

const SHOTS = flag('--shots', join(tmpdir(), 'forest-gate'))
const ONLY = flag('--only')
const ENFORCE = has('--enforce')
const RECORD = has('--record')
const RUNS = RECORD ? Math.max(1, Number(flag('--runs', '2')) || 1) : 1
const backends = flag('--backend') ? [flag('--backend')] : BACKENDS

// Installed before any page script: counts GPU upload bytes and records WebGPU device loss (three.js already logs
// uncaptured WebGPU errors with console.error).
const INIT = `(() => {
  const fg = (window.__FG__ = { upload: 0, gpuErrors: [] });
  const bytes = (v) => !v || typeof v !== 'object' ? 0 : v.byteLength ?? (v.width ?? v.videoWidth ?? 0) * (v.height ?? v.videoHeight ?? 0) * 4;
  const wrap = (proto, name, count) => {
    const orig = proto?.[name];
    if (orig) proto[name] = function (...a) { fg.upload += count(a); return orig.apply(this, a); };
  };
  if (typeof GPUQueue !== 'undefined') {
    wrap(GPUQueue.prototype, 'writeBuffer', ([, , d, , size]) => size != null ? size * (d.BYTES_PER_ELEMENT ?? 1) : d.byteLength);
    wrap(GPUQueue.prototype, 'writeTexture', ([, d]) => d.byteLength ?? 0);
    wrap(GPUQueue.prototype, 'copyExternalImageToTexture', ([, , s]) => (s.width ?? s[0]) * (s.height ?? s[1] ?? 1) * 4);
    wrap(GPUDevice.prototype, 'createBuffer', ([d]) => d?.mappedAtCreation ? d.size : 0);
    const rd = GPUAdapter.prototype.requestDevice;
    GPUAdapter.prototype.requestDevice = function (...a) {
      return rd.apply(this, a).then((dev) => {
        dev.lost.then((i) => i.reason !== 'destroyed' && fg.gpuErrors.push('WebGPU device lost: ' + i.message));
        return dev;
      });
    };
  }
  if (typeof WebGL2RenderingContext !== 'undefined') {
    const P = WebGL2RenderingContext.prototype;
    const view = (d, len) => len ? len * (d.BYTES_PER_ELEMENT ?? 1) : bytes(d);
    wrap(P, 'bufferData', ([, d, , , len]) => typeof d === 'number' ? 0 : view(d, len));
    wrap(P, 'bufferSubData', ([, , d, , len]) => view(d, len));
    wrap(P, 'texImage2D', (a) => bytes(a.length === 6 ? a[5] : a[8]));
    wrap(P, 'texSubImage2D', (a) => bytes(a.length === 7 ? a[6] : a[8]));
    wrap(P, 'texImage3D', (a) => bytes(a[9]));
    wrap(P, 'texSubImage3D', (a) => bytes(a[10]));
    wrap(P, 'compressedTexImage2D', (a) => bytes(a[6]));
    wrap(P, 'compressedTexSubImage2D', (a) => bytes(a[7]));
  }
})()`

// Frames and frame times over `ms` of 60 Hz-capped rAF.
const MEASURE = (ms) => `new Promise((resolve) => requestAnimationFrame((t0) => {
  const dts = []; let last = t0;
  const step = (now) => {
    dts.push(now - last); last = now;
    if (now - t0 < ${ms}) return requestAnimationFrame(step);
    const s = [...dts].sort((a, b) => a - b);
    resolve({ frames: dts.length, fps: +(dts.length * 1000 / (now - t0)).toFixed(1), p95Ms: +s[Math.floor(s.length * 0.95)].toFixed(1) });
  };
  requestAnimationFrame(step);
}))`

class Browser {
  constructor(bin, webgpu) {
    this.webgpu = webgpu
    this.tmp = mkdtempSync(join(tmpdir(), 'forest-gate-'))
    this.nextId = 0
    this.pending = new Map()
    this.errors = []
    const flags = [
      '--headless=new',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      `--user-data-dir=${this.tmp}`,
      '--remote-debugging-port=0',
      '--no-first-run',
      '--no-default-browser-check',
      '--hide-scrollbars',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--ignore-gpu-blocklist',
      '--disable-gpu-sandbox',
      '--enable-features=Vulkan',
      ...(webgpu ? ['--disable-vulkan-surface', '--enable-unsafe-webgpu'] : []),
      '--use-gl=angle',
      '--use-angle=vulkan',
      '--enable-gpu',
      'about:blank'
    ]
    const env = { ...process.env }
    delete env.DISPLAY
    this.chrome = spawn(bin, flags, { stdio: 'ignore', env })
  }
  async start() {
    const portFile = join(this.tmp, 'DevToolsActivePort')
    for (let i = 0; i < 150 && !existsSync(portFile); i++) await sleep(100)
    const port = readFileSync(portFile, 'utf8').split('\n')[0].trim()
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    this.ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl)
    await new Promise((res, rej) => {
      this.ws.onopen = res
      this.ws.onerror = rej
    })
    this.ws.onmessage = ({ data }) => {
      const msg = JSON.parse(data)
      if (msg.id) {
        const p = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (p) msg.error ? p.rej(new Error(msg.error.message)) : p.res(msg.result)
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails
        this.errors.push(String(d.exception?.description ?? d.text).slice(0, 300))
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        this.errors.push(
          msg.params.args
            .map((a) => a.value ?? a.description ?? '')
            .join(' ')
            .slice(0, 300)
        )
      } else if (msg.method === 'Log.entryAdded') {
        const e = msg.params.entry
        // Chrome reports WebGL and WebGPU validation messages as `rendering` warnings; ANGLE's performance notes are not.
        const perfNote = /GL Driver Message \([^)]*Performance/.test(e.text)
        if (
          (e.level === 'error' && !e.url?.endsWith('/favicon.ico')) ||
          (e.level === 'warning' && e.source === 'rendering' && !perfNote)
        )
          this.errors.push(`${e.source}: ${e.text}`.slice(0, 300))
      } else if (msg.method === 'Inspector.targetCrashed') {
        this.errors.push('page crashed')
      }
    }
    for (const m of ['Page.enable', 'Runtime.enable', 'Log.enable', 'Performance.enable', 'Inspector.enable'])
      await this.send(m)
    await this.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false })
    await this.send('Page.addScriptToEvaluateOnNewDocument', { source: INIT })
  }
  send(method, params = {}, timeoutMs = 60_000) {
    const id = ++this.nextId
    return new Promise((res, rej) => {
      const t = setTimeout(() => this.pending.delete(id) && rej(new Error(`CDP timeout: ${method}`)), timeoutMs)
      const settle = (f) => (v) => {
        clearTimeout(t)
        f(v)
      }
      this.pending.set(id, { res: settle(res), rej: settle(rej) })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async evalJs(expr, timeoutMs = 60_000) {
    const r = await this.send(
      'Runtime.evaluate',
      { expression: expr, awaitPromise: true, returnByValue: true },
      timeoutMs
    )
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    return r.result.value
  }
  /** Seconds until the loader is gone, the HUD is not "…", the canvas has a size and __DEMO_SHOT__ has a renderer. */
  async waitReady(maxWaitMs = 150_000) {
    const t0 = Date.now()
    while (Date.now() - t0 < maxWaitMs) {
      await sleep(250)
      const ok = await this.evalJs(`(() => {
        const l = document.querySelector('#demo-loader');
        const loader = !!l && getComputedStyle(l).display !== 'none' && getComputedStyle(l).visibility !== 'hidden';
        const c = [...document.querySelectorAll('canvas')].sort((a, b) => b.width * b.height - a.width * a.height)[0];
        const hud = document.querySelector('#hud, #status, .hud')?.textContent?.trim() ?? '';
        return !loader && document.body?.dataset?.demoLoading !== 'true' && !!(c && c.width > 0) &&
          !hud.endsWith('…') && !hud.endsWith('...') && !!window.__DEMO_SHOT__?.renderer;
      })()`).catch(() => false)
      if (ok) return (Date.now() - t0) / 1000
    }
    return null
  }
  async taskSeconds() {
    const { metrics } = await this.send('Performance.getMetrics')
    return metrics.find((m) => m.name === 'TaskDuration').value
  }
  /** MB of GPU memory held by this Chrome's GPU process (nvidia-smi), or null without one. */
  gpuMB() {
    try {
      const ps = execFileSync('ps', ['-eo', 'pid=,ppid=,args='], { encoding: 'utf8' })
      const gpu = ps
        .split('\n')
        .map((l) => l.trim().split(/\s+/))
        .find(([, ppid, ...a]) => Number(ppid) === this.chrome.pid && a.join(' ').includes('--type=gpu-process'))
      if (!gpu) return null
      const apps = execFileSync(
        'nvidia-smi',
        ['--query-compute-apps=pid,used_memory', '--format=csv,noheader,nounits'],
        {
          encoding: 'utf8'
        }
      )
      return apps
        .split('\n')
        .map((l) => l.split(',').map(Number))
        .filter(([pid]) => pid === Number(gpu[0]))
        .reduce((sum, [, mb]) => sum + mb, 0)
    } catch {
      return null
    }
  }
  async close() {
    try {
      this.ws?.close()
    } catch {}
    this.chrome.kill('SIGKILL')
    await sleep(300)
    rmSync(this.tmp, { recursive: true, force: true })
  }
}

async function measure(b) {
  const task0 = await b.taskSeconds()
  const up0 = await b.evalJs('window.__FG__.upload')
  const m = await b.evalJs(MEASURE(MEASURE_MS), MEASURE_MS + 60_000)
  const task1 = await b.taskSeconds()
  const up1 = await b.evalJs('window.__FG__.upload')
  return {
    fps: m.fps,
    p95Ms: m.p95Ms,
    mainMs: +(((task1 - task0) * 1000) / m.frames).toFixed(2),
    uploadKB: +((up1 - up0) / 1024 / m.frames).toFixed(1),
    gpuMB: b.gpuMB()
  }
}

/** An error's first line without addresses and object ids, so repeats and baseline entries compare equal. */
const signature = (e) =>
  e
    .split('\n')[0]
    .replace(/\b0x[0-9a-f]+/gi, '0x')
    .replace(/\b(renderPipeline|computePipeline)_\w+/g, '$1_#')
    .replace(/_\d+\b/g, '_#')
    .slice(0, 200)

/** Failures of a view: errors and baseline regressions always; absolute budgets with --enforce. */
function check(r, base, knownErrors = []) {
  const fail = []
  const over = []
  const budget = BUDGET[r.backend]
  if (r.error) fail.push(r.error)
  const fresh = r.errors.filter((e) => !knownErrors.some((k) => e.includes(k)))
  if (fresh.length) fail.push(`${fresh.length} new console/GPU error(s)`)
  if (r.fps == null) return { fail, over, fresh }
  if (r.fps < budget.fps * FPS_SLACK) over.push(`fps ${r.fps} < ${budget.fps}`)
  for (const k of ['mainMs', 'uploadKB', 'gpuMB'])
    if (r[k] != null && r[k] > budget[k]) over.push(`${k} ${r[k]} > ${budget[k]}`)
  if (base) {
    const regressed = []
    if (r.fps < budget.fps * FPS_SLACK && r.fps < base.fps * (1 - TOLERANCE.fps.rel))
      regressed.push(`fps ${r.fps} regressed from ${base.fps}`)
    for (const k of ['mainMs', 'uploadKB', 'gpuMB']) {
      const t = TOLERANCE[k]
      if (r[k] != null && base[k] != null && r[k] > budget[k] && r[k] > base[k] * (1 + t.rel) + t.abs)
        regressed.push(`${k} ${r[k]} regressed from ${base[k]}`)
    }
    if (r.load >= BUSY_LOAD) over.push(...regressed.map((m) => `${m} at load ${r.load}`))
    else fail.push(...regressed)
  }
  if (ENFORCE) fail.push(...over)
  return { fail, over, fresh }
}

async function startVite() {
  const { createServer } = await import('vite')
  const server = await createServer({
    root: join(ROOT, 'example'),
    logLevel: 'warn',
    server: { host: '0.0.0.0', port: 5390, forwardConsole: false }
  })
  await server.listen()
  return { server, base: server.resolvedUrls.local[0].replace('localhost', '127.0.0.1') }
}

const baseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : { views: {} }
/** Errors are listed per page and backend: which view logs a page's first error depends on the views run (--only). */
const pageBackend = (key) => key.replace(/\|[^|]+\|/, '|')
const vite = flag('--base') ? null : await startVite()
const base = (flag('--base') ?? vite.base).replace(/\/?$/, '/')
const bin = findWorkingChrome()
mkdirSync(SHOTS, { recursive: true })
// Other processes' VRAM: a lost WebGPU device or WebGL context below is usually the card running out of memory.
const vram = spawnSync('nvidia-smi', ['--query-gpu=name,memory.used,memory.total', '--format=csv,noheader'], {
  encoding: 'utf8'
}).stdout
if (vram) console.log(`GPU memory in use before the run: ${vram.trim().replaceAll('\n', '; ')}`)
if (loadavg()[0] >= BUSY_LOAD)
  console.log(
    `Machine busy (1-minute load ${loadavg()[0].toFixed(0)}, ${BUSY_LOAD} cores): regressions are reported, not failed` +
      (RECORD ? '; views measured at this load are not recorded.' : '.')
  )
const started = Date.now()
const results = []

// --record's passes: every page RUNS times, each pass after the last, so a pass's readings come from fresh page loads.
for (const page of Array.from({ length: RUNS }, () => PAGES).flat()) {
  for (const backend of backends) {
    const views = page.views.filter((v) => !ONLY || `${page.id} ${v.name} ${backend}`.includes(ONLY))
    if (!views.length) continue
    const url = (v) =>
      `${base}${page.page}?${[v.cam && `cam=${v.cam}`, page.query, SHOT_QUERY, backend === 'webgl' && 'webgl'].filter(Boolean).join('&')}`
    const b = new Browser(bin, backend === 'webgpu')
    let readySec = null
    for (let attempt = 1; readySec == null; attempt++) {
      try {
        if (attempt === 1) await b.start()
        const { errorText } = await b.send('Page.navigate', { url: url(views[0]) })
        if (errorText) throw new Error(`navigation failed: ${errorText}`)
        readySec = await b.waitReady()
        if (readySec == null) throw new Error('page not ready in 150 s')
      } catch (err) {
        const status = pageLoadStatus(attempt, [err.message, ...b.errors])
        if (status === 'retry') {
          console.log(
            `retry ${page.id} on ${backend}: ${err.message}, load aborted by ${NETWORK_CHANGED}; navigating once more`
          )
          b.errors.length = 0
          continue
        }
        console.log(
          `${status} ${page.id} on ${backend}: ${err.message}` +
            (status === 'LATER'
              ? `, load aborted by ${NETWORK_CHANGED} twice (the host's network changed); ${views.length} view(s) not run, retry the gate later`
              : '')
        )
        for (const e of [...new Set(b.errors.map(signature))].slice(0, 3)) console.log(`       ${e}`)
        for (const v of views)
          results.push({
            key: `${page.id}|${v.name}|${backend}`,
            backend,
            url: url(v),
            error: String(err.message),
            status
          })
        break
      }
    }
    if (readySec == null) {
      await b.close()
      continue
    }
    console.log(`${page.id} on ${backend}: ready in ${readySec} s`)
    for (const v of views) {
      const key = `${page.id}|${v.name}|${backend}`
      const rec = { key, backend, url: url(v), readySec }
      try {
        // Same code path as opening the view's URL; the page stays loaded between views.
        await b.evalJs(
          `history.replaceState(null, '', ${JSON.stringify(url(v))}); __DEMO_SHOT__.applyView(location.search)`
        )
        if (v.js) await b.evalJs(v.js)
        await sleep(v.settleMs)
        Object.assign(rec, await measure(b))
        // One re-measure on a regression, keeping each metric's better value, so a burst of load from other processes
        // does not fail the gate.
        if (check({ ...rec, errors: [] }, baseline.views[key]).fail.length) {
          const again = await measure(b)
          rec.fps = Math.max(rec.fps, again.fps)
          rec.p95Ms = Math.min(rec.p95Ms, again.p95Ms)
          rec.mainMs = Math.min(rec.mainMs, again.mainMs)
          rec.uploadKB = Math.min(rec.uploadKB, again.uploadKB)
          rec.gpuMB = again.gpuMB ?? rec.gpuMB
        }
        rec.load = +loadavg()[0].toFixed(1)
        rec.shot = join(SHOTS, `${page.id}--${v.name}--${backend}.jpg`)
        const cdp = { send: (m, p) => b.send(m, p), evalJs: (e) => b.evalJs(e) }
        writeFileSync(
          rec.shot,
          await screenshotPage(cdp, { webgpu: backend === 'webgpu', quality: 85, width: W, height: H })
        )
      } catch (err) {
        rec.error = String(err.message)
      }
      rec.errors = [
        ...b.errors.splice(0),
        ...(await b.evalJs('window.__FG__.gpuErrors.splice(0)').catch(() => []))
      ].map(signature)
      results.push(rec)
      const { fail, over, fresh } = check(rec, baseline.views[key], baseline.knownErrors?.[pageBackend(key)])
      rec.status = fail.length ? 'FAIL' : 'ok'
      rec.fail = fail
      rec.over = over
      console.log(
        `${rec.status.padEnd(4)} ${key.padEnd(30)} ${String(rec.fps).padStart(5)} fps  main ${String(rec.mainMs).padStart(6)} ms  ` +
          `upload ${String(rec.uploadKB).padStart(7)} KB  gpu ${String(rec.gpuMB).padStart(5)} MB  err ${rec.errors.length}` +
          (fail.length ? `  ✗ ${fail.join('; ')}` : '') +
          (over.length && !ENFORCE ? `  (over budget: ${over.join(', ')})` : '')
      )
      for (const e of [...new Set(fresh)].slice(0, 3)) console.log(`       ${e}`)
    }
    await b.close()
  }
}

await vite?.server.close()
const failed = results.filter((r) => r.status !== 'ok')
writeFileSync(join(SHOTS, 'results.json'), JSON.stringify(results, null, 2))
let skipped = []
if (RECORD) {
  const head = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim()
  const merged = recordViews(baseline.views, results, BUSY_LOAD)
  const views = merged.views
  skipped = merged.skipped
  for (const s of skipped)
    console.log(
      `skip ${s.key.padEnd(30)} measured at load ${s.loads.join(', ')} (≥ ${BUSY_LOAD} cores): ` +
        (s.kept ? 'kept its previous entry' : 'left out, no previous entry')
    )
  const knownErrors = { ...baseline.knownErrors }
  // Only pages that loaded: one that did not (a failed or `LATER` load) keeps its previous list.
  const loaded = results.filter((r) => r.errors)
  for (const r of loaded) knownErrors[pageBackend(r.key)] = []
  for (const r of loaded) knownErrors[pageBackend(r.key)].push(...r.errors)
  for (const k in knownErrors) knownErrors[k] = [...new Set(knownErrors[k])].sort()
  writeFileSync(
    BASELINE,
    `${JSON.stringify({ recorded: new Date().toISOString().slice(0, 10), commit: head, views, knownErrors }, null, 2)}\n`
  )
  console.log(`baseline written: ${BASELINE}`)
}
console.log(
  `\n${results.length - failed.length}/${results.length} views passed in ${((Date.now() - started) / 1000).toFixed(0)} s; ` +
    `shots and results.json in ${SHOTS}`
)
if (skipped.length)
  console.log(
    `--record skipped ${skipped.length} view(s) measured at load ≥ ${BUSY_LOAD}: ${skipped.map((s) => s.key).join(', ')}; ` +
      're-record them with --only once the machine is quiet'
  )
process.exit(exitStatus(results, skipped))
