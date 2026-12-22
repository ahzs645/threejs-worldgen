# Demo perf baseline — 2026-12-11

Production build (unminified + sourcemaps), headless Chrome, RTX 3070, viewport 1512×982 @2× (pixel budget caps at ~2.2 MP), vsync off. 6 s steady window after load. `js/f` = main-thread busy ms/frame (CPU profile); `gpu/f` = summed WebGPU pass timestamps (injected timestamp queries). Machine load average 13–67 from other sessions: treat as ±30 %. The timestamp hook maps a buffer per encoder, so `mapAsync` self time on grammar/props is partly measurement overhead — re-check with `--nogpu`. Harness: `~/.cache/threejs-worldgen-coord/perf/{perf.mjs,gpuhook.js,analyze.mjs,table.py}` (local, not in repo).

```
page                       ready    lit    fps    p95   js/f  gpu/f calls     tris MB/s tex pipe/s longLoad
city.html                  73242   6856   None   None   None   None  None     None      0.0    0.0 58237/29768
city-r3f.html              62159   3749   None   None   None   None  None     None      0.0    0.0 51618/27490
population.html            50411   2417   None   None   None   None  None     None      0.0    0.0 43796/27257
population-r3f.html        55546   3618   None   None   None   None  None     None      0.0    0.0 45352/14996
props.html                 51177   4055   None   None   None   None  None     None      0.0    0.0 48390/23955
scatter.html               16385   2588   None   None   None   None  None     None      0.0    0.0 6110/2385
scatter-r3f.html           37371  12560   None   None   None   None  None     None      0.0    0.0 14528/2104
sky.html                   61759  61219   None   None   None   None  None     None      0.0    0.0 39755/24123
sky-r3f.html               45240   5426   None   None   None   None  None     None      0.0    0.0 26860/18508
terrain-r3f.html           37260   4961   None   None   None   None  None     None      0.0    0.0 28873/6113
vehicles.html              28578  27071   None   None   None   None  None     None      0.0    0.0 21721/9945
vehicles-r3f.html           None   None   None   None   None   None  None     None      0.0    0.0 2886/2181
volume-editor.html         17100   2660   None   None   None   None  None     None      0.0    0.0 7847/2407
volume-editor-r3f.html     14905   4507   None   None   None   None  None     None      0.0    0.0 4763/2117
weathering.html            43116  42167   None   None   None   None  None     None      0.0    0.0 34326/16108
weathering-r3f.html       105248   4363   None   None   None   None  None     None      0.0    0.0 91493/25199
wfc.html                   14115   2524   None   None   None   None  None     None      0.0    0.0 3819/2199
wfc-r3f.html               12454   5045   None   None   None   None  None     None      0.0    0.0 4493/2260
world.html                 24606  24204   None   None   None   None  None     None      0.0    0.0 20752/15782
world-r3f.html             13442  12651   None   None   None   None  None     None      0.0    0.0 9129/3054
particles.html             71342  23412    1.6 1009.3  804.5 107.92   208   558861      0.0    0.0 65889/22682
r3f.html                  118761  12680      3    656 400.58  39.35   108  9164261      2.5    0.0 108684/12085
props-r3f.html              None  98606    3.3  840.3 354.45  49.93   165  2712859      0.0    0.0 31012/3612
mpm-water-r3f.html          None   None    3.4    356 333.52   28.1     7   393220      0.0    0.0 103871/3016
mpm-water.html             38718  33212    3.7  463.6 294.48  59.04   159  1432145      0.1    0.0 18310/4172
mpm-snow.html              59023  18577    3.9  480.2 271.25  53.76   137  5352643      0.0    0.0 50470/24222
mpm-lava.html              96874  18700    4.8  291.8  222.4  69.68   149   622547      0.0    0.0 87135/24543
mpm-snow-r3f.html           None  34187    4.8    273 222.93  71.78    21   276965      0.0    0.0 145260/26095
mpm-r3f.html                None   None    4.9  249.3 225.53  14.51     9   584022      0.0    0.0 116509/1111
mpm.html                    None   None    5.4  733.4 196.61  14.08   159  1517385      4.4    0.0 95253/5837
mpm-lava-r3f.html           None  29423    5.8  244.1 187.51  52.47    93   184045      0.0    0.0 107544/21046
particles-r3f.html          None  45541      6  983.7 219.48  17.52    16     6637      0.0    0.0 119651/28234
grammar.html               64642   4584   11.3  146.4   92.8   1.89   247   583537      0.0    0.0 48875/14644
heightfield-r3f.html       52048  18634   11.6  137.9  90.64   0.33   154  3107015      9.2    0.0 30159/2947
heightfield.html            None   5402   12.1  119.3  87.18    0.4   146  2018047      9.7    0.0 95153/2221
gallery-r3f.html           46684   3698   15.2    120  69.17      2   446  1780351     12.1    0.5 38778/6867
gallery.html               50046   8088   19.6   93.7  52.97   2.01   442  1772861     15.5    0.0 37577/27532
grammar-r3f.html           40379  18439   29.8   60.5  34.79   1.68   247   583537      0.0    0.0 19607/5052
terrain.html               43134  41867   35.5     67     29  11.39   143  2655831     28.0    0.0 30603/12490
gd-building.html            None   None   41.8   34.8   0.28      0  None     None      0.0    0.0 25766/581
crowd.html                  5242   2464   58.1   33.4  17.63    1.7   194  1611181     53.0    0.0 2496/819
corn.html                   6935   1699   58.9   33.5  17.21  16.73   110 15195780     53.2    0.0 5204/1727
corn-r3f.html               6698   4760     60   31.4  16.91  16.49   110 15197714     54.3    0.0 5307/1470
water.html                 13094  12081   62.5   33.3   16.3  15.28   305  1392609     49.3    0.0 5993/2265
fauna-r3f.html              4390   2805   72.2   47.7  13.08   1.99    30    77185      0.0    0.0 3184/1187
water-r3f.html             23101   4877   82.2   30.1  12.54   11.6   305  1392533     64.7    0.0 14314/3182
crowd-r3f.html              7527   5947   83.9   16.6  12.35   1.64   194  1611181     76.5    0.0 1830/635
ragdoll.html?webgl          4026   2438  111.7   12.9      9   1.03   143   393161     88.0    0.0 1180/285
ragdoll-r3f.html            4352   3103  119.5   11.1   8.43   1.03   143   393205     94.1    0.0 1125/274
ragdoll-r3f.html?webgl      4393   3073  124.5   10.4   8.07   1.05   143   393197     98.0    0.0 1216/303
character-r3f.html          4593   3302    127   10.1   7.96   1.05   147   404193    100.0    0.0 1294/361
character.html              7963   2421  127.1   10.1   7.94   1.05   150   425319    100.1    0.0 1387/298
ragdoll.html                3723   2431  128.2     10   7.85   1.03   143   393161    101.0    0.0 1203/319
gd-building-r3f.html        None   1233  169.7    7.8   5.82   2.16     9     2628      0.0    0.0 99751/722
fauna.html                  3491   2636  209.8    6.8   4.72   1.33    30    77185      0.0    0.0 2378/1044
```
