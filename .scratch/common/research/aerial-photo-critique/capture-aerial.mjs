// Aerial reconstruction capture (common 101). Run from the repo root with `npm run dev` up:
// node .scratch/common/research/aerial-photo-critique/capture-aerial.mjs <url> <out.jpg> [setup.js] [w] [h] [gpu]
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
const [url, out, setupFile, W = '960', H = '540', gpu] = process.argv.slice(2)
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)
const tmp = mkdtempSync(join(tmpdir(), 'aerial-'))
const { findWorkingChrome, screenshotPage } = await import(pathToFileURL(join(process.cwd(), 'scripts/photorealism/capture.mjs')).href)
const bin = findWorkingChrome()
const flags = ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', `--user-data-dir=${tmp}/p`, '--remote-debugging-port=0',
  '--hide-scrollbars', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--ignore-gpu-blocklist', '--disable-gpu-sandbox', '--enable-features=Vulkan', '--use-gl=angle', '--use-angle=vulkan', '--enable-gpu',
  ...(gpu ? ['--disable-vulkan-surface', '--enable-unsafe-webgpu'] : []),
  `--window-size=${W},${H}`, 'about:blank']
const chrome = spawn(bin, flags, { stdio: 'ignore', env: (({ DISPLAY, ...e }) => e)(process.env) })
const pf = `${tmp}/p/DevToolsActivePort`
for (let i = 0; i < 200 && !existsSync(pf); i++) await sleep(100)
const port = readFileSync(pf, 'utf8').split('\n')[0]
const t = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((x) => x.type === 'page')
const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r))
let id = 0; const pend = new Map(); const errs = []
ws.onmessage = ({ data }) => { const m = JSON.parse(data); if (m.id) { pend.get(m.id)?.(m); pend.delete(m.id) }
  else if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description?.slice(0, 200))
  else if (m.method === 'Log.entryAdded') errs.push('LOG ' + m.params.entry.text?.slice(0, 200) + ' ' + (m.params.entry.url ?? ''))
  else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errs.push(m.params.args.map((a) => a.value ?? a.description).join(' ').slice(0, 200)) }
const send = (method, params = {}) => new Promise((r) => { pend.set(++id, r); ws.send(JSON.stringify({ id, method, params })) })
const ev = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.result?.value
await send('Runtime.enable'); await send('Page.enable'); await send('Log.enable')
await send('Emulation.setDeviceMetricsOverride', { width: +W, height: +H, deviceScaleFactor: 1, mobile: false })
log('nav', url); await send('Page.navigate', { url })
const t0 = Date.now()
while (!process.env.NOWAIT && Date.now() - t0 < 900_000) {
  await sleep(3000)
  const s = await ev(`(() => ({ loading: 'demoLoading' in (document.body?.dataset ?? {}), hud: document.querySelector('#hud')?.textContent?.slice(0, 90), shot: !!window.__DEMO_SHOT__ }))()`)
  log(JSON.stringify(s), errs.length ? JSON.stringify(errs.slice(-3)) : '')
  if (s && !s.loading && s.shot && !/…|\.\.\.$/.test(s.hud ?? '')) break
}
if (setupFile) { log('setup'); log('setup ->', JSON.stringify(await ev(`(async () => { ${readFileSync(setupFile, 'utf8')} })()`))) }
await ev(`(async()=>{ window.__DEMO_SHOT__?.setChrome(false); for (let i=0;i<8;i++) await new Promise(r=>requestAnimationFrame(r)); })()`)
log('settled frames'); await sleep(Number(process.env.SETTLE ?? 20000))
const cdp = { send: async (m, p) => { const r = await send(m, p); if (r.error) throw new Error(r.error.message); return r.result }, evalJs: async (e, a) => (await send('Runtime.evaluate', { expression: e, awaitPromise: !!a, returnByValue: true })).result?.result?.value }
writeFileSync(out, await screenshotPage(cdp, { webgpu: !!gpu, format: 'jpeg', quality: 90, width: +W, height: +H })); log('wrote', out, 'errors:', JSON.stringify(errs.slice(0, 6)))
ws.close(); chrome.kill('SIGKILL'); rmSync(tmp, { recursive: true, force: true }); process.exit(0)
