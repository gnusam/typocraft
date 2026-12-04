# MarkEditor

> **Typora 级所见即所得 Markdown 编辑器** —— 源码原样写回，块级虚拟化，大文件不卡。
> Tauri 2 + Rust（comrak）+ 系统 WebView，Windows / macOS / Linux。

*A Typora-style WYSIWYG Markdown editor. Block-level virtualization keeps the DOM small, so
multi-megabyte documents open instantly — and your Markdown is written back byte-for-byte.*

![MarkEditor 主界面](docs/screenshot.png)

---

## 为什么要有它

Typora 卡，慢的**不是解析**：665 KB 的 Markdown 全文解析只要 **6 ms**。慢的是它把整篇文档塞进
**一个 DOM**——12,916 个块、52,604 个元素，光首次布局就要 **523 ms**，打开一个 2.6 MB 的文件
要 **719 ms**（社区实测 Typora 8.2 秒）。

照抄 Typora 的架构必然继续卡。MarkEditor 的做法是**把渲染层虚拟化**：

| 指标 | 全量 DOM | **块级虚拟化** | 比值 |
|---|---|---|---|
| DOM 元素 | 52,604 | **108** | **487×** |
| 首次布局 | 523.2 ms | **1.2–2.0 ms** | **~300×** |
| 总打开耗时 | 719.5 ms | **62.7–80.7 ms** | **~10×** |
| 滚到文末的 DOM 规模 | 52,604 | **99 个元素** | 不随文档长度增长 |
| 滚动帧间隔 | — | 中位 **16.7 ms**（贴 60 Hz vsync） | ✅ |
| 高度估算误差 | — | **+3.00%**（目标 < 5%） | ✅ |
| 滚动跳动 | — | **0.0 px** | ✅ |

> 样本：2.6 MB / 12,916 块，release 构建，Tauri 真实 WebView2。完整实测见
> [`md-editor-architecture.md`](md-editor-architecture.md) 第 12–13 章。

## 特性

**编辑**
- 所所见即所得：代理 textarea（Monaco 式）+ 渲染层自绘 caret，输入法候选窗不跑偏
- **源码为准（Model B）**：保存时**原样写回字节**，不重排格式——`git diff` 干净，可与 agent 协作
- 段落命令：`Ctrl+0..6` = 正文 / 标题 1–6，外加引用、列表、任务、代码块、公式块、警告框、分割线、表格
- 右键菜单：Shift+右键放行原生菜单；菜单 21 项
- 查找替换：面板内完成（Ctrl+F / Ctrl+H），支持上一个/下一个、替换、全部替换
- 多标签页、自动保存、大纲面板、明暗主题、字号缩放
- **极简 / 详细双模式**：极简只留一条顶栏；详细展开上下文栏、大纲、设置停靠与底部
  「文档信息 | 性能信息」状态栏；正文排版两档一致，切换不跳
- 设置面板：主题卡、字号/版心、窗口模式、拼写检查、自动保存、图片目录与粘贴上传、
  默认导出格式；S3 与最近打开折叠在高级里

**渲染**
- 语法高亮（Rust 侧 syntect，按块懒做，颜色交给 CSS，明暗主题可切）
- 数学公式（KaTeX）、Mermaid 图（懒加载）、GFM 表格、任务列表、脚注、引用式链接
- callout / 警告框（`> [!NOTE]` 五种类型）

**文件**
- 拖放 `.md`、双击关联、设为默认打开程序
- 导出：自包含 HTML / 整篇 PNG / **直接落盘 PDF（WebView2 PrintToPdf，不弹打印框）**
- 图片粘贴/拖入自动存到文档旁的 `.assets/` 目录；可选 **S3 预签名 URL** 上传（**密钥不落本地**）

## 架构：三个关键决策

1. **块级虚拟化渲染** —— 只挂视口附近的块，DOM 规模与文档长度解耦（详见架构文档第 3 章）。
2. **Model B（源码为准）** —— 磁盘上的字节是唯一真相，编辑器只维护"源码 ↔ 视图"映射。
   不从 AST 反序列化，格式永不被重排。
3. **Rust 只负责解析与索引，重元素交给前端** —— comrak 建块索引；KaTeX / mermaid / 本地图片
   在块挂载时懒渲染。Rust 侧**不存**密钥、不存"当前文档"这类隐藏状态（命令显式带 `tab`）。

解析内核是 [comrak](https://github.com/kivikakk/comrak)（CommonMark + GFM，Rust）。

## 快速开始

### 环境要求

| | 要求 |
|---|---|
| Rust | stable（`rustup`） |
| Node.js | **20+**（vite 8 / typescript 7；CI 锁 22） |
| Windows | WebView2（Win11 自带，Win10 需装 [Evergreen bootstrapper](https://developer.microsoft.com/microsoft-edge/webview2/)） |
| macOS | Xcode Command Line Tools |
| Linux | `libwebkit2gtk-4.1-dev build-essential libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev` |

### 构建与运行

```bash
npm ci                 # 装前端依赖
npm run tauri dev      # 开发模式（Vite + Rust 热重载）

npm run tauri build    # 出安装包
#   Windows: src-tauri/target/release/bundle/msi/*.msi（NSIS 见 docs/RELEASE.md）
#   macOS:   src-tauri/target/release/bundle/dmg/*.dmg
#   Linux:   src-tauri/target/release/bundle/{deb,appimage}/
```

> **Windows 上编译卡在「应用程序控制策略已阻止此文件 (os error 4551)」？**
> 那是 **Smart App Control**（智能应用控制）对未签名 exe 的拦截——rustc 生成的
> build script 和产物 exe 都算。两条出路：
> 1. 管理员 PowerShell 给构建目录加排除项：`Add-MpExclusion -Path 'src-tauri\target'`
> 2. 关掉「Windows 安全中心 → 应用和浏览器控制 → 智能应用控制」
>
> 还有一个连带的坑：产物被 Defender 误报（`Wacatac.H!ml`）隔离了但 `.fingerprint` 还在 →
> cargo 认为"Fresh" → 报 `can't find crate for 'tauri'`。这不是 cargo 坏了，是产物没了。
> 详见 `md-editor-architecture.md` 的坑 D29。GitHub Actions 的 runner 不受影响。

### 测试

```bash
cargo test --manifest-path src-tauri/Cargo.toml --lib   # Rust 单元测试
cargo test --manifest-path md-bench/Cargo.toml --bin bench   # 基准工具自测
npm run build                                            # 前端类型检查 + 构建
```

前端还带一套**真窗口自检**（`?selftest=1`）：IME 守卫、caret 往返、按键→上屏耗时、
段落命令改写、查找替换、滚动定位等 18 项断言。

## 目录结构

```
src-tauri/          Rust 侧：Tauri 命令、文档模型、块索引、渲染、导出、设置
  src/doc/          核心：切块、sourcepos、编辑、撤销栈、渲染、搜索、高亮
web/src/            前端：虚拟滚动器、代理 textarea、caret 映射、面板、段落命令
md-bench/           性能基准与真窗口验收脚本（release 构建测性能）
docs/               发布手册、截图
.github/workflows/  CI（三平台测试 / 打包）+ 发布工作流
```

## 项目状态

M0–M9 已落地并逐条**真窗口**验收（见 [`md-editor-plan.md`](md-editor-plan.md) 第 5 章）。
已实现：虚拟化、编辑模型、IME、语法高亮、KaTeX / mermaid、图片、S3、大纲、搜索、查找替换、
自动保存、段落命令与右键菜单、打包与 CI。

键入路径也做了优化（2026-12-01）：`Document::replace` 改成原地替换，
每键从 **1.05 ms / 4.5 MB 分配**降到 **0.04–0.14 ms / 12 KB**（2.38 MB 文档实测 A/B），
前端偏移表也不再每键新建。详见架构文档 3.10 节。

2026-12-04（SAC 解除后本机第一次能完整验证）：差分 fuzz 加压到 **1024 种子 × 200 步
（20.48 万次编辑 + 撤销/重做）零失配**，又查出 12 个真 bug（HTML / 表格 / 围栏的块边界、
整篇重建的 HTML 同步、刷新后的旧标签会话…），全部修掉并配单测；
release 真窗口 **18/18 自检**、按键→上屏 **中位 3.4 ms / P95 4.9 ms**。
详见计划文档 M11.7、架构文档 3.11.3。

2026-12-04 UI 重做：按「极简模式 / 详细模式」双档重做外壳与设置面板——
顶栏收成 46px、多标签常驻、窗口模式可切、744px / 16.5px / 1.8 正文、
详细模式带大纲/上下文栏/设置停靠/底部状态栏。`?selftest=1` 18/18、`?verify=1` 3/3、
M11 审计 8/8；详见计划文档 M12、架构文档 3.12。

已知限制（详见架构文档第 8 章）：

- macOS / Linux 的安装包与签名依赖 GitHub Actions（**从未在本机跑过**）
- 直接落盘 PDF 依赖 WebView2（Windows）；macOS / Linux 暂无等价实现
- 三平台**真实输入法**的人工验证项未做（自动项全过）
- PNG 导出对超长文档可能触及浏览器画布上限（未加限高）
- S3 需自建预签名服务，本机只做了假 fetch 自检
- 产物**未签名**（无证书）
- Windows 上若 Smart App Control 处于强制模式，编译产物会被拦（见上面「构建与运行」的提示）

## 文档

| 文档 | 内容 |
|---|---|
| [`md-editor-plan.md`](md-editor-plan.md) | 实施计划、里程碑、验收表、坑清单摘要 |
| [`md-editor-architecture.md`](md-editor-architecture.md) | 架构决策、全部实测数据、坑清单（14 章）、风险清单 |
| [`docs/RELEASE.md`](docs/RELEASE.md) | 打包、发布、CI、发版流程 |

## License

MIT，见 [LICENSE](LICENSE)。
