"""GPU/CPU load over a time window from sampler.sh's gpu-load.log.  python3 load.py gpu-load.log T0 T1"""
import re, statistics, sys
rows = []
for line in open(sys.argv[1]):
    m = re.match(r'(\d+) 0, (\d+) %, \d+ MiB 1, (\d+) %, \d+ MiB\s+load=([\d.]+) \w+=(\d+)', line)
    if m:
        rows.append(tuple(float(x) for x in m.groups()))
t0, t1 = float(sys.argv[2]), float(sys.argv[3])
w = [r for r in rows if t0 <= r[0] <= t1]
q = lambda i: (statistics.median(r[i] for r in w), min(r[i] for r in w), max(r[i] for r in w))
print(f'n={len(w)} gpu0 util med/min/max {q(1)} gpu1 {q(2)} loadavg {q(3)} chrome-gpu procs {q(4)}')
