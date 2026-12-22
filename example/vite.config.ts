import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { execSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { cpSync, createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, extname, join, relative, resolve, sep } from 'node:path'

/** Every source .html under `dir`, recursively, as absolute paths (Rollup accepts a list of HTML entries). */
const SKIP_DIRS = new Set(['dist', 'public', 'node_modules', '.git'])
const htmlPages = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? SKIP_DIRS.has(e.name)
        ? []
        : htmlPages(join(dir, e.name))
      : e.name.endsWith('.html')
        ? [join(dir, e.name)]
        : []
  )

const root = fileURLToPath(new URL('.', import.meta.url))

/**
 * Demos used to sit flat in example/ and READMEs already on npm link them there, so each grouped page also gets a
 * redirect at its old flat URL (`demo/r3f.html` to `demo/grass/react/r3f.html`). A real page of that name wins.
 */
const flatRedirects = (): Plugin => ({
  name: 'flat-redirects',
  apply: 'build',
  generateBundle() {
    for (const page of htmlPages(root)) {
      const to = relative(root, page).split(sep).join('/')
      const fileName = basename(page)
      if (!to.includes('/') || existsSync(join(root, fileName))) continue
      this.emitFile({
        type: 'asset',
        fileName,
        source: `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta http-equiv="refresh" content="0; url=${to}" />
    <title>Moved to ${to}</title>
  </head>
  <body>
    <p>This demo now lives at <a href="${to}">${to}</a>.</p>
  </body>
</html>
`
      })
    }
  }
})

/**
 * The dev server mirrors the published site's layout, so links behave the same under `npm run dev`: the homepage at
 * `/`, each package's lander at `/<short>/` (rendered on request by landing/build.mjs, re-imported when landing/ changes),
 * the demos at `/demo/` (Vite's base while serving), media at `/media/` (landing/media/ first, then media/, the same order
 * landing/build.mjs copies them), TypeDoc at `/docs/` once `npm run docs` has built it, and the landing assets. Demo URLs
 * from before the move (`/demos.html`) redirect to `/demo/demos.html`.
 */
const repo = fileURLToPath(new URL('..', import.meta.url))
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.glb': 'model/gltf-binary',
  '.bin': 'application/octet-stream',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml'
}
const SITE_DIRS: Record<string, string[]> = {
  media: ['landing/media', 'media'],
  docs: ['site/docs'],
  '': ['landing'] // site.css and the icons
}
/** The first file at `rel` inside one of `dirs` (a directory means its index.html), never outside them. */
const fileIn = (dirs: string[], rel: string) =>
  dirs
    .map((d) => {
      const dir = join(repo, d)
      const f = resolve(dir, `.${rel}`)
      if (f !== dir && !f.startsWith(dir + sep)) return undefined
      return existsSync(f) && statSync(f).isDirectory() ? join(f, 'index.html') : f
    })
    .find((f) => f && existsSync(f) && statSync(f).isFile())
const landingVersion = () =>
  Math.max(
    ...['landing', 'landing/packages'].flatMap((d) =>
      readdirSync(join(repo, d))
        .filter((f) => f.endsWith('.mjs'))
        .map((f) => statSync(join(repo, d, f)).mtimeMs)
    )
  )
const devSite = (): Plugin => ({
  name: 'dev-site',
  apply: 'serve',
  configureServer(server) {
    // Registered directly (not returned as a post hook), so it runs before Vite's base check would 404 these paths.
    server.middlewares.use(async (req, res, next) => {
      try {
        const [rawPath, query = ''] = (req.url ?? '/').split('?')
        const path = decodeURIComponent(rawPath)
        if (path === '/demo' || path.startsWith('/demo/') || path.startsWith('/@')) return next()
        const send = (status: number, type: string, body: string) => {
          res.statusCode = status
          res.setHeader('Content-Type', type)
          res.end(body)
        }
        const top = path.split('/')[1]
        if (path === '/site.webmanifest') {
          const { manifest } = await import(
            `${pathToFileURL(join(repo, 'landing/build.mjs')).href}?v=${landingVersion()}`
          )
          return send(200, 'application/manifest+json', manifest())
        }
        // Landing pages: '/' and '/<short>/' ('/<short>' redirects to the slash form, as GitHub Pages does).
        const short = /^\/([\w-]+)(\/(index\.html)?)?$/.exec(path)
        if (path === '/' || path === '/index.html' || short) {
          const { page } = await import(`${pathToFileURL(join(repo, 'landing/build.mjs')).href}?v=${landingVersion()}`)
          const html = page(short && short[1] !== 'index' ? `${short[1]}/index.html` : 'index.html')
          if (html && short && !short[2]) {
            res.writeHead(302, { Location: `${path}/${query ? `?${query}` : ''}` })
            return res.end()
          }
          if (html) return send(200, TYPES['.html'], html)
        }
        const [dirs, rel] =
          top in SITE_DIRS && top ? [SITE_DIRS[top], path.slice(top.length + 1)] : [SITE_DIRS[''], path]
        const file = fileIn(dirs, rel)
        if (file) {
          res.setHeader('Content-Type', TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream')
          res.setHeader('Content-Length', statSync(file).size)
          return createReadStream(file).pipe(res)
        }
        if (top === 'docs')
          return send(404, TYPES['.txt'], 'The API docs are not built yet. Run `npm run docs`, then reload.\n')
        // A demo URL from before the dev server moved the demos under /demo/.
        if (fileIn(['example'], path) && top !== 'media') {
          res.writeHead(302, { Location: `/demo${path}${query ? `?${query}` : ''}` })
          return res.end()
        }
        next()
      } catch (e) {
        next(e)
      }
    })
  }
})

/**
 * Blender-exported WFC tilesets (gitignored, built by scripts/blender/cfg_export.py and wfc_tiles.py) served at
 * /assets/cfg/, /assets/wfc/ and /assets/glb/ in dev, so the WFC demos find them without the /@fs/ fallback.
 */
const BLENDER_ASSETS: Record<string, string> = {
  '/assets/cfg': fileURLToPath(new URL('../scripts/blender/assets/cfg/', import.meta.url)),
  '/demo/assets/cfg': fileURLToPath(new URL('../scripts/blender/assets/cfg/', import.meta.url)),
  '/assets/wfc': fileURLToPath(new URL('../scripts/blender/assets/wfc/', import.meta.url)),
  '/demo/assets/wfc': fileURLToPath(new URL('../scripts/blender/assets/wfc/', import.meta.url)),
  '/assets/catalog': fileURLToPath(new URL('../scripts/blender/assets/catalog/', import.meta.url)),
  '/demo/assets/catalog': fileURLToPath(new URL('../scripts/blender/assets/catalog/', import.meta.url)),
  '/assets/glb': fileURLToPath(new URL('../scripts/blender/assets/glb/', import.meta.url)),
  '/demo/assets/glb': fileURLToPath(new URL('../scripts/blender/assets/glb/', import.meta.url))
}
const ASSET_TYPES: Record<string, string> = {
  '.json': 'application/json',
  '.glb': 'model/gltf-binary',
  '.bin': 'application/octet-stream',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg'
}
/** True for a Git LFS pointer file: a checkout without `git lfs pull` (CI, fresh worktrees) has these, not assets. */
const isLfsPointer = (file: string): boolean => {
  const st = statSync(file)
  return st.isFile() && st.size < 200 && readFileSync(file, 'latin1').startsWith('version https://git-lfs')
}
const devBlenderAssets = (): Plugin => ({
  name: 'dev-blender-assets',
  apply: 'serve',
  configureServer(server) {
    for (const [mount, dir] of Object.entries(BLENDER_ASSETS)) {
      server.middlewares.use(mount, (req, res, next) => {
        const path = decodeURIComponent((req.url ?? '').split('?')[0])
        const type = ASSET_TYPES[extname(path).toLowerCase()]
        const file = type && resolve(dir, `.${path}`)
        if (!file?.startsWith(dir)) return next()
        // A missing asset or an unpulled Git LFS pointer is a 404, not Vite's HTML fallback parsed as JSON.
        if (!existsSync(file) || isLfsPointer(file)) {
          res.statusCode = 404
          return res.end()
        }
        res.setHeader('Content-Type', type)
        res.setHeader('Content-Length', statSync(file).size)
        createReadStream(file).pipe(res)
      })
    }
  }
})
// Copies into the resolved build output (`--outDir ../site/demo` for build:site), not a hard-coded example/dist.
const copyBlenderAssets = (): Plugin => {
  let outDir = join(root, 'dist')
  return {
    name: 'copy-blender-assets',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir)
    },
    closeBundle() {
      for (const key of ['cfg', 'wfc', 'catalog', 'glb']) {
        const srcDir = BLENDER_ASSETS[`/assets/${key}`]
        if (srcDir && existsSync(srcDir)) {
          cpSync(srcDir, join(outDir, 'assets', key), { recursive: true, filter: (f) => !isLfsPointer(f) })
        }
      }
    }
  }
}

const src = (p: string) => fileURLToPath(new URL(`../packages/${p}`, import.meta.url))
const packages = [
  'heightfield',
  'biomes',
  'scatter',
  'trees',
  'water',
  'particles',
  'weathering',
  'fauna',
  'city',
  'props',
  'vehicles',
  'sky',
  'grass',
  'ragdoll',
  'character',
  'crowd',
  'wave-function-collapse',
  'worldgen'
]
/**
 * What the PGMaps scene page reports as its capture reply's `version`: `pgmaps-scene <version>+<commit>`. A release
 * build (`.github/workflows/pgmaps-release.yml`) passes the tag's version in `PGMAPS_SCENE_VERSION`; any other build
 * reports the threejs-worldgen package version marked `-dev`. The commit is this checkout's, `-dirty` with uncommitted
 * changes to tracked files.
 */
function pgmapsSceneVersion(): string {
  const git = (args: string) =>
    execSync(`git ${args}`, {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      stdio: ['ignore', 'pipe', 'ignore']
    })
      .toString()
      .trim()
  let commit = 'unknown'
  try {
    commit = git('rev-parse --short HEAD') + (git('status --porcelain --untracked-files=no') ? '-dirty' : '')
  } catch {
    // not a git checkout
  }
  const pkg = JSON.parse(readFileSync(new URL('../packages/worldgen/package.json', import.meta.url), 'utf8'))
  return `pgmaps-scene ${process.env.PGMAPS_SCENE_VERSION || `${pkg.version}-dev`}+${commit}`
}

// `PGMAPS_SCENE_ONLY=1` builds the PGMaps scene page alone, without public/ (its textures are other demos', and local
// scene packages there must never ship): the release workflow zips that build.
const pgmapsOnly = process.env.PGMAPS_SCENE_ONLY === '1'
// `PGMAPS_SCENE_WORKER=1` (npm run build:pgmaps-worker) builds the same scene as a worker PGMaps starts itself
// (pgmaps-worker.ts), to pgmaps-engine.js: PGMaps builds it from its vendor/threejs-worldgen submodule.
const pgmapsWorker = process.env.PGMAPS_SCENE_WORKER === '1'

const name = (dir: string) => (dir === 'worldgen' ? 'threejs-worldgen' : `threejs-${dir}`)

export default defineConfig(({ command }) => ({
  // The site serves the demos at /demo/, so the dev server does too (the build sets its own relative base).
  base: command === 'serve' ? '/demo/' : undefined,
  // (the PGMaps builds hold that page or worker alone: no redirects, no other demos' assets)
  plugins:
    pgmapsOnly || pgmapsWorker
      ? [react()]
      : [react(), flatRedirects(), devBlenderAssets(), copyBlenderAssets(), devSite()],
  define: { __WORLDGEN_VERSION__: JSON.stringify(pgmapsSceneVersion()) },
  ...(pgmapsOnly || pgmapsWorker ? { publicDir: false as const } : {}),
  // Demos run straight from each package's src/, so edits show up without a build.
  resolve: {
    alias: [
      { find: /^threejs-biomes\/worker(\?worker)?$/, replacement: src('biomes/src/worker.ts') + '$1' },
      { find: /^threejs-city\/worker(\?worker)?$/, replacement: src('city/src/worker.ts') + '$1' },
      { find: /^threejs-wave-function-collapse\/core$/, replacement: src('wave-function-collapse/src/core.ts') },
      ...packages.flatMap((dir) => [
        { find: new RegExp(`^${name(dir)}/react$`), replacement: src(`${dir}/src/react.tsx`) },
        { find: new RegExp(`^${name(dir)}$`), replacement: src(`${dir}/src/index.ts`) }
      ])
    ]
  },
  // Listen on all interfaces and allow all hostnames (LAN IP, Tailscale, localhost, reverse proxies).
  // 8460 is deliberately far from Vite's 5173 so this server never collides with another project;
  // strictPort fails loudly rather than drifting to another port.
  server: { host: true, port: 8460, strictPort: true, allowedHosts: true },
  preview: { host: true, port: 8460, strictPort: true, allowedHosts: true },
  worker: { format: 'es' },
  build: {
    target: 'esnext',
    // (a worker has no document for module preloads to add links to)
    ...(pgmapsWorker ? { modulePreload: false as const } : {}),
    rollupOptions: pgmapsWorker
      ? {
          input: { 'pgmaps-engine': join(root, 'pgmaps-worker.ts') },
          output: { entryFileNames: '[name].js' }
        }
      : {
          // Every page under example/, recursively: demos are grouped <package>/<vanilla|react>/<page>.html.
          input: pgmapsOnly ? [join(root, 'pgmaps-scene.html')] : htmlPages(root)
        }
  }
}))
