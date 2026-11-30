# comrak vs pulldown-cmark 中文 Markdown 解析基准（v2：含 sourcepos_chars 补测）

环境：Windows / i5-12400F (6C12T) / 32GB / Rust 1.100.0 / release+LTO
comrak 1.2.0 (default-features=false) vs pulldown-cmark 0.13.6 (default-features=false, html)

v2 修正：上一版 parse-only 混入了全树遍历，且各被测项顺序执行导致环境漂移。
现改为轮询交错测量，并把遍历单列一项。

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

── sourcepos_chars 内存放大机理（ASCII vs 中文对照）───
  中文样例         6141 bytes / 127 行 / 1402 汉字
    基线 71.0 KiB → 开 sourcepos_chars 114.5 KiB ，增量 43.5 KiB  (1.61×)
  ASCII 对照     3337 bytes / 127 行 / 0 汉字
    基线 67.8 KiB → 开 sourcepos_chars 84.7 KiB ，增量 16.9 KiB  (1.25×)

  拆解 sourcepos_chars 的增量内存（127 行结构）：
    固定开销（Vec<&str> + Vec<Option<CharColumns>>）  ~16.9 KiB  (136 字节/行)
    非 ASCII 行放大（每字节一个 usize）              ~26.6 KiB  (4.44 字节/源字节)
    对照：ASCII 文档 3337 字节，中文文档 6141 字节（行数相同）
    机理（源码确认）：comrak 1.2.0 parser/mod.rs 的
      convert_sourcepos_columns_to_chars() 在解析完成后额外遍历整棵树，
      为每个含非 ASCII 字节的行分配 Vec<usize>（每字节一个 8 字节 usize）。
      ASCII 行走 CharColumns::Ascii 分支，不分配。
    结论：开 sourcepos_chars 的额外内存随文档字节数线性增长。

── 解析性能 ──────────────────────────────────────────
项目                                   中位耗时           最快     吞吐 (MiB/s)         事件/节点数
comrak  parse                    0.058 ms     0.051 ms          101.0              0
comrak  parse+chars              0.084 ms     0.061 ms           69.7              0
comrak  parse+walk               0.061 ms     0.048 ms           96.5            230
comrak  parse+chars+walk         0.087 ms     0.061 ms           67.5            230
comrak  parse+render             0.075 ms     0.060 ms           77.9           7731
comrak  parse+chars+render       0.097 ms     0.075 ms           60.2           7731
comrak  parse+render+srcpos      0.083 ms     0.070 ms           70.3          10830
pulldown parse                   0.025 ms     0.017 ms          234.3            354
pulldown parse+offset            0.017 ms     0.015 ms          348.6            354
pulldown parse+render            0.024 ms     0.021 ms          245.0           7522

── 内存 ──────────────────────────────────────────────
项目                                     峰值内存           累计分配             分配次数
comrak  parse                      71.0 KiB      32.87 MiB           139800
comrak  parse+chars               114.5 KiB      50.84 MiB           164000
comrak  parse+walk                 71.0 KiB      32.87 MiB           139800
comrak  parse+chars+walk          114.5 KiB      50.84 MiB           164000
comrak  parse+render               79.4 KiB      38.55 MiB           145000
comrak  parse+chars+render        114.5 KiB      56.51 MiB           169200
comrak  parse+render+srcpos        79.9 KiB      39.09 MiB           148000
pulldown parse                     28.6 KiB      11.18 MiB             4200
pulldown parse+offset              28.6 KiB      11.18 MiB             4200
pulldown parse+render              40.8 KiB      15.93 MiB             5400

── 相对倍数（以 pulldown parse 为 1.00×）──────────────
comrak  parse                    2.32×  (内存   2.48×)
comrak  parse+chars              3.36×  (内存   4.00×)
comrak  parse+walk               2.43×  (内存   2.48×)
comrak  parse+chars+walk         3.47×  (内存   4.00×)
comrak  parse+render             3.01×  (内存   2.78×)
comrak  parse+chars+render       3.89×  (内存   4.00×)
comrak  parse+render+srcpos      3.33×  (内存   2.79×)
pulldown parse                   1.00×  (内存   1.00×)
pulldown parse+offset            0.67×  (内存   1.00×)
pulldown parse+render            0.96×  (内存   1.42×)
```

## medium

```
样例文件 : md-bench\samples\medium.md
规模     : 69413 bytes / 32231 chars (中文占 54%)
迭代次数 : 40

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

── sourcepos_chars 内存放大机理（ASCII vs 中文对照）───
  中文样例         69413 bytes / 1231 行 / 17342 汉字
    基线 621.2 KiB → 开 sourcepos_chars 1.11 MiB ，增量 517.7 KiB  (1.83×)
  ASCII 对照     34729 bytes / 1231 行 / 0 汉字
    基线 586.3 KiB → 开 sourcepos_chars 788.3 KiB ，增量 202.1 KiB  (1.34×)

  拆解 sourcepos_chars 的增量内存（1231 行结构）：
    固定开销（Vec<&str> + Vec<Option<CharColumns>>）  ~202.1 KiB  (168 字节/行)
    非 ASCII 行放大（每字节一个 usize）              ~315.6 KiB  (4.66 字节/源字节)
    对照：ASCII 文档 34729 字节，中文文档 69413 字节（行数相同）
    机理（源码确认）：comrak 1.2.0 parser/mod.rs 的
      convert_sourcepos_columns_to_chars() 在解析完成后额外遍历整棵树，
      为每个含非 ASCII 字节的行分配 Vec<usize>（每字节一个 8 字节 usize）。
      ASCII 行走 CharColumns::Ascii 分支，不分配。
    结论：开 sourcepos_chars 的额外内存随文档字节数线性增长。

── 解析性能 ──────────────────────────────────────────
项目                                   中位耗时           最快     吞吐 (MiB/s)         事件/节点数
comrak  parse                    0.665 ms     0.499 ms           99.6              0
comrak  parse+chars              0.961 ms     0.646 ms           68.9              0
comrak  parse+walk               0.685 ms     0.504 ms           96.7           2613
comrak  parse+chars+walk         1.002 ms     0.663 ms           66.1           2613
comrak  parse+render             0.816 ms     0.607 ms           81.1          86008
comrak  parse+chars+render       1.121 ms     0.749 ms           59.1          86008
comrak  parse+render+srcpos      0.890 ms     0.701 ms           74.4         124956
pulldown parse                   0.221 ms     0.172 ms          299.7           3872
pulldown parse+offset            0.162 ms     0.150 ms          408.6           3872
pulldown parse+render            0.235 ms     0.203 ms          281.1          84030

── 内存 ──────────────────────────────────────────────
项目                                     峰值内存           累计分配             分配次数
comrak  parse                     621.2 KiB      58.58 MiB           270480
comrak  parse+chars                1.11 MiB     101.85 MiB           319960
comrak  parse+walk                621.2 KiB      58.58 MiB           270480
comrak  parse+chars+walk           1.11 MiB     101.85 MiB           319960
comrak  parse+render              697.2 KiB      70.55 MiB           275800
comrak  parse+chars+render         1.11 MiB     113.82 MiB           325280
comrak  parse+render+srcpos       697.6 KiB      71.27 MiB           279800
pulldown parse                    216.6 KiB      16.97 MiB             2600
pulldown parse+offset             216.6 KiB      16.97 MiB             2600
pulldown parse+render             352.9 KiB      27.65 MiB             3880

── 相对倍数（以 pulldown parse 为 1.00×）──────────────
comrak  parse                    3.01×  (内存   2.87×)
comrak  parse+chars              4.35×  (内存   5.26×)
comrak  parse+walk               3.10×  (内存   2.87×)
comrak  parse+chars+walk         4.54×  (内存   5.26×)
comrak  parse+render             3.69×  (内存   3.22×)
comrak  parse+chars+render       5.07×  (内存   5.26×)
comrak  parse+render+srcpos      4.03×  (内存   3.22×)
pulldown parse                   1.00×  (内存   1.00×)
pulldown parse+offset            0.73×  (内存   1.00×)
pulldown parse+render            1.07×  (内存   1.63×)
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

── sourcepos_chars 内存放大机理（ASCII vs 中文对照）───
  中文样例         665181 bytes / 12136 行 / 164424 汉字
    基线 8.58 MiB → 开 sourcepos_chars 13.51 MiB ，增量 4.93 MiB  (1.57×)
  ASCII 对照     336333 bytes / 12136 行 / 0 汉字
    基线 8.25 MiB → 开 sourcepos_chars 10.26 MiB ，增量 2.01 MiB  (1.24×)

  拆解 sourcepos_chars 的增量内存（12136 行结构）：
    固定开销（Vec<&str> + Vec<Option<CharColumns>>）  ~2.01 MiB  (174 字节/行)
    非 ASCII 行放大（每字节一个 usize）              ~2.92 MiB  (4.60 字节/源字节)
    对照：ASCII 文档 336333 字节，中文文档 665181 字节（行数相同）
    机理（源码确认）：comrak 1.2.0 parser/mod.rs 的
      convert_sourcepos_columns_to_chars() 在解析完成后额外遍历整棵树，
      为每个含非 ASCII 字节的行分配 Vec<usize>（每字节一个 8 字节 usize）。
      ASCII 行走 CharColumns::Ascii 分支，不分配。
    结论：开 sourcepos_chars 的额外内存随文档字节数线性增长。

── 解析性能 ──────────────────────────────────────────
项目                                   中位耗时           最快     吞吐 (MiB/s)         事件/节点数
comrak  parse                    6.493 ms     5.602 ms           97.7              0
comrak  parse+chars              9.436 ms     7.161 ms           67.2              0
comrak  parse+walk               6.638 ms     5.649 ms           95.6          25094
comrak  parse+chars+walk         9.863 ms     7.548 ms           64.3          25094
comrak  parse+render             8.138 ms     6.583 ms           77.9         826992
comrak  parse+chars+render      10.817 ms     9.991 ms           58.6         826992
comrak  parse+render+srcpos      8.759 ms     7.518 ms           72.4        1226982
pulldown parse                   1.873 ms     1.750 ms          338.7          37668
pulldown parse+offset            1.722 ms     1.577 ms          368.5          37668
pulldown parse+render            2.456 ms     2.215 ms          258.3         808060

── 内存 ──────────────────────────────────────────────
项目                                     峰值内存           累计分配             分配次数
comrak  parse                      8.58 MiB     200.03 MiB           651800
comrak  parse+chars               13.51 MiB     301.90 MiB           769440
comrak  parse+walk                 8.58 MiB     200.03 MiB           651800
comrak  parse+chars+walk          13.51 MiB     301.90 MiB           769440
comrak  parse+render               9.50 MiB     228.71 MiB           664790
comrak  parse+chars+render        13.51 MiB     330.58 MiB           782430
comrak  parse+render+srcpos        9.50 MiB     230.68 MiB           675740
pulldown parse                     2.01 MiB      40.41 MiB             3920
pulldown parse+offset              2.01 MiB      40.41 MiB             3920
pulldown parse+render              3.29 MiB      66.18 MiB             7340

── 相对倍数（以 pulldown parse 为 1.00×）──────────────
comrak  parse                    3.47×  (内存   4.27×)
comrak  parse+chars              5.04×  (内存   6.73×)
comrak  parse+walk               3.54×  (内存   4.27×)
comrak  parse+chars+walk         5.27×  (内存   6.73×)
comrak  parse+render             4.35×  (内存   4.73×)
comrak  parse+chars+render       5.78×  (内存   6.73×)
comrak  parse+render+srcpos      4.68×  (内存   4.73×)
pulldown parse                   1.00×  (内存   1.00×)
pulldown parse+offset            0.92×  (内存   1.00×)
pulldown parse+render            1.31×  (内存   1.64×)
```

