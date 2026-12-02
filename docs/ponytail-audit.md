# MarkEditor 复核记录

日期：2026-12-01。按 Ponytail `/ponytail-audit` 的口径重核：先读调用链，再给每条问题一个能对上的输入。本轮覆盖上一轮审计和下面列出的 10 条。

**这个仓库做什么：** 单用户的桌面 Markdown 编辑器（Tauri 2 + Rust/comrak + WebView）。源码字节是唯一真相，界面只挂视口附近的块。负载按「一个人编辑数 MB 文档」来判，不按多用户服务来判。

**怎么确认的：** 逐段读了编辑、保存、搜索、导出、虚拟滚动和上传队列。行首表、文末查找用与 Rust 相同的步骤跑过。本机 `cargo test` 被 Smart App Control 拦住（os error 4551），所以没有跑进真正的 Rust 测试进程。真窗口点击也没跑。

**结论：** 先修 1、2、3、5。这四条会写错源码、弄坏索引、盖掉别人的修改，或一次查找把进程打崩。

---

## 必须修

### 1. 常规输入会写错源码

`web/src/main.ts` 全文输入约 788 行，源码模式约 575 行，普通输入约 763 行。差分在 `web/src/proxy.ts` 的 `diff`（约 139 行）。

**这是什么：** 三次输入都拿「旧源码」和「新 textarea」做前后缀差分，再发给 Rust 的 `edit`。

**问题：** 三处各错一次，都能对上具体输入。

- 全选 `cat` 再粘贴 `cats`。`selectAll` 把全文放进代理框。粘贴后框里是 `cats`。`diff("cat", "cats")` 只得到要插入的 `s`。`onInputWholeDoc` 却用这个 `s` 替换 `0 .. activeRaw.length` 整篇。文档变成 `s`。
- 源码模式在 `abc` 末尾先打 `x` 再打 `y`。界面的 textarea 是 `abcxy`。处理函数改了 `srcNorm`，没有改 `srcRaw`，也没有等上一笔 `edit` 结束。第二笔的偏移用旧的 `srcRaw` 做 `normToRaw`，超出旧长度后停在 3。Rust 里此时已是 `abcx`，在位置 3 插入 `y`，得到 `abcyx`。这条路径不调用 `applyEdit`，所以标题和标签都不会标成待保存。
- 普通模式连着两键，且都发生在第一次 `applyEdit` 之前。`onInput` 把 `lastEdit` 直接换成新的 Promise，不等上一笔。两笔都对着同一份 `activeNorm`（`abc`）做差分。第一笔插入 `x`，第二笔把 `abc` → `abcxy` 看成在位置 3 插入 `xy`。文档变成 `abcxyx`。
- 同一条缝：在标签 A 打字后立刻切到 B，返回的 `EditOut` 仍交给当前视图的 `applyEdit`。`fetchBlocks` 有 `curId` 判断，`applyEdit` 没有。B 的块表会被 A 的结果改掉。

**改法：** 每个标签一条队列，按顺序提交。差分只用该标签上一笔已经确认的源码。全文模式替换的是差分区间，或直接提交整篇新文本，不能拿差分片段去盖全文。成功之后再一起更新光标、`srcRaw` / `activeNorm` 和待保存标记；返回时标签已经不是发起者，就不要改当前视图。

**不改的话：** 粘贴、源码模式连打、快速打字都会把磁盘上即将保存的字节写错，而且源码模式看起来像没改过。

### 2. 删换行或清空文档能破坏 Rust 索引

`src-tauri/src/doc/model.rs` 的 `replace` 约 154 行。`src-tauri/src/doc/edit.rs` 的 `reindex` 约 219 行。

**这是什么：** 每次编辑只增量改行首表，并只重解析编辑点附近的几个块。

**问题：** 三步都对得上。行首表用与 `replace` / `split_lines` 相同的步骤跑过。块边界用仓库里已有的测试：块内容不含行尾换行（`blocks.rs` 里「切片解析的偏移相对切片起点」）。

- 删掉 `A\nB` 的换行。文本变成 `AB`，行首表却是 `[0, 1]`。空文档本来只该有首行 `[0]`。多出来的 `1` 把一个字符拆成两行，之后的行列换算都偏。
- 清空没有尾换行的 `A`。受影响区间被整段拆掉，行首表变成空数组。再输入或撤销会去读第 1 行的起点，Rust 在这里越界。新建的空文档不是这条路径：`Document::new("")` 仍有 `[0]`。
- 全选删除 `A\n\n`。唯一的块只覆盖 `A`（终点字节 1），删掉的是 3 个字节。`win_end_new = (1isize + -3) as usize` 变成一个巨大的数。`reindex` 在自洽检查之前就执行 `text[win_start..win_end_new]`。切片失败，后面的整篇重建走不到。

**改法：** 行首表任何时候都至少留着首行偏移 0。重索引窗口必须盖住真实被改的字节区间；区间算完先和文档长度比较，越界就整篇重建，不要先切片。用「增量结果 vs 整篇重建」做对照，至少覆盖：删换行、清空无尾换行后再输入、清空后撤销、全选删除 `A\n\n`。

**不改的话：** 删一行或清空再打字会崩，或者行号和块边界悄悄错位。

### 3. 保存会静默覆盖其他编辑，并可能在写失败时损坏原文件

`web/src/main.ts` 的 `openDoc` 约 330 行。`src-tauri/src/app/files.rs` 的 `save` / `save_as` 约 79 行。

**这是什么：** 打开文件就新建一份内存文档；保存是把内存字节写到路径上。

**问题：**

- `openDoc(..., newTab=true)` 总是新标签，不按规范路径找已经打开的同一文件。同一 `a.md` 能开成两份。后保存的那份旧内存盖掉先保存的修改。
- 保存前不读磁盘上的现有字节，也不看修改时间。别的编辑器或 agent 改过盘，下一次保存同样盖掉。
- `std::fs::write` 先把原文件截成空的再写。磁盘满或进程被杀掉时，原文件可能只剩半份。撤销栈只在内存里，补不回来。
- 相关的一条，不在「两个标签」里：当前标签保存成功时，`saveTab`（约 424 行）只把模块级 `dirty` 设成 false，不把 `t.dirty` 设成 false。标签栏继续显示 `●`。自动保存看的是 `t.dirty`，所以开了自动保存之后会一直重写这个文件，外部修改一样被盖掉。后台标签走的是另一支，会清掉 `t.dirty`。

设置文件已经是「先写同目录 `.tmp`，再改名」（`settings.rs` 约 102 行）。文档保存没有用这个做法。Windows 上目标已存在时 `rename` 会失败，设置代码是先删旧文件再改名；删和改名之间仍然有一个窗口。这比直接截断原文件好，但不能说成「断电也绝不丢」。

**改法：** 打开时按规范路径复用已有标签。保存前比较磁盘版本（修改时间或内容哈希，内存里留一份打开时的版本）。内容写到同目录临时文件，写完再替换原文件。当前标签保存成功后同样把 `t.dirty` 清掉。

**不改的话：** 多标签、自动保存、外部修改，后写的人赢；写到一半失败时，用户只剩半份原稿。

### 4. 关闭窗口会丢失未保存内容

`src-tauri/src/lib.rs` 的 `run` 约 249 行。`web/src/main.ts` 的 `closeTab` 约 404 行。`src-tauri/src/app/settings.rs` 默认 `autosave_secs: 0`（约 43 行）。

**这是什么：** 关标签会尝试先存盘。关窗口没有对应的检查。自动保存默认关着。

**问题：**

- `run()` 没有 `CloseRequested`，前端也没有 `beforeunload`。点窗口关闭，脏标签直接消失。
- 未命名文档 `path` 是空字符串。标签上点关闭时 `t.dirty` 为真，`saveTab` 调用 `save_document`，Rust 对空路径做 `fs::write`。写入失败，`closeTab` 直接 return。这个标签关不掉，也没有「不保存」或「另存为」。

**改法：** 关标签和关窗口走同一条「保存 / 不保存 / 取消」。未命名文档的保存走已有的 `doSaveAs`。用户选不保存才丢内存里的修改。

**不改的话：** 关窗口等于丢掉未保存的正文；新建文档的标签在写过字之后关不掉。

### 5. 查找能触发 Rust panic，替换能改错标签

`src-tauri/src/app/search.rs` 的 `span` / `char_at` 约 147 行。`web/src/main.ts` 的 `replaceCurrent` 约 1049 行，`replaceAll` 约 1074 行。

**这是什么：** 查找在小写副本上定位，再把偏移映射回原文。替换用命中的全局 UTF-16 区间调用 `edit`。

**问题：**

- 文档是没有尾换行的 `Hello World`，查找 `World`。命中终点正好等于小写串长度。`char_at` 要再读「终点后面的那个字符」，原文已经没有字符，`.expect("游标越界")` panic。现有测试文档都带 `\n`，没盖住这个终点。panic 发生在拿着 `docs` 锁的时候，锁被毒化，后面的命令一起失败。
- 命中列表是全局的，不记住是哪个标签、哪一版文档搜出来的。在 A 搜 `cat`，切到 B，再点替换：`replaceCurrent` 用当时的 `tid()`，也就是 B，但区间仍是 A 的。`gotoTab` 不清 `searchHits`。全部替换是同一条缝。

**改法：** 终点等于文本长度时，把它当成合法的区间端点，不要再读下一个字符。给这条补测试。每次查找结果带上标签 id 和文档版本；替换前对不上就丢弃并重搜。

**不改的话：** 搜到文件最后一个词就能把编辑器打崩；看错标签时替换会改到另一篇文档。

### 6. 新建文档的正文无法直接开始输入，快速切标签也可能白屏

`web/src/main.ts` 点击处理约 542 行，`newDoc` 约 352 行。`web/src/ui.ts` 的 `+` 约 50 行。`web/src/virtual.ts` 的 `setBlocks` 约 186 行，`update` 约 262 行，`loadSegment` 约 282 行。

**这是什么：** 输入必须先有一个激活块。换文档时，在途的取块请求按代次作废。

**问题：**

- 新建文档 `activeBlock` 是 -1，块列表是空的。正文点击要找 `.blk`，找不到就 return。`onInput` 在 `activeBlock < 0` 时也 return。空文档没有可点的块，键盘打不进去。工具栏「新建」是接到 `newDoc` 的；标签栏的 `+` 调用的是 `onSelect('__new__')`，`gotoTab` 找不到这个 id 就 return。`+` 没有新建。
- `setBlocks` 会把代次加一，但不清 `inflight`。新文档的 `update()` 看到旧请求占着的块号就跳过。旧请求回来发现代次变了，直接 return，不再排一次 `update()`。视口里那一段就没人再去取。首屏可以是空白。

**改法：** 空文档给一个能聚焦的编辑入口（一块空段落，或点击空白处就从偏移 0 开始编辑）。`+` 接到 `newDoc`。换文档时清掉 `inflight`，或在旧请求作废后主动再跑一次 `update()`。

**不改的话：** 新建一篇之后只能靠菜单插入之类的旁路才能打字；快速切标签会看到空白正文。

### 7. 独立 HTML 导出会保留文档携带的活动内容

`src-tauri/src/doc/mod.rs` 约 22–36 行把 `render.unsafe` 设为 true。`src-tauri/src/app/export.rs` 的 `export_html` 约 73 行把每块 HTML 拼进没有 CSP 的完整文档。

**这是什么：** 为了和 Typora 一样，Markdown 里的原始 HTML 会进渲染结果。应用窗口靠 `tauri.conf.json` 的 CSP 限制脚本。

**问题：** 导出只去掉 `data-src` 和 `data-sourcepos`，不过滤标签。仓库里已有测试「原始 HTML 按 Typora 对齐渲染」：`<div class="x">hello</div>` 会原样出现在 HTML 里。同一条渲染路径会放过 `<script>`。导出的文件在普通浏览器里打开，没有编辑器那条 CSP。

编辑器窗口里的原始 HTML 仍受 CSP 约束。这一条只针对「导出的文件被浏览器打开」。

**改法：** 导出前按允许列表净化（保留标题、段落、列表、表格、代码、链接、图片、引用这些排版标签），去掉 `script`、事件属性和 `javascript:` 链接。不要为了导出去关编辑器里的 raw HTML。

**不改的话：** 把别人的笔记导出成 HTML 再双击打开，笔记里的脚本会在浏览器里执行。

---

## 应修

### 8. 日常键入会越来越慢

`web/src/main.ts` 约 782–784 行，每键都 `latencies.push` 再调用 `median`。`median` 约 1537 行：拷贝整段历史再排序。

**这是什么：** 状态栏要显示「按键→上屏」的中位数。

**问题：** 中位数每次都排序全部样本。本机 Node 上对 5 万个合成数排序一次约 15 ms（先前估计约 17 ms，同一量级）。打得越久，这一步越贵，而且它就在按键路径上。自检里的全量样本和 P95 可以留着。

**改法：** 状态栏只用固定长度的窗口（例如最近 64 或 128 次）。全量数组只在已有的 `?selftest` / `?verify` 里收集。

**不改的话：** 长会话里每次按键都多付一次越来越贵的排序。

### 9. 内存探针可能测了错误的文件，也可能一个字都没写进去

`md-bench/web/probe_mem.mjs` 约 15 行读 `MD_DOC`，约 194 行开始发按键。

**这是什么：** 用 CDP 连上已经开着的窗口，滚到底，再发 N 次 `x`，记录重排和内存。

**问题：** `DOC` 只用来判断环境变量在不在，后面没有打开它，也没有核对当前文档是不是这个路径。发按键之前没有点击或聚焦正文。循环结束也不读源码，不检查是不是真的多了 N 个 `x`。焦点不在代理 textarea 上时，这些按键不会进文档，探针仍会打出「键入后」的内存数字。

**改法：** 先打开 `MD_DOC` 并核对路径和块数。确认编辑区有焦点之后再发键。记录重排和内存之前，读回源码，长度必须正好增加 `TYPED`。对不上就失败退出。

**不改的话：** 性能数字可能来自另一篇文档，或来自一次什么都没写进去的按键。

### 10. 连贴两张 S3 图片，第二张可能上传成功却没插入链接

`web/src/s3.ts` 的 `enqueue` / `pump` 约 76–109 行。`uploadImage` 约 166 行，只被 `runS3SelfTest` 使用。

**这是什么：** 队列串行上传。`enqueue` 返回一个 Promise，在 `pump()` 结束后看自己的任务状态。

**问题：** 第二个 `enqueue` 再调 `pump()` 时，`running` 已经是 true，`pump` 立刻 return。第二个 Promise 就此结束，此时任务还是 `queued`，于是 reject。真正在跑的那次 `pump` 随后会把第二张也传完，状态变成 `done`。调用方已经拿到失败，不会把链接插进文档。图片字节放在 `payloads` 里，成功后也不删除。

`uploadImage` 是另一套 POST + PUT，大约 30 行，自检不走队列。延迟的假 fetch 可以让第二个 `enqueue` 在第一个 `run` 还没结束时就 reject，用来锁住这个行为。

**改法：** 每个任务自己的 Promise 在自己的 `run` 结束时 resolve 或 reject。成功后从 `payloads` 里删掉字节。自检直接 `enqueue` 两次，删掉 `uploadImage`。

**不改的话：** 连续粘贴两张要上传的图，第二张人在网上、文档里没有。

### 11. 打开不受信任的笔记可以读本机任意文件

`src-tauri/tauri.conf.json` 里 `assetProtocol.scope` 是 `["**"]`。`web/src/main.ts` 的 `resolveLocalImages` 约 1334 行。

**这是什么：** 相对路径的图片会转成 asset URL，由 WebView 去读本地文件。

**问题：** 绝对路径和 `../` 没有限制在文档目录里。笔记里写 `![](C:\Users\某人\.ssh\id_rsa)` 或 `![](../../AppData/Roaming/MarkEditor/settings.json)`，打开这篇笔记就会去读那个文件。CSP 允许 `img-src https:`，页面里再放一张外链图，就有一条把内容送出去的路。

**改法：** 打开文档时把 asset 范围收成该文档目录。`resolveLocalImages` 里规范化路径之后，必须仍在这个目录下。

**不改的话：** 打开一份别人给的 `.md`，等于允许它读你机器上的文件。

### 12. 前端命令可以读写任意路径

`src-tauri/src/lib.rs` 的 `open_document`、`save_document_as`、`write_text_file`、`write_binary_file`。

**这是什么：** 这些命令把前端传来的路径直接交给 `fs::read` / `fs::write`。对话框只决定正常按钮会传什么路径。

**问题：** 命令本身不检查路径是不是刚才对话框选的。WebView 里一旦能调用 `invoke`，就可以读任意文件、写任意文件。`capabilities/default.json` 里的 `fs:default` 前端没有使用（`web/` 里没有 `@tauri-apps/plugin-fs`），真正的文件权限在这几个自定义命令上。

**改法：** 删掉通用的 `write_text_file` / `write_binary_file`，导出由 Rust 在对话框返回之后写。打开和另存为只接受本会话里对话框给出的路径。顺手去掉没用的 `fs:default`。

**不改的话：** 渲染进程被绕过之后，能改用户目录里的文件。

### 13. S3 上传会相信预签名服务返回的任意 URL

`web/src/s3.ts` 约 131–143 行。本地设置里没有 AWS 密钥，这一点是对的（`settings.rs` 的 `S3Config`）。

**这是什么：** 客户端 POST 到用户填写的 `endpoint`，再把图片 PUT 到返回的 `upload_url`。

**问题：** `upload_url` 没有要求是 `https`，也没有要求主机名属于 `public_base`。服务被换掉或配错时，可以让应用把图片字节 PUT 到 `http://127.0.0.1:...` 或内网地址。

**改法：** `endpoint` 和 `upload_url` 都必须是 `https:`。需要更紧时，再限制主机名落在 `public_base` 的那台机器上。

**不改的话：** 一份坏的预签名配置会让编辑器往内网地址送图片字节。

---

## 核对过、不单列

- **粘贴白名单含 `svg`**（`app/media.rs` 约 13 行）。`../` 和绝对目录已经被拒绝。编辑器用 `<img>` 显示，浏览器不会把 SVG 当脚本执行。没有一条「在编辑器里打开就执行」的路径，所以不单列。
- **CSP 里的 `unsafe-eval`。** 注释说是给 mermaid 的。没有证明它现在可以被一篇笔记用上，所以不单列。
- **命令里的 `Mutex::lock().unwrap()`。** 平时不会因为用户输入崩。查找那条 panic 会把锁毒化，已经算在第 5 条里。

---

## 没查

没在真窗口里复现第 1、4、6 条的点击和粘贴。`cargo test` 没跑成。macOS / Linux 的打包和真实输入法没看。S3 没有连真实的预签名服务。`md-bench` 里除 `probe_mem.mjs` 以外的探针没有逐行读。

---

## 复核（2026-12-02）：13 条已全部落地，但引入了 3 个新问题

> **2026-12-02 更新：这 3 个新问题已在 `verify/audit-fixes` 上修掉**（见每条的「已修」标注）。

核查方式：逐条读 `46306bb` 的全部改动；CI 三平台验证（静态检查 + 119 单测全绿 + 三平台打包全绿）；`tsc --noEmit` 0 错。

13 条审计项的「改法」都落到了代码里（必须修 7/7、应修 6/6），但引入了 3 个需要处理的问题：

### 高：窗口可能关不掉 —— ✅ 已修

`lib.rs` 无条件 `api.prevent_close()`，把关闭权完全交给前端；
而前端的 `listenClose()` 是在 `main()` 里注册的（`main.ts:330`）。
前端白屏 / JS 报错 / 启动没完成时，用户点 X **没有任何反应**，只能杀进程。

**已修**：`AppState` 加 `close_ready: AtomicBool`，前端注册完监听后调 `set_close_ready` 置位；
Rust 只有在就绪后才 `prevent_close()`，否则放行（前端没起来时关不掉比丢数据更糟）。

### 中：本地图片改走 IPC JSON，内存 / CPU 明显回归 —— 部分修

`read_doc_image`（`lib.rs:278-286`）返回 `Vec<u8>` → Tauri 序列化成 JSON 数字数组 →
前端 `invoke<number[]>`（`main.ts:1744`）→ `new Uint8Array(bytes)`（`main.ts:1746`）。
一张 2 MB PNG：约 7 MB JSON 文本 + 200 万元素的 JS 数组 + 再拷一份 `Uint8Array`，
而且**每次块重挂载都重来一遍**。原来走 asset 协议是按文件流读的。

**已修（主要部分）**：前端加 `imgBytes` 缓存（按 标签 + 路径），同一张图只读一次、只解析一次，
块重新挂载直接复用字节；关标签时回收缓存。
**为什么缓存字节而不是 blob URL**：块卸载时 `virtual.ts` 的 `release()` 会 revoke 掉
`img[data-blob]` 上的那个 URL——缓存 URL 的话，重新挂载时拿到的就是已失效的地址（图片变裂图）。
缓存字节则每次挂载现编一个 Blob，URL 仍旧归 `release()` 管，两边不打架。
**单次读取也改了**：`read_doc_image` 改成回 `tauri::ipc::Response`（原始字节），
前端拿到的就是 ArrayBuffer，不再是 7 MB JSON 文本 + 200 万元素的 JS 数组。
依据是 Tauri 源码，不是猜的：`ipc/mod.rs` 的 `impl From<Vec<u8>> for InvokeResponseBody` → `Raw`；
`ipc/protocol.rs` 把 `Raw` 响应的 content-type 设成 `application/octet-stream`；
注入的前端脚本 `ipc-protocol.js` 对非 json/text 的响应走 `response.arrayBuffer()`。
前端另留了数字数组的兜底分支（万一走的是别的 IPC 通路，图片仍能显示，只是慢）。
**已知取舍**：图片文件在磁盘上被外部替换后，缓存不会自动刷新（关掉标签再打开即可）；
「另存为」到别的目录后，缓存键里的文档路径变了 → 图片从新位置重新读
（那边没有就是裂图，和加缓存之前的行为一样）。

### 中：队列回写会抹掉用户已敲下的字符 —— ✅ 已修

`main.ts` 的 `proxy.ime.writeBack(activeNorm)` 无条件把代理框回写成「本笔确认过的文本」。
第二笔的 `value` 在入队时已捕获（`main.ts:236`），但回写会把 textarea 里更新的内容覆盖 →
快打时可见字符闪一下；若第三次 input 事件发生在回写之后，捕获到的 `value` 会缺字，那一键被丢掉。

**已修**：`applyEdit` 多带一个 `expectInput`（本笔入队时代理框的内容），
只在代理框还是原样时才回写；用户在这笔跑完之前敲的字不会被盖掉。
**连带**：不回写时也**不能动选区**——把选区拨回旧位置，下一次按键就会插到新敲的字前面（顺序错乱）。
所以回写和 `setSelectionRange` 一起跳过，等下一笔队列里的编辑把这块拉齐。

### 其余（低优先级，但都是审计范围外的额外行为变更）

- ✅ 已补测试：`virtual.ts` 新增约 250 行「延迟平移」（`foldU16/foldNum/clipU16` + `from/bias` 不变量），
  原来零测试覆盖（`web/` 下没有测试框架）——一处下标写错就是整篇偏移错位且无告警。
  现在 `web/test/virtual-fold.test.mjs` 拿「朴素模型」随机对账 6.7 万次操作，
  CI 三平台都跑（`npm test`）。
  没覆盖的：新块来自 Rust 的**绝对偏移**那一段——要对齐得让 Rust 和前端跑同一个文档。
  （第 6 条本来只需清 `inflight` 或补一次 `update()`。）
- ✅ 已修：`virtual.ts` 的 `addHeightDelta` 原来每块都写一次 `spacer.style.height`
  → `recalibrate` 对 4.4 万个未测量块就是 4.4 万次样式写；现在批量时最后统一写一次。
- ✅ 已修：`edit.rs` 的 `refresh_defs` 只看「编辑起点那一行是不是定义行」+「文档里有没有已有定义」
  → 空文档里粘贴一段定义行在第二行往后的文本，不触发整篇重扫 → 这个定义永远进不了 `defs`。
  → **整段重写**（2026-12-02）：重扫条件改成「真相可能变了才重扫」的四条规则
  （已知定义落在编辑区里 / 编辑碰到了脚注引用 / 编辑区里有定义行 / 后面那条行的块起始身份翻转），
  口径见架构文档 3.11（差分 fuzz 与真相零失配）。既不漏粘贴，也不像老写法那样每敲一个 `[` 就重扫。
- `edit.rs:66` 撤销栈上限 1024 步（超限每键一次 `drain(0..1)`，约 57 KB memmove）——审计没要求的行为变更，没有设置项。**留着**：对「少占内存」是加分项，但要动得你点头。
- 不改（已评估）：`lib.rs` 在 `async fn` 里调阻塞式文件对话框，占住一个 tokio worker 直到用户关掉对话框。
  这正是 `tauri-plugin-dialog` 文档给的用法（`#[tauri::command] async fn` + `blocking_pick_file`，
  文档原话是 blocking 版「should *NOT* be used when running on the main thread」），
  对话框开着的时候应用本来就在等用户，影响很小；换 `spawn_blocking` 只是换了个池占线程。
- ✅ 已修：`atomic.rs` 原子写丢原文件权限位（Unix 下 `File::create` + 改名不再继承 mode）——
  `chmod 600` 的笔记保存一次就变成 644。现在写临时文件时把原文件的权限位拷过去（补了 Unix 单测）。
- ✅ 已清：`package.json` 去掉前端已不再 import 的 `@tauri-apps/plugin-dialog`、
  `@tauri-apps/plugin-fs`（Rust 侧的插件还在，对话框走 Rust API，不受影响）；
  `capabilities/default.json` 去掉 `dialog:default`——前端没有调用对话框插件的 IPC 命令，
  留着只是白给前端开权限。

### 连带影响：本机的实测路径变了

`open_document` 强制 `require_grant`（`lib.rs:69-80`），而授权只来自原生对话框或
**debug-only** 的 `debug_grant_path`（`lib.rs:95-100`）→ **`probe_mem.mjs` 在普通 release 构建里打不开文档**。
做内存 / 计时实测时要用 `CARGO_PROFILE_RELEASE_DEBUG_ASSERTIONS=true` 编
（opt-level 仍是 3，计时仍与旧数据可比）。
