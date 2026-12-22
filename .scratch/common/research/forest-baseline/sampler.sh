#!/bin/bash
# GPU / CPU load sampler for forest-baseline captures (every 10 s):  ./sampler.sh > gpu-load.log &
# Summarise a window with:  python3 load.py gpu-load.log <epoch-start> <epoch-end>
while true; do echo "$(date +%s) $(nvidia-smi --query-gpu=index,utilization.gpu,memory.used --format=csv,noheader | tr '\n' ' ') load=$(cut -d' ' -f1 /proc/loadavg) chrome_gpu_procs=$(pgrep -c -f 'type=gpu-process')"; sleep 10; done
