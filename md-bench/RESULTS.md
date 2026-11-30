# comrak vs pulldown-cmark 中文 Markdown 解析基准

环境：Windows / i5-12400F (6C12T) / 32GB / Rust 1.100.0 / release+LTO
comrak 1.2.0 (default-features=false) vs pulldown-cmark 0.13.6 (default-features=false, html)

## small

```
样例文件 : md-bench\samples\small.md
规模     : 6141 bytes / 3143 chars (中文占 45%)
迭代次数 : 200

── 输出一致性校验 ────────────────────────────────────
comrak   HTML: 7731 bytes
pulldown HTML: 7522 bytes
去标签纯文本: comrak 5154 字符 / pulldown 5152 字符
纯文本偏差: 0.039%  → 两者解析内容一致，性能对比有效
(已知无害差异：脚注包装层 comrak=<ol> vs pulldown=<div class=footnote-definition>)

── comrak sourcepos 探针 ──────────────────────────────
节点 230 个，其中 230 个带有效源码位置，覆盖至第 127 行
结论：sourcepos 覆盖全文，编辑器无需二次扫描。

── 中文列号语义探针 ──────────────────────────────────
  字节列号 (默认)                    「中文标题测试」 → 列 1-18
  字符列号 (sourcepos_chars)       「中文标题测试」 → 列 1-6
  说明：文本控件的光标索引按字符计，字节列号无法直接用于定位。

── 解析性能 ──────────────────────────────────────────
项目                               中位耗时           最快     吞吐 (MiB/s)           事件/节点数
comrak  parse-only           0.065 ms     0.050 ms           90.4              230
comrak  parse+chars          0.086 ms     0.071 ms           68.3              230
comrak  parse+render         0.072 ms     0.059 ms           81.7             7731
pulldown parse-only          0.015 ms     0.014 ms          395.7              354
pulldown parse+render        0.019 ms     0.018 ms          313.2             7522
pulldown parse+offset        0.015 ms     0.014 ms          377.8              354

── 内存 ──────────────────────────────────────────────
项目                                 峰值内存           累计分配             分配次数
comrak  parse-only             71.0 KiB      32.87 MiB           139800
comrak  parse+chars           114.5 KiB      50.84 MiB           164000
comrak  parse+render           79.4 KiB      38.55 MiB           145000
pulldown parse-only            28.6 KiB      11.18 MiB             4200
pulldown parse+render          40.8 KiB      15.93 MiB             5400
pulldown parse+offset          28.6 KiB      11.18 MiB             4200

── 相对倍数（以 pulldown parse-only 为 1.00×）──────────
comrak  parse-only           4.38×  (内存   2.48×)
comrak  parse+chars          5.80×  (内存   4.00×)
comrak  parse+render         4.84×  (内存   2.78×)
pulldown parse-only          1.00×  (内存   1.00×)
pulldown parse+render        1.26×  (内存   1.42×)
pulldown parse+offset        1.05×  (内存   1.00×)
```

## medium

```
样例文件 : md-bench\samples\medium.md
规模     : 69413 bytes / 32231 chars (中文占 54%)
迭代次数 : 30

── 输出一致性校验 ────────────────────────────────────
comrak   HTML: 86008 bytes
pulldown HTML: 84030 bytes
去标签纯文本: comrak 59850 字符 / pulldown 59768 字符
纯文本偏差: 0.137%  → 两者解析内容一致，性能对比有效
(已知无害差异：脚注包装层 comrak=<ol> vs pulldown=<div class=footnote-definition>)

── comrak sourcepos 探针 ──────────────────────────────
节点 2613 个，其中 2613 个带有效源码位置，覆盖至第 1231 行
结论：sourcepos 覆盖全文，编辑器无需二次扫描。

── 中文列号语义探针 ──────────────────────────────────
  字节列号 (默认)                    「中文标题测试」 → 列 1-18
  字符列号 (sourcepos_chars)       「中文标题测试」 → 列 1-6
  说明：文本控件的光标索引按字符计，字节列号无法直接用于定位。

── 解析性能 ──────────────────────────────────────────
项目                               中位耗时           最快     吞吐 (MiB/s)           事件/节点数
comrak  parse-only           0.734 ms     0.686 ms           90.2             2613
comrak  parse+chars          1.072 ms     0.991 ms           61.8             2613
comrak  parse+render         0.671 ms     0.574 ms           98.6            86008
pulldown parse-only          0.151 ms     0.149 ms          437.8             3872
pulldown parse+render        0.201 ms     0.190 ms          329.0            84030
pulldown parse+offset        0.144 ms     0.142 ms          459.1             3872

── 内存 ──────────────────────────────────────────────
项目                                 峰值内存           累计分配             分配次数
comrak  parse-only            621.2 KiB      43.93 MiB           202860
comrak  parse+chars            1.11 MiB      76.39 MiB           239970
comrak  parse+render          697.2 KiB      52.92 MiB           206850
pulldown parse-only           216.6 KiB      12.72 MiB             1950
pulldown parse+render         352.9 KiB      20.74 MiB             2910
pulldown parse+offset         216.6 KiB      12.72 MiB             1950

── 相对倍数（以 pulldown parse-only 为 1.00×）──────────
comrak  parse-only           4.85×  (内存   2.87×)
comrak  parse+chars          7.09×  (内存   5.26×)
comrak  parse+render         4.44×  (内存   3.22×)
pulldown parse-only          1.00×  (内存   1.00×)
pulldown parse+render        1.33×  (内存   1.63×)
pulldown parse+offset        0.95×  (内存   1.00×)
```

## large

```
样例文件 : md-bench\samples\large.md
规模     : 665181 bytes / 313151 chars (中文占 53%)
迭代次数 : 10

── 输出一致性校验 ────────────────────────────────────
comrak   HTML: 826992 bytes
pulldown HTML: 808060 bytes
去标签纯文本: comrak 571608 字符 / pulldown 570369 字符
纯文本偏差: 0.217%  → 两者解析内容一致，性能对比有效
(已知无害差异：脚注包装层 comrak=<ol> vs pulldown=<div class=footnote-definition>)

── comrak sourcepos 探针 ──────────────────────────────
节点 25094 个，其中 25094 个带有效源码位置，覆盖至第 12136 行
结论：sourcepos 覆盖全文，编辑器无需二次扫描。

── 中文列号语义探针 ──────────────────────────────────
  字节列号 (默认)                    「中文标题测试」 → 列 1-18
  字符列号 (sourcepos_chars)       「中文标题测试」 → 列 1-6
  说明：文本控件的光标索引按字符计，字节列号无法直接用于定位。

── 解析性能 ──────────────────────────────────────────
项目                               中位耗时           最快     吞吐 (MiB/s)           事件/节点数
comrak  parse-only           6.909 ms     6.200 ms           91.8            25094
comrak  parse+chars         10.642 ms     9.441 ms           59.6            25094
comrak  parse+render         8.573 ms     7.059 ms           74.0           826992
pulldown parse-only          1.751 ms     1.667 ms          362.3            37668
pulldown parse+render        2.660 ms     2.175 ms          238.5           808060
pulldown parse+offset        1.803 ms     1.771 ms          351.9            37668

── 内存 ──────────────────────────────────────────────
项目                                 峰值内存           累计分配             分配次数
comrak  parse-only             8.58 MiB     200.03 MiB           651800
comrak  parse+chars           13.51 MiB     301.90 MiB           769440
comrak  parse+render           9.50 MiB     228.71 MiB           664790
pulldown parse-only            2.01 MiB      40.41 MiB             3920
pulldown parse+render          3.29 MiB      66.18 MiB             7340
pulldown parse+offset          2.01 MiB      40.41 MiB             3920

── 相对倍数（以 pulldown parse-only 为 1.00×）──────────
comrak  parse-only           3.95×  (内存   4.27×)
comrak  parse+chars          6.08×  (内存   6.73×)
comrak  parse+render         4.90×  (内存   4.73×)
pulldown parse-only          1.00×  (内存   1.00×)
pulldown parse+render        1.52×  (内存   1.64×)
pulldown parse+offset        1.03×  (内存   1.00×)
```

