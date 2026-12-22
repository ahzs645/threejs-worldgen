"""Median-of-runs tables for forest-shot.mjs output.  python3 summarize.py sheet-webgpu.jsonl [sheet-webgl.jsonl ...]"""
import json
import statistics
import sys
from collections import defaultdict

TIERS = ['lod0', 'lod1', 'impostor']


def med(xs):
    xs = [x for x in xs if x is not None]
    return statistics.median(xs) if xs else None


def load(paths):
    rows = defaultdict(list)  # (backend, id, view) -> [view records]
    meta = defaultdict(list)
    for p in paths:
        for line in open(p):
            r = json.loads(line)
            if r.get('error'):
                print(f"<!-- {r['id']} run {r['run']} {r['backendFlag']}: {r['error']} -->")
                continue
            meta[(r['backendFlag'], r['id'])].append(r)
            for v in r['views']:
                v['_run'] = r['run']
                rows[(r['backendFlag'], r['id'], v['name'])].append(v)
    return rows, meta


def fmt_m(x):
    return '—' if x is None else (f'{x / 1e6:.2f}M' if x >= 1e5 else f'{x / 1e3:.0f}k' if x >= 1e3 else f'{x:.0f}')


def sheet(rows, meta):
    print('| backend | job | view | runs | fps (med) | fps runs | frame ms med / p95 | draws/frame | tris/frame | tree inst. T0 / T1 / T2 | in frustum T0 / T1 / T2 | tree tris (pool) | all scatter visible | ready s | errors |')
    print('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|')
    for (be, job, view), vs in rows.items():
        if view.startswith(('tier:', 'toggle:')):
            continue
        ms = meta[(be, job)]
        tt = [v['counters'].get('treeTiers', {}) for v in vs]
        inf = [v['counters'].get('treeInFrustum', {}) for v in vs]
        inst = ' / '.join(fmt_m(med([t.get(k, {}).get('instances', 0) for t in tt])) for k in TIERS)
        fr = ' / '.join(fmt_m(med([t.get(k, 0) for t in inf])) for k in TIERS)
        tris = med([sum(x.get('tris', 0) for x in t.values()) for t in tt])
        vis = med([sum(s['visible'] for s in v['counters'].get('scatters', [])) for v in vs])
        errs = sum(len(m.get('errors') or []) for m in ms)
        print(f"| {be} | {job} | {view} | {len(vs)} | **{med([v['fps'] for v in vs])}** | {', '.join(str(v['fps']) for v in vs)} | "
              f"{med([v['medianMs'] for v in vs])} / {med([v['p95Ms'] for v in vs])} | {med([v['drawsPerFrame'] for v in vs])} | "
              f"{fmt_m(med([v['trisPerFrame'] for v in vs]))} | {inst} | {fr} | {fmt_m(tris)} | {fmt_m(vis)} | "
              f"{med([m.get('readySec') for m in ms])} | {errs} |")


def tiers(rows):
    """Per-tier marginal cost: median frame ms per state, minus the 'none' state, normalised per 10k tree instances."""
    by = defaultdict(lambda: defaultdict(list))
    for (be, job, view), vs in rows.items():
        if view.startswith('tier:'):
            for v in vs:
                by[(be, job)][view[5:]].append(v)
    for (be, job), states in by.items():
        base = med([v['medianMs'] for v in states.get('none', [])])
        print(f'\n**{job} · {be}** — baseline (scatter hidden) {base} ms median frame, n={len(states.get("none", []))}\n')
        print('| state | n | frame ms (med) | Δ vs none ms (paired med) | tree instances | tree tris | draws/frame | tris/frame | ms per 10k inst. | ms per 1M tris | gen ms (tiles) | refresh ms |')
        print('|---|---|---|---|---|---|---|---|---|---|---|---|')
        for st, vs in states.items():
            fms = med([v['medianMs'] for v in vs])
            inst = med([sum(x.get('instances', 0) for x in v['counters'].get('treeTiers', {}).values()) for v in vs])
            tris = med([sum(x.get('tris', 0) for x in v['counters'].get('treeTiers', {}).values()) for v in vs])
            none_by = {(v['_run'], v.get('cycle')): v['medianMs'] for v in states.get('none', [])}
            pairs = [v['medianMs'] - none_by[(v['_run'], v.get('cycle'))] for v in vs if (v['_run'], v.get('cycle')) in none_by]
            d = med(pairs)
            per10k = None if d is None or not inst else d / inst * 1e4
            per1m = None if d is None or not tris else d / tris * 1e6
            gen = med([v['pump'][0]['genMs'] for v in vs if v.get('pump')])
            tiles = med([v['pump'][0]['tiles'] for v in vs if v.get('pump')])
            ref = med([v['pump'][0]['refreshMs'] for v in vs if v.get('pump')])
            # Paired deltas (state vs the 'none' sample of the same run+cycle) are less sensitive to load drift.
            print(f"| {st} | {len(vs)} | {fms} | {None if d is None else round(d, 2)} | {fmt_m(inst)} | {fmt_m(tris)} | "
                  f"{med([v['drawsPerFrame'] for v in vs])} | {fmt_m(med([v['trisPerFrame'] for v in vs]))} | "
                  f"{None if per10k is None else round(per10k, 2)} | {None if per1m is None else round(per1m, 3)} | {gen} ({tiles}) | {ref} |")


def fps_drop_at_60(ms):
    """fps lost when `ms` of frame time is added to a 60 fps (16.67 ms) frame."""
    return None if ms is None else 60 - 1000 / (1000 / 60 + ms)


def r2(x, n=2):
    return '—' if x is None else round(x, n)


def toggles(rows):
    """Paired visible/hidden toggle: per forced state, median over runs of the paired frame-ms delta, per 10k instances."""
    by = defaultdict(lambda: defaultdict(list))
    for (be, job, view), vs in rows.items():
        if view.startswith('toggle:'):
            by[(be, job)][view[7:]].extend(vs)
    for (be, job), states in by.items():
        print(f'\n**{job} · {be}** (paired scatter visible/hidden windows; medians over runs)\n')
        print('| state | runs | tree instances (tier) | in frustum | tree tris | on / off ms | Δ ms | on / off GPU ms | Δ GPU ms (runs) | ms per 10k inst. | GPU ms per 10k | fps drop per 10k @60 (GPU) | gen s (tiles) | refresh ms |')
        print('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|')
        for st, vs in states.items():
            tt = [v['counters'].get('treeTiers', {}) for v in vs]
            inst = med([sum(x.get('instances', 0) for x in t.values()) for t in tt])
            tiers_ = '+'.join(sorted({k for t in tt for k, x in t.items() if x.get('instances')}))
            inf = med([sum(v['counters'].get('treeInFrustum', {}).values()) for v in vs])
            tris = med([sum(x.get('tris', 0) for x in t.values()) for t in tt])
            d, dg = med([v['dMs'] for v in vs]), med([v.get('dGpu') for v in vs])
            dg = dg or None  # 0 = no GPU timer samples
            p10 = None if d is None or not inst else d / inst * 1e4
            g10 = None if dg is None or not inst else dg / inst * 1e4
            pumps = [v['pump'][0] if isinstance(v.get('pump'), list) else v.get('pump') for v in vs]
            pumps = [p for p in pumps if isinstance(p, dict)]
            gen = med([p.get('genMs') for p in pumps])
            print(f"| {st} | {len(vs)} | {fmt_m(inst)} ({tiers_}) | {fmt_m(inf)} | {fmt_m(tris)} | "
                  f"{r2(med([v['onMs'] for v in vs]), 1)} / {r2(med([v['offMs'] for v in vs]), 1)} | {r2(d)} | "
                  f"{r2(med([v.get('onGpu') for v in vs]))} / {r2(med([v.get('offGpu') for v in vs]))} | **{r2(dg)}** ({', '.join(str(r2(v.get('dGpu'))) for v in vs)}) | "
                  f"{r2(p10)} | **{r2(g10)}** | {r2(fps_drop_at_60(g10), 1)} | "
                  f"{r2(None if gen is None else gen / 1000, 1)} ({med([p.get('tiles') for p in pumps])}) | {r2(med([p.get('refreshMs') for p in pumps]), 1)} |")


if __name__ == '__main__':
    rows, meta = load(sys.argv[1:])
    sheet(rows, meta)
    tiers(rows)
    toggles(rows)
