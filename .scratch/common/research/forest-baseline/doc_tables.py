"""Doc tables for forest-baseline.md: WebGPU and WebGL side by side, medians of runs.
python3 doc_tables.py capped sheet-webgpu.jsonl sheet-webgl.jsonl [rerun-webgpu.jsonl]
python3 doc_tables.py uncapped uncapped-webgpu.jsonl uncapped-webgl.jsonl
python3 doc_tables.py toggle toggle-webgpu.jsonl toggle-webgl.jsonl"""
import json
import statistics
import sys
from collections import defaultdict

ORDER = ['gallery', 'gallery-imp', 'world', 'world-imp', 'world-forest', 'world-forest-imp', 'city', 'vehicles',
         'vehicles-imp', 'fauna', 'heightfield', 'heightfield-imp', 'planet', 'world-orbit']
TIERS = ['lod0', 'lod1', 'impostor']


def med(xs):
    xs = [x for x in xs if x is not None]
    return statistics.median(xs) if xs else None


def m(x):
    if x is None:
        return '—'
    return f'{x / 1e6:.1f}M' if x >= 1e6 else f'{x / 1e3:.0f}k' if x >= 1e3 else f'{x:.0f}'


def d1(x):
    return '—' if x is None else f'{x:.1f}'.rstrip('0').rstrip('.')


def n(x):
    return '—' if x is None else f'{x:.0f}' if x < 1e4 else f'{x / 1e3:.1f}k'


def load(paths):
    rows = defaultdict(list)
    for p in paths:
        for line in open(p):
            r = json.loads(line)
            if r.get('error'):
                continue
            for v in r['views']:
                if ':' in v['name']:
                    continue
                v['_ready'] = r.get('readySec')
                rows[(r['backendFlag'], r['id'], v['name'])].append(v)
    return rows


def trees(vs):
    tt = [v['counters'].get('treeTiers', {}) for v in vs]
    inf = [v['counters'].get('treeInFrustum', {}) for v in vs]
    ring = [med([t.get(k, {}).get('instances', 0) for t in tt]) for k in TIERS]
    fr = [med([t.get(k, 0) for t in inf]) for k in TIERS]
    ct = [v['counters'].get('cityTrees') for v in vs if v['counters'].get('cityTrees')]
    s = ' / '.join(f'{n(a)} ({n(b)})' if a else '0' for a, b in zip(ring, fr))
    if ct:
        s += f"; city trees {n(med([c['instances'] for c in ct]))}"
    return s if any(ring) or ct else '—'


def keyset(rows):
    seen = []
    for (be, job, view) in rows:
        if (job, view) not in seen:
            seen.append((job, view))
    return sorted(seen, key=lambda jv: (ORDER.index(jv[0]) if jv[0] in ORDER else 99))


def capped(rows):
    print('| job · view | WebGPU fps (runs) | WebGL fps (runs) | tree instances T0 / T1 / T2, in ring (in frustum) | tree triangles (pools) | triangles / frame GPU · GL | draws / frame GPU · GL |')
    print('|---|---|---|---|---|---|---|')
    for job, view in keyset(rows):
        g, l = rows.get(('webgpu', job, view), []), rows.get(('webgl', job, view), [])
        f = lambda vs: '—' if not vs else f"**{med([v['fps'] for v in vs])}** ({', '.join(str(v['fps']) for v in vs)})"
        tt = g or l
        tris = med([sum(x.get('tris', 0) for x in v['counters'].get('treeTiers', {}).values()) for v in tt])
        print(f"| {job} · {view} | {f(g)} | {f(l)} | {trees(tt)}{' · GL ' + trees(l) if g and l and trees(g) != trees(l) else ''} | {m(tris)} | "
              f"{m(med([v['trisPerFrame'] for v in g]))} · {m(med([v['trisPerFrame'] for v in l]))} | "
              f"{d1(med([v['drawsPerFrame'] for v in g]))} · {d1(med([v['drawsPerFrame'] for v in l]))} |")


def uncapped(rows):
    """GPU ms per frame (three's timestamp queries, all render passes); uncapped frame time is not shown (see doc)."""
    print('| job · view | WebGPU GPU ms, median (runs) | WebGL GPU ms, median (runs) | tree instances T0 / T1 / T2 (in frustum) | triangles / frame | draws / frame GPU · GL |')
    print('|---|---|---|---|---|---|')
    for job, view in keyset(rows):
        g, l = rows.get(('webgpu', job, view), []), rows.get(('webgl', job, view), [])
        gm = lambda vs: '—' if not vs or med([v.get('gpuMs') for v in vs]) is None else \
            f"**{med([v.get('gpuMs') for v in vs]):.1f}** ({', '.join(f'{v.get(chr(103) + 'puMs'):.1f}' for v in vs)})"
        print(f"| {job} · {view} | {gm(g)} | {gm(l)} | {trees(g or l)} | {m(med([v['trisPerFrame'] for v in (g or l)]))} | "
              f"{d1(med([v['drawsPerFrame'] for v in g]))} · {d1(med([v['drawsPerFrame'] for v in l]))} |")


if __name__ == '__main__' and sys.argv[1] != 'toggle':
    rows = load(sys.argv[2:])
    {'capped': capped, 'uncapped': uncapped}[sys.argv[1]](rows)


PLAN = {'default': 'as shipped (`?impostors`)', 't0': 'T0 full mesh', 't1': 'T1 today (simplified mesh)',
        't2': 'T2 impostor', 't1@700': 'T1 today, ring to 700 m', 't2@1500': 'T2 impostor, ring to 1.5 km (plan)'}


def toggle(paths):
    by = defaultdict(lambda: defaultdict(list))
    for p in paths:
        for line in open(p):
            r = json.loads(line)
            if r.get('error'):
                continue
            for v in r['views']:
                if v['name'].startswith('toggle:'):
                    by[r['backendFlag']][v['name'][7:]].append(v)
    for be, states in by.items():
        print(f'\n**{"WebGPU" if be == "webgpu" else "WebGL (`?webgl`)"}**, heightfield ground view, 3 runs\n')
        print('| state | trees in ring (in frustum) | pool triangles | Δ GPU ms, median (runs) | **GPU ms per 10k trees** | µs per tree | GPU ms per 1M pool tris | fps drop per 10k at 60 fps | Δ frame ms (median) |')
        print('|---|---|---|---|---|---|---|---|---|')
        for st, vs in states.items():
            inst = med([sum(x.get('instances', 0) for x in v['counters'].get('treeTiers', {}).values()) for v in vs])
            inf = med([sum(v['counters'].get('treeInFrustum', {}).values()) for v in vs])
            tris = med([sum(x.get('tris', 0) for x in v['counters'].get('treeTiers', {}).values()) for v in vs])
            dg = med([v.get('dGpu') for v in vs])
            runs = ', '.join(f"{v.get('dGpu'):.2f}" for v in vs)
            p10 = dg / inst * 1e4
            drop = 60 - 1000 / (1000 / 60 + p10) if p10 > 0 else 0
            noise = dg < 1.2  # inside the run-to-run spread of the near-zero states
            mesh = tris / inst > 100
            p10s = f'≈ 0 (≤ {max(abs(v.get("dGpu")) for v in vs) / inst * 1e4:.1f})' if noise else f'{p10:.1f}'
            print(f"| {PLAN.get(st, st)} | {n(inst)} ({n(inf)}) | {m(tris)} | **{dg:.2f}** ({runs}) | **{p10s}** | "
                  f"{'≈ 0' if noise else f'{dg / inst * 1e3:.2f}'} | {f'{dg / tris * 1e6:.2f}' if mesh and not noise else '—'} | "
                  f"{0 if noise else round(drop)} | {med([v['dMs'] for v in vs]):.1f} |")


if __name__ == '__main__' and sys.argv[1] == 'toggle':
    toggle(sys.argv[2:])
