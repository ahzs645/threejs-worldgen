// Pure helpers for the demo viewer (example/viewer.html): the demo list, the import graph a demo pulls in, and
// go-to-definition across that graph. Paths are repo-rooted posix paths ('/example/grass/react/r3f.tsx',
// '/packages/grass/src/index.ts'). No DOM or Vite here, so example/viewer-source.test.ts runs it under node.

/** One demo: its package, a short name and the page of each variant, relative to example/. */
export type Demo = { pkg: string; name: string; vanilla?: string; react?: string }
export type Variant = 'vanilla' | 'react'
/** React Three Fiber first: it's the primary variant of every demo, plain three.js the secondary one. */
export const VARIANTS: Variant[] = ['react', 'vanilla']

// Pages under example/ that are not demos: the index, the viewer itself and redirect stubs.
const NOT_DEMOS = new Set(['index.html', 'demos.html', 'viewer.html', 'population.html', 'population-r3f.html'])

/**
 * Pairs the pages under example/ ('grass/react/corn-r3f.html', 'world.html') into demos. `<pkg>/vanilla/<name>.html`
 * and `<pkg>/react/<name>-r3f.html` are one demo; the grass pair `index.html` + `r3f.html` is named after the package.
 * Top-level pages belong to worldgen. Sorted by package, the package's own demo first.
 */
export function listDemos(pages: string[]): Demo[] {
  const byKey = new Map<string, Demo>()
  for (const page of pages) {
    if (NOT_DEMOS.has(page)) continue
    const parts = page.split('/')
    const [pkg, variant] = parts.length === 3 ? [parts[0], parts[1]] : parts.length === 1 ? ['worldgen', 'vanilla'] : []
    if (!pkg || (variant !== 'vanilla' && variant !== 'react')) continue
    const base = (parts.at(-1) ?? '').replace(/\.html$/, '').replace(/-?r3f$/, '')
    const name = !base || base === 'index' ? pkg : base
    const key = `${pkg}/${name}`
    const demo = byKey.get(key) ?? { pkg, name }
    demo[variant] = page
    byKey.set(key, demo)
  }
  const rank = (d: Demo) => (d.name === d.pkg ? 0 : 1)
  return [...byKey.values()].sort(
    (a, b) => a.pkg.localeCompare(b.pkg) || rank(a) - rank(b) || a.name.localeCompare(b.name)
  )
}

const dirOf = (path: string) => path.slice(0, path.lastIndexOf('/'))
const normalize = (path: string) => {
  const out: string[] = []
  for (const part of path.split('/')) {
    if (part === '..') out.pop()
    else if (part !== '.' && part !== '') out.push(part)
  }
  return `/${out.join('/')}`
}

/**
 * The file an import specifier points at, or undefined for an npm dependency (three, react) or a missing file.
 * Relative specifiers resolve like TypeScript's bundler mode; `threejs-<pkg>[/<entry>]` maps to that package's src/,
 * as example/vite.config.ts aliases it. Vite queries (`?worker`) are dropped.
 */
export function resolveImport(spec: string, from: string, has: (path: string) => boolean): string | undefined {
  const bare = spec.split('?')[0]
  let base: string
  if (bare.startsWith('.')) base = normalize(`${dirOf(from)}/${bare}`)
  else if (bare.startsWith('/')) base = normalize(bare)
  else {
    const m = /^threejs-([\w-]+?)(?:\/([\w-]+))?$/.exec(bare)
    if (!m || !has(`/packages/${m[1]}/src/index.ts`)) return undefined
    base = `/packages/${m[1]}/src/${m[2] ?? 'index'}`
  }
  const stem = base.replace(/\.[jt]sx?$/, '')
  return [base, `${stem}.ts`, `${stem}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find(has)
}

const IMPORT_RE =
  /\bfrom\s*['"]([^'"\n]+)['"]|\bimport\s*\(?\s*['"]([^'"\n]+)['"]|new URL\(\s*['"]([^'"\n]+)['"]\s*,\s*import\.meta\.url/g
const SCRIPT_RE = /<script\b[^>]*\bsrc=["']([^"']+)["']/g

/** The local files `path` imports (an HTML page: its module scripts), resolved against `has`. */
export function localDeps(path: string, code: string, has: (path: string) => boolean): string[] {
  const re = path.endsWith('.html') ? SCRIPT_RE : IMPORT_RE
  const out = new Set<string>()
  for (const m of code.matchAll(re)) {
    const spec = m[1] ?? m[2] ?? m[3]
    if (/^[a-z]+:/i.test(spec)) continue
    const dep = resolveImport(spec, path, has)
    if (dep && dep !== path) out.add(dep)
  }
  return [...out]
}

/**
 * Everything `entry` reaches through local imports, loaded with `load` (one call per file, a level at a time in
 * parallel). `has` says which paths exist, so unresolvable specifiers never trigger a load.
 */
export async function loadGraph(
  entry: string,
  has: (path: string) => boolean,
  load: (path: string) => Promise<string>
): Promise<Map<string, string>> {
  const files = new Map<string, string>()
  let level = [entry]
  while (level.length) {
    const codes = await Promise.all(level.map(load))
    const next = new Set<string>()
    level.forEach((path, i) => {
      files.set(path, codes[i])
    })
    level.forEach((path, i) => {
      for (const dep of localDeps(path, codes[i], has)) if (!files.has(dep)) next.add(dep)
    })
    level = [...next]
  }
  return files
}

/** One binding an import statement creates: `local` names `imported` ('default', '*' or an export name) of `spec`. */
export type Binding = { local: string; imported: string; spec: string }

const IMPORT_DECL_RE = /\bimport\s+(?:type\s+)?([\w$*{}\s,]+?)\s+from\s*['"]([^'"\n]+)['"]/g

/** The bindings of every `import ... from` in `code`. */
export function importBindings(code: string): Binding[] {
  const out: Binding[] = []
  for (const [, clause, spec] of code.matchAll(IMPORT_DECL_RE)) {
    const braces = /\{([^}]*)\}/.exec(clause)
    const head = clause.replace(/\{[^}]*\}/, '').trim()
    for (const part of head
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)) {
      const ns = /^\*\s*as\s+([\w$]+)$/.exec(part)
      out.push(ns ? { local: ns[1], imported: '*', spec } : { local: part, imported: 'default', spec })
    }
    for (const item of braces?.[1].split(',') ?? []) {
      const m = /^\s*(?:type\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(item)
      if (m) out.push({ local: m[2] ?? m[1], imported: m[1], spec })
    }
  }
  return out
}

const esc = (s: string) => s.replace(/\$/g, '\\$')
const DECL =
  '(?:declare\\s+)?(?:default\\s+)?(?:async\\s+)?(?:abstract\\s+)?(?:function\\s*\\*?|class|const|let|var|interface|type|enum|namespace)\\s+'

/** Offset of the declaration of `name` in `code` (exported or not), or -1. */
export function findDeclaration(code: string, name: string): number {
  const m = new RegExp(`^[ \\t]*(?:export\\s+)?${DECL}(${esc(name)})\\b`, 'm').exec(code)
  return m ? m.index + m[0].length - name.length : -1
}

/** A place in a file: the path and a character offset. */
export type Location = { path: string; offset: number }

/**
 * Where module `path` defines export `name` ('default' for the default export), following `export { a as b }`,
 * `export { a } from` and `export * from` through `files`.
 */
export function findExport(
  files: Map<string, string>,
  path: string,
  name: string,
  seen = new Set<string>()
): Location | undefined {
  const code = files.get(path)
  if (code === undefined || seen.has(`${path}#${name}`)) return undefined
  seen.add(`${path}#${name}`)
  const has = (p: string) => files.has(p)
  if (name === 'default') {
    const i = code.search(/^[ \t]*export\s+default\b/m)
    return i >= 0 ? { path, offset: code.indexOf('default', i) } : undefined
  }
  const own = new RegExp(`^[ \\t]*export\\s+${DECL}(${esc(name)})\\b`, 'm').exec(code)
  if (own) return { path, offset: own.index + own[0].length - name.length }
  for (const m of code.matchAll(/\bexport\s+(?:type\s+)?\{([^}]*)\}(?:\s*from\s*['"]([^'"\n]+)['"])?/g)) {
    for (const item of m[1].split(',')) {
      const parts = /^\s*(?:type\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(item)
      if (!parts || (parts[2] ?? parts[1]) !== name) continue
      if (!m[2]) {
        const i = findDeclaration(code, parts[1])
        return { path, offset: i >= 0 ? i : (m.index ?? 0) }
      }
      const target = resolveImport(m[2], path, has)
      return (target && findExport(files, target, parts[1], seen)) || { path, offset: m.index ?? 0 }
    }
  }
  for (const m of code.matchAll(/\bexport\s+\*\s+from\s*['"]([^'"\n]+)['"]/g)) {
    const target = resolveImport(m[1], path, has)
    const hit = target && findExport(files, target, name, seen)
    if (hit) return hit
  }
  return undefined
}

/**
 * Go-to-definition for the identifier or import string at `offset` in `path`: an import specifier opens that file,
 * an imported name (or `ns.name` for `import * as ns`) jumps to its export, and anything else to a declaration in the
 * same file. Undefined when the target is outside `files` (three, react).
 */
export function definitionAt(files: Map<string, string>, path: string, offset: number): Location | undefined {
  const code = files.get(path)
  if (code === undefined) return undefined
  const has = (p: string) => files.has(p)
  // Inside a quoted import specifier: open the file it names.
  const lineStart = code.lastIndexOf('\n', offset - 1) + 1
  const lineEnd = code.indexOf('\n', offset) >>> 0
  const line = code.slice(lineStart, lineEnd)
  for (const m of line.matchAll(/(['"])([^'"]+)\1/g)) {
    const start = lineStart + (m.index ?? 0)
    if (offset > start && offset < start + m[0].length && /\b(from|import)\b|import\.meta\.url/.test(line)) {
      const target = resolveImport(m[2], path, has)
      return target ? { path: target, offset: 0 } : undefined
    }
  }
  const word = /[\w$]+$/.exec(code.slice(0, offset))?.[0] ?? ''
  const rest = /^[\w$]*/.exec(code.slice(offset))?.[0] ?? ''
  const name = word + rest
  if (!name || /^\d/.test(name)) return undefined
  const start = offset - word.length
  const bindings = importBindings(code)
  // `ns.name` where ns is `import * as ns`.
  const owner = /([\w$]+)\s*\.\s*$/.exec(code.slice(0, start))?.[1]
  const ns = owner && bindings.find((b) => b.local === owner && b.imported === '*')
  if (ns) {
    const target = resolveImport(ns.spec, path, has)
    return target ? findExport(files, target, name) : undefined
  }
  if (owner) return undefined // a property of something else
  const binding = bindings.find((b) => b.local === name)
  if (binding) {
    const target = resolveImport(binding.spec, path, has)
    if (!target) return undefined
    return binding.imported === '*' ? { path: target, offset: 0 } : findExport(files, target, binding.imported)
  }
  const i = findDeclaration(code, name)
  return i >= 0 ? { path, offset: i } : undefined
}
