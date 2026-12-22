// Forest baseline capture harness (common 65; recipe in ../forest-baseline.md). Extends the agents' headless
// demo-shot harness: same hardware-WebGPU Chrome (ANGLE/Vulkan, 1280x720, dpr 1, canvas readback), plus per-view
// camera framing, per-frame draw/triangle counters (a renderer.info.update hook, split by scatter tier), scatter
// instance counts and tier forcing (needs the page's `?forestdebug` hook, which this script always adds to the URL).
//
//   npx vite example --port 8479 --strictPort --host 127.0.0.1      # dev server
//   node .scratch/common/research/forest-baseline/forest-shot.mjs \
//     --jobs .scratch/common/research/forest-baseline/sheet.json --runs 3 [--webgl] [--uncapped] [--gputime] \
//     --base http://127.0.0.1:8479/demo/ --shots /tmp/forest-shots --out /tmp/forest-shots/sheet.jsonl [--only id,id]
//   python3 .scratch/common/research/forest-baseline/summarize.py /tmp/forest-shots/*.jsonl
//
// --uncapped adds --disable-gpu-vsync --disable-frame-rate-limit (frame time instead of a 60 Hz-capped rAF).
// --gputime enables three's timestamp queries after init and reports GPU ms per frame (all render passes summed).
// jobs.json: [{ id, page, query, views: [{ name, cam?: 'default' | { alt, back, lookAhead }, settleMs, measureMs }],
//   tierCost?:   { cycles, states, settleMs, measureMs }   sequential state timing (superseded by toggleCost)
//   toggleCost?: { cycles, states, pairs, frames, settleMs } paired scatter-visible/hidden windows per forced state }]
// states: 'none' | 'default' | 't0' | 't1' | 't2', optionally '@<metres>' to extend that tier's range (e.g. 't2@1500').
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { findWorkingChrome, screenshotPage } from '../../../../scripts/photorealism/capture.mjs'

const args = process.argv.slice(2)
const flag = (k, def = null) => {
  const i = args.indexOf(k)
  return i >= 0 && i + 1 < args.length ? args[i + 1] : def
}
const has = (k) => args.includes(k)
const BASE = flag('--base', 'http://127.0.0.1:8479/demo/')
const SHOTS = flag('--shots')
const OUT = flag('--out')
const RUNS = Number(flag('--runs', '3'))
const WEBGL = has('--webgl')
const UNCAPPED = has('--uncapped')
const GPUTIME = has('--gputime')
const ONLY = flag('--only')?.split(',').map((s) => s.trim())
const jobs = JSON.parse(readFileSync(flag('--jobs'), 'utf8')).filter((j) => !ONLY || ONLY.includes(j.id))

class Browser {
  constructor(bin) {
    this.bin = bin
    this.tmp = mkdtempSync(join(tmpdir(), 'wg-forest-'))
    this.profile = join(this.tmp, 'profile')
    this.nextId = 0
    this.pending = new Map()
    this.errors = []
  }
  async start() {
    const flags = [
      '--headless=new', '--no-sandbox', '--disable-dev-shm-usage', `--user-data-dir=${this.profile}`,
      '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--ignore-gpu-blocklist',
      '--disable-gpu-sandbox', '--enable-features=Vulkan',
      ...(WEBGL ? [] : ['--disable-vulkan-surface', '--enable-unsafe-webgpu']),
      ...(UNCAPPED ? ['--disable-gpu-vsync', '--disable-frame-rate-limit'] : []),
      '--use-gl=angle', '--use-angle=vulkan', '--enable-gpu', 'about:blank'
    ]
    const env = { ...process.env }
    delete env.DISPLAY
    this.chrome = spawn(this.bin, flags, { stdio: 'ignore', env })
    const portFile = join(this.profile, 'DevToolsActivePort')
    for (let i = 0; i < 120 && !existsSync(portFile); i++) await sleep(100)
    const port = readFileSync(portFile, 'utf8').split('\n')[0].trim()
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    this.ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl)
    await new Promise((res, rej) => ((this.ws.onopen = res), (this.ws.onerror = rej)))
    this.ws.onmessage = ({ data }) => {
      const msg = JSON.parse(data)
      if (msg.id) {
        const p = this.pending.get(msg.id)
        if (!p) return
        this.pending.delete(msg.id)
        msg.error ? p.rej(new Error(msg.error.message)) : p.res(msg.result)
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params?.exceptionDetails
        this.errors.push(String(d?.exception?.description || d?.text || 'exception').slice(0, 220))
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        this.errors.push((msg.params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 220))
      }
    }
    await this.send('Page.enable')
    await this.send('Runtime.enable')
    await this.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false })
  }
  send(method, params = {}, timeoutMs = 60_000) {
    const id = ++this.nextId
    return new Promise((res, rej) => {
      const t = setTimeout(() => this.pending.delete(id) && rej(new Error(`CDP timeout: ${method}`)), timeoutMs)
      this.pending.set(id, { res: (v) => (clearTimeout(t), res(v)), rej: (e) => (clearTimeout(t), rej(e)) })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async js(expr, timeoutMs = 120_000) {
    const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, timeoutMs)
    if (r?.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
    return r?.result?.value
  }
  async waitReady(maxWaitMs = 150_000) {
    const t0 = Date.now()
    let sawLoader = false
    while (Date.now() - t0 < maxWaitMs) {
      await sleep(250)
      const st = await this.js(`(() => {
        const l = document.querySelector('#demo-loader');
        const lv = !!l && getComputedStyle(l).display !== 'none' && getComputedStyle(l).visibility !== 'hidden';
        const c = [...document.querySelectorAll('canvas')].sort((a, b) => b.width * b.height - a.width * a.height)[0];
        const hud = document.querySelector('#hud, #status, .hud')?.textContent?.trim() ?? '';
        return { loading: lv || document.body?.dataset?.demoLoading === 'true', canvas: !!(c && c.width > 0),
          hudLoading: hud.endsWith('…') || hud.endsWith('...'), shot: !!window.__DEMO_SHOT__?.renderer };
      })()`).catch(() => null)
      if (!st) continue
      if (st.loading) sawLoader = true
      if (!st.loading && st.canvas && !st.hudLoading && st.shot && (sawLoader || Date.now() - t0 > 2500))
        return (Date.now() - t0) / 1000
    }
    return null
  }
  async shot(path) {
    const cdp = { send: (m, p) => this.send(m, p), evalJs: (e) => this.js(e) }
    const buf = await screenshotPage(cdp, { webgpu: !WEBGL, format: 'jpeg', quality: 88, width: 1280, height: 720 })
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, buf)
  }
  async close() {
    try { this.ws?.close() } catch {}
    try { this.chrome?.kill('SIGKILL') } catch {}
    await sleep(150)
    try { rmSync(this.tmp, { recursive: true, force: true }) } catch {}
  }
}

// Page-side helpers, installed once per load as window.__FB__.
const PAGE_HELPERS = `(() => {
  if (window.__FB__) return 'ok';
  const SHORT = /^(fern|shrub|dwarfShrub|sagebrush|rabbitbrush|creosote|yucca|savannahGrass|bunchgrass|tallGrassTuft|flowers|succulent|reed|rock|boulder|pebble|scree|lilyPad|cattail|groundCover)$/;
  const isTree = (layerName) => !SHORT.test(String(layerName).split('#')[0]);
  const tierOf = (name) => { const m = /:(lod\\d|impostor)(?::|$)/.exec(name || ''); return m ? m[1] : null; };
  const ds = window.__DEMO_SHOT__;
  const r = ds.renderer;
  const acc = { frames: 0, draws: 0, tris: 0, cat: {} };
  const origUpdate = r.info.update.bind(r.info);
  r.info.update = (object, count, instanceCount) => {
    acc.draws++;
    const t = (instanceCount || 1) * (count / 3);
    if (object.isMesh || object.isSprite) acc.tris += t;
    const tier = tierOf(object.name) || 'other';
    const c = (acc.cat[tier] ??= { draws: 0, tris: 0 });
    c.draws++; if (object.isMesh) c.tris += t;
    return origUpdate(object, count, instanceCount);
  };
  const scatters = () => window.__SCATTERS__ ?? [];
  const frustumTest = () => {
    const cam = ds.camera; cam.updateMatrixWorld();
    const P = cam.projectionMatrix.elements, V = cam.matrixWorldInverse.elements;
    const mul = (a, b) => { const o = new Array(16).fill(0); for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) o[i + j * 4] += a[i + k * 4] * b[k + j * 4]; return o; };
    const M = mul(P, V);
    return (x, y, z, rad) => {
      const cx = M[0]*x + M[4]*y + M[8]*z + M[12], cy = M[1]*x + M[5]*y + M[9]*z + M[13];
      const cw = M[3]*x + M[7]*y + M[11]*z + M[15];
      const pad = rad * 1.5;
      return cw > -pad && Math.abs(cx) < cw + pad * 1.2 && Math.abs(cy) < cw + pad * 1.2;
    };
  };
  const counters = () => {
    const inF = frustumTest();
    const out = { scatters: [], tiers: {}, treeTiers: {}, inFrustum: {}, treeInFrustum: {} };
    const seen = new Set();
    for (const S of scatters()) {
      out.scatters.push({ ...S.stats, maxDistance: S.settings.maxDistance, layers: S.settings.layers.length,
        impostors: S.settings.layers.filter((l) => l.impostor).length });
      S.object.updateMatrixWorld(true);
      if (!S.object.visible) continue;
      for (const mesh of S.object.children) {
        if (!mesh.visible || !mesh.parent) continue;
        const tier = tierOf(mesh.name); if (!tier) continue;
        const layer = mesh.name.split(':')[0];
        const tree = isTree(layer);
        const isImp = tier === 'impostor';
        const n = isImp ? mesh.geometry.instanceCount : mesh.count;
        if (!n) continue;
        const g = mesh.geometry;
        const idx = g.index ? g.index.count : g.attributes.position.count;
        const dr = g.drawRange; const cnt = Math.min(idx - dr.start, dr.count);
        const tris = (cnt / 3) * n;
        const key = isImp ? 'impostor' : tier;
        const poolKey = isImp ? mesh : mesh.instanceMatrix; const partFirst = !seen.has(poolKey); seen.add(poolKey);
        const T = (out.tiers[key] ??= { instances: 0, tris: 0, meshes: 0 });
        T.meshes++; T.tris += tris; if (partFirst) T.instances += n;
        if (tree) { const TT = (out.treeTiers[key] ??= { instances: 0, tris: 0 }); TT.tris += tris; if (partFirst) TT.instances += n; }
        if (partFirst) {
          // In-frustum count from per-instance positions (pools are frustumCulled = false, so all are drawn).
          const e = mesh.matrixWorld.elements;
          let k = 0;
          if (isImp) {
            const p = g.attributes.scatterPosition.array;
            for (let i = 0; i < n; i++) { const x = p[i*4], y = p[i*4+1], z = p[i*4+2], s = p[i*4+3];
              const wx = e[0]*x+e[4]*y+e[8]*z+e[12], wy = e[1]*x+e[5]*y+e[9]*z+e[13], wz = e[2]*x+e[6]*y+e[10]*z+e[14];
              if (inF(wx, wy, wz, Math.max(4, s * 10))) k++; }
          } else {
            const a = mesh.instanceMatrix.array;
            for (let i = 0; i < n; i++) { const x = a[i*16+12], y = a[i*16+13], z = a[i*16+14];
              const wx = e[0]*x+e[4]*y+e[8]*z+e[12], wy = e[1]*x+e[5]*y+e[9]*z+e[13], wz = e[2]*x+e[6]*y+e[10]*z+e[14];
              if (inF(wx, wy, wz, 12)) k++; }
          }
          out.inFrustum[key] = (out.inFrustum[key] ?? 0) + k;
          if (tree) out.treeInFrustum[key] = (out.treeInFrustum[key] ?? 0) + k;
        }
      }
    }
    // threejs-city's own street/farm trees (no LOD tiers): trunk + leaves InstancedMesh pairs under 'CityTrees'.
    const city = ds.scene.getObjectByName('CityTrees');
    if (city && city.visible) {
      const keys = new Set(); let tris = 0, meshes = 0, inst = 0;
      city.traverse((o) => {
        if (!o.isInstancedMesh || !o.visible || !o.count) return;
        meshes++;
        const g = o.geometry; tris += ((g.index ? g.index.count : g.attributes.position.count) / 3) * o.count;
        const a = o.instanceMatrix.array; const k = o.count + ':' + a[12] + ',' + a[13] + ',' + a[14];
        if (!keys.has(k)) { keys.add(k); inst += o.count; }
      });
      out.cityTrees = { instances: inst, tris, meshes };
    }
    return out;
  };
  // GPU time per frame from three's timestamp queries, enabled after init (the WebGPU device already requests every
  // supported feature; WebGL needs EXT_disjoint_timer_query_webgl2). Sums all render passes of a frame.
  let gpuOn = false;
  const enableGpu = () => {
    try { const be = r.backend; const ok = be.isWebGPUBackend ? be.hasFeature('timestamp-query') : !!be.disjoint; if (ok) be.trackTimestamp = true; gpuOn = ok; } catch { gpuOn = false; }
    return gpuOn;
  };
  let inflight = null;
  const gpuBatch = () => {
    if (!gpuOn) return Promise.resolve([]);
    if (inflight) return inflight.then(() => gpuBatch());
    inflight = (async () => {
      try {
        await r.resolveTimestampsAsync('render');
        const pool = r.backend.timestampQueryPool?.render; const per = {};
        if (pool) for (const [uid, d] of pool.timestamps) { const m = /:f(\\d+)$/.exec(uid); if (m) per[m[1]] = (per[m[1]] || 0) + d; }
        return Object.values(per);
      } catch { return []; } finally { inflight = null; }
    })();
    return inflight;
  };
  const raf = () => new Promise((res) => requestAnimationFrame(res));
  const gpuDebug = async () => {
    const be = r.backend; const pool = be.timestampQueryPool?.render;
    const before = { track: be.trackTimestamp, pools: Object.keys(be.timestampQueryPool ?? {}), idx: pool?.currentQueryIndex, ts: pool?.timestamps?.size, map: pool?.resultBuffer?.mapState, poolTrack: pool?.trackTimestamp };
    const v = await gpuBatch();
    const p2 = be.timestampQueryPool?.render;
    return { before, n: v.length, sample: v.slice(0, 4), keys: p2 ? [...p2.timestamps.keys()].slice(0, 4) : null, last: p2?.lastValue };
  };
  const med = (a) => { const v = a.filter(Number.isFinite).sort((x, y) => x - y); return v.length ? v[v.length >> 1] : null; };
  // Paired windows with the scatter shown / hidden (no pool rebuild), so slow drifts in other processes' GPU load cancel.
  const win = async (vis, frames) => {
    for (const S of scatters()) S.object.visible = vis;
    for (let i = 0; i < 3; i++) await raf();
    await gpuBatch();
    const dts = []; let last = await raf();
    for (let i = 0; i < frames; i++) { const t = await raf(); dts.push(t - last); last = t; }
    await raf();
    const g = await gpuBatch();
    return { ms: med(dts), gpu: med(g) };
  };
  const toggle = async (pairs = 12, frames = 24) => {
    const P = [];
    for (let i = 0; i < pairs; i++) { const on = await win(true, frames); const off = await win(false, frames); P.push({ on, off }); }
    for (const S of scatters()) S.object.visible = true;
    const d = (k) => med(P.map((p) => p.on[k] - p.off[k]));
    return { pairs: P.length, onMs: med(P.map((p) => p.on.ms)), offMs: med(P.map((p) => p.off.ms)), dMs: d('ms'),
      onGpu: med(P.map((p) => p.on.gpu)), offGpu: med(P.map((p) => p.off.gpu)), dGpu: d('gpu'), raw: P };
  };
  const measure = (ms) => new Promise((resolve) => {
    const dts = []; let last = performance.now(); const start = last; const gpuS = []; let pend = Promise.resolve();
    acc.frames = 0; acc.draws = 0; acc.tris = 0; acc.cat = {};
    const step = (now) => {
      dts.push(now - last); last = now; acc.frames++;
      if (gpuOn && acc.frames % 20 === 0) pend = pend.then(() => gpuBatch()).then((v) => { gpuS.push(...v); });
      if (now - start >= ms) {
        const dt = dts.slice(1).sort((a, b) => a - b);
        const f = Math.max(1, acc.frames - 1);
        const cat = {}; for (const [k, v] of Object.entries(acc.cat)) cat[k] = { draws: +(v.draws / f).toFixed(1), tris: Math.round(v.tris / f) };
        const done = (o) => pend.then(() => gpuBatch()).then((v) => { gpuS.push(...v); resolve({ ...o, gpuMs: gpuOn ? +(med(gpuS) ?? NaN).toFixed(2) : null, gpuP95: gpuOn && gpuS.length ? +[...gpuS].sort((a, b) => a - b)[Math.floor(gpuS.length * 0.95)].toFixed(2) : null, gpuFrames: gpuS.length }); });
        done({ fps: +((dt.length * 1000) / (now - start)).toFixed(1), medianMs: +dt[dt.length >> 1].toFixed(2),
          p95Ms: +dt[Math.min(dt.length - 1, Math.floor(dt.length * 0.95))].toFixed(2), maxMs: +dt[dt.length - 1].toFixed(1),
          frames: dt.length, drawsPerFrame: +(acc.draws / f).toFixed(1), trisPerFrame: Math.round(acc.tris / f), cat });
        return;
      }
      requestAnimationFrame(step);
    };
    requestAnimationFrame((t) => { last = t; acc.frames = 0; acc.draws = 0; acc.tris = 0; acc.cat = {}; pend = gpuBatch().then(() => {}); requestAnimationFrame(step); });
  });
  // Camera framing relative to the page's own default view: alt (m above the default target), back (m horizontally
  // behind the target along the default view direction), lookAhead (m beyond the target).
  const home = ds.getCamera();
  const frame = (spec) => {
    if (!spec || spec === 'default') return home;
    const [px, py, pz] = home.position, [tx, ty, tz] = home.target ?? [px, py - 1, pz - 1];
    let dx = tx - px, dz = tz - pz; const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
    const pos = [tx - dx * (spec.back ?? 0), ty + spec.alt, tz - dz * (spec.back ?? 0)];
    const target = [tx + dx * (spec.lookAhead ?? 0), ty, tz + dz * (spec.lookAhead ?? 0)];
    ds.setCamera(pos, target);
    return { position: pos, target };
  };
  // Forces every tree layer into one tier (non-tree layers hidden) by editing LOD end distances; 'default' restores.
  const o_h = (S) => S.__orig.lodHysteresis;
  const force = (state, range) => {
    for (const S of scatters()) {
      S.__orig ??= { layers: S.input.layers, maxDistance: S.settings.maxDistance, lodHysteresis: S.settings.lodHysteresis };
      // Re-pick every instance's tier from scratch (hysteresis would keep tiers from the previous state); pump() restores it.
      S.__restoreH = o_h(S);
      const o = S.__orig;
      S.object.visible = state !== 'none';
      if (state === 'default' || state === 'none') { S.set({ layers: o.layers, maxDistance: o.maxDistance, lodHysteresis: 0 }); continue; }
      const eps = 1e-3;
      const want = state === 't0' ? 0 : state === 't1' ? 1 : 2;
      const layers = o.layers.map((l) => {
        const d = [...l.lods.map((x) => x.distance), ...(l.impostor ? [l.impostor.distance] : [])];
        const last = range || d[d.length - 1];
        const tier = !isTree(l.name) ? -9 : want === 2 && !l.impostor ? -9 : want;
        const dist = (i) => (tier < 0 ? eps : i < tier ? eps : last);
        return { ...l, lods: l.lods.map((x, i) => ({ ...x, distance: dist(i) })), impostor: l.impostor ? { ...l.impostor, distance: dist(2) } : null };
      });
      S.set({ layers, maxDistance: range || o.maxDistance, lodHysteresis: 0 });
    }
  };
  // Generates every pending tile now and reports how long it took (main-thread placement cost).
  const pump = (budgetMs = 60000) => {
    const out = [];
    for (const S of scatters()) {
      const t0 = performance.now(); const before = S.stats.tiles;
      S.update(budgetMs);
      const genMs = performance.now() - t0;
      const t1 = performance.now(); S.refresh(S.lastRefresh.clone()); const refreshMs = performance.now() - t1;
      if (S.__restoreH !== undefined) { S.set({ lodHysteresis: S.__restoreH }); S.__restoreH = undefined; S.update(0); }
      out.push({ genMs: +genMs.toFixed(1), tilesBefore: before, tiles: S.stats.tiles, refreshMs: +refreshMs.toFixed(2), instances: S.stats.instances, visible: S.stats.visible });
    }
    return out;
  };
  const adapter = async () => {
    try { const a = await navigator.gpu?.requestAdapter(); return a?.info ? { vendor: a.info.vendor, arch: a.info.architecture, device: a.info.device, desc: a.info.description } : null; } catch { return null; }
  };
  const glInfo = () => { try { const gl = r.backend?.gl; if (!gl) return null; const e = gl.getExtension('WEBGL_debug_renderer_info'); return e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : null; } catch { return null; } };
  window.__FB__ = { counters, measure, frame, force, pump, adapter, glInfo, enableGpu, toggle, gpuDebug, backend: () => r.backend?.constructor?.name ?? (r.backend?.isWebGPUBackend ? 'WebGPU' : 'WebGL'), pixelRatio: () => r.getPixelRatio() };
  return 'ok';
})()`

const median = (xs) => {
  const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b)
  return v.length ? v[v.length >> 1] : null
}

async function runJob(bin, job, run) {
  const b = new Browser(bin)
  const url = `${BASE}${job.page}?${['forestdebug', job.query, WEBGL ? 'webgl' : ''].filter(Boolean).join('&')}`
  const rec = { id: job.id, run, url, backendFlag: WEBGL ? 'webgl' : 'webgpu', uncapped: UNCAPPED, views: [] }
  try {
    await b.start()
    const t0 = Date.now()
    await b.send('Page.navigate', { url })
    rec.readySec = await b.waitReady()
    if (rec.readySec == null) throw new Error('not ready')
    await b.js(PAGE_HELPERS)
    rec.backend = await b.js('__FB__.backend()')
    rec.pixelRatio = await b.js('__FB__.pixelRatio()')
    rec.adapter = (await b.js('__FB__.adapter()')) ?? (await b.js('__FB__.glInfo()'))
    rec.gpuTimer = GPUTIME || job.toggleCost ? await b.js('__FB__.enableGpu()') : false
    if (rec.gpuTimer) { await sleep(1000); rec.gpuDebug = await b.js('__FB__.gpuDebug()'); console.log('  gpuDebug', JSON.stringify(rec.gpuDebug)) }
    for (const v of job.views ?? []) {
      const cam = await b.js(`__FB__.frame(${JSON.stringify(v.cam ?? 'default')})`)
      await sleep(v.settleMs ?? 3000)
      const m = await b.js(`__FB__.measure(${v.measureMs ?? 3000})`)
      const c = await b.js('__FB__.counters()')
      const view = { name: v.name, cam, ...m, counters: c }
      if (SHOTS && run === 1) {
        const p = join(SHOTS, `${job.id}--${v.name}--${WEBGL ? 'webgl' : 'webgpu'}${UNCAPPED ? '-uncapped' : ''}.jpg`)
        await b.shot(p)
        view.shot = p
      }
      rec.views.push(view)
      console.log(`  ${job.id} r${run} ${v.name}: ${m.fps} fps med ${m.medianMs} ms p95 ${m.p95Ms} gpu ${m.gpuMs} dc ${m.drawsPerFrame} tris ${(m.trisPerFrame / 1e6).toFixed(2)}M trees ${JSON.stringify(c.treeTiers)}`)
    }
    for (let cycle = 1; cycle <= (job.tierCost?.cycles ?? 0); cycle++) {
      for (const st of job.tierCost.states) {
        const [state, range] = st.split('@')
        await b.js(`__FB__.force(${JSON.stringify(state)}, ${Number(range) || 0})`)
        const pump = await b.js(`__FB__.pump(${job.tierCost.pumpMs ?? 60000})`, 300_000)
        await sleep(job.tierCost.settleMs ?? 2500)
        const m = await b.js(`__FB__.measure(${job.tierCost.measureMs ?? 4000})`)
        const c = await b.js('__FB__.counters()')
        rec.views.push({ name: `tier:${st}`, cycle, ...m, counters: c, pump })
        if (SHOTS && run === 1 && cycle === 1)
          await b.shot(join(SHOTS, `${job.id}--tier-${state}${range ? '-' + range : ''}--${WEBGL ? 'webgl' : 'webgpu'}${UNCAPPED ? '-uncapped' : ''}.jpg`))
        console.log(`  ${job.id} r${run} c${cycle} tier:${st}: ${m.fps} fps med ${m.medianMs} ms dc ${m.drawsPerFrame} tris ${(m.trisPerFrame / 1e6).toFixed(2)}M trees ${JSON.stringify(c.treeTiers)} pump ${JSON.stringify(pump)}`)
      }
    }
    for (let cycle = 1; cycle <= (job.toggleCost?.cycles ?? 0); cycle++) {
      for (const st of job.toggleCost.states) {
        const [state, range] = st.split('@')
        await b.js(`__FB__.force(${JSON.stringify(state)}, ${Number(range) || 0})`)
        const pump = await b.js(`__FB__.pump(${job.toggleCost.pumpMs ?? 60000})`, 300_000)
        await sleep(job.toggleCost.settleMs ?? 2000)
        const t = await b.js(`__FB__.toggle(${job.toggleCost.pairs ?? 12}, ${job.toggleCost.frames ?? 24})`, 600_000)
        const c = await b.js('__FB__.counters()')
        rec.views.push({ name: `toggle:${st}`, cycle, ...t, counters: c, pump })
        if (SHOTS && run === 1 && cycle === 1)
          await b.shot(join(SHOTS, `${job.id}--toggle-${state}${range ? '-' + range : ''}--${WEBGL ? 'webgl' : 'webgpu'}${UNCAPPED ? '-uncapped' : ''}.jpg`))
        console.log(`  ${job.id} r${run} c${cycle} toggle:${st}: on ${t.onMs}/${t.onGpu} off ${t.offMs}/${t.offGpu} -> dMs ${t.dMs} dGpu ${t.dGpu} trees ${JSON.stringify(c.treeTiers)} gen ${pump[0]?.genMs}ms tiles ${pump[0]?.tiles} refresh ${pump[0]?.refreshMs}ms`)
      }
    }
    rec.totalSec = (Date.now() - t0) / 1000
  } catch (err) {
    rec.error = String(err?.message ?? err)
    console.log(`  ${job.id} r${run} ERROR ${rec.error}`)
  } finally {
    rec.errors = b.errors.slice(0, 6)
    await b.close()
  }
  return rec
}

const bin = findWorkingChrome()
for (const job of jobs) {
  for (let run = 1; run <= (job.runs ?? RUNS); run++) {
    const rec = await runJob(bin, job, run)
    if (OUT) appendFileSync(OUT, JSON.stringify(rec) + '\n')
  }
}
