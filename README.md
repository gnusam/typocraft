# MarkEditor

[![CI](https://github.com/laoertongxue/MarkEditor/actions/workflows/ci.yml/badge.svg)](https://github.com/laoertongxue/MarkEditor/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/laoertongxue/MarkEditor)](https://github.com/laoertongxue/MarkEditor/releases/latest)

> **Typora 级所见即所得 Markdown 编辑器** —— 源码原样写回，块级虚拟化，大文件不卡。Tauri 2 + Rust（comrak）+ 系统 WebView，支持 Windows / macOS / Linux。

*A Typora-style WYSIWYG Markdown editor. Block-level virtualization keeps the DOM small, so multi-megabyte documents open instantly — and your Markdown is written back byte-for-byte.*

![MarkEditor 主界面](docs/screenshot.png)

## 下载

从 [GitHub Releases](https://github.com/laoertongxue/MarkEditor/releases/latest) 下载对应平台的安装包：

| 平台 | 产物 |
|---|---|
| Windows x64 | `.msi`（通用）/ `.exe`（自定义安装器，可选桌面快捷方式、.md 关联、右键菜单） |
| macOS Apple Silicon | `.dmg`（Intel 版暂未构建） |
| Linux amd64 | `.deb` / `.AppImage` |

> **Windows 自定义安装器**（.exe）会在安装向导里提供四个选项：创建桌面快捷方式、关联 .md、加入右键菜单、注册为 .md 默认程序候选。安装只写入当前用户目录与 HKCU，不需要管理员权限；Windows 10/11 的默认程序仍需在系统设置里最终确认。
>
> ![Windows 安装选项](docs/installer-options.png)
>
> 安装包目前**未签名**。Windows 会出现 SmartScreen「未知发布者」提示；macOS 首次打开需右键 → 打开（或 `xattr -dr com.apple.quarantine <app>`）。
>
> 直接导出 PDF 依赖 WebView2，目前仅 Windows 支持；其他平台请先用「打印 / 另存为 PDF」。

## Installation sous Linux

Le script `scripts/install-linux.sh` construit le binaire release avec `docker compose` (ni Node ni Rust sur le poste) puis installe la commande `typocraft` pour l'utilisateur courant. Avec `--no-build`, il installe le binaire déjà construit. Les bibliothèques requises sur le poste sont listées en tête de `compose.yml`.

```bash
docker buildx bake --allow=network.host dev   # image de build, une fois
scripts/install-linux.sh
typocraft notes.md ../autre.md
```

Fichiers installés :

- `~/.local/bin/typocraft` (`~/.local/bin` doit être dans le `PATH`)
- `~/.local/share/applications/typocraft.desktop`
- `~/.local/share/icons/hicolor/128x128/apps/typocraft.png`

L'entrée `.desktop` propose Typocraft dans « Ouvrir avec » pour les fichiers Markdown, sans changer l'application par défaut.

La commande rend la main au terminal et la sortie de l'application va dans `~/.cache/typocraft/typocraft.log`. `TYPOCRAFT_FOREGROUND=1` la garde au premier plan.

## 特性

**编辑**

- 所见即所得：代理 textarea（Monaco 式）+ 渲染层自绘 caret，输入法候选窗不跑偏
- **源码为准**：保存时**原样写回字节**，不重排格式——`git diff` 干净，可与 agent 协作
- 段落命令：`Ctrl+0..6` = 正文 / 标题 1–6，外加引用、列表、任务、代码块、公式块、警告框、分割线、表格
- 右键菜单（21 项）；Shift+右键放行原生菜单
- 查找替换：`Ctrl+F` / `Ctrl+H`，支持上一个 / 下一个 / 替换 / 全部替换
- **专注模式**（`F8`）：当前块高亮，其余压暗；**只读模式**：在 Rust 侧统一拦住所有会改文档的调用
- **视图缩放** `Ctrl+=` / `Ctrl+-`、`Ctrl+Alt+0` 回 100%（走 WebView zoom，不影响虚拟滚动的测量）；**全屏** `F11`
- **保存所有** `Ctrl+Alt+S`；**复制为纯文本 / 复制为 HTML**（HTML 走剪贴板 `text/html`，粘到 Word / 邮件里是排好版的）
- 多标签页、自动保存、大纲面板、明暗主题、字号缩放
- **应用设置是独立整页**：外观、编辑器、文件、同步、版本、导出分区导航，有未保存状态
- **当前文档的阅读排版独立在顶栏 Aa**：可浮动在 Aa 下方，也可停靠到编辑区右侧；停靠宽度可拖动并记住，窗口窄于 900px 自动切回浮动，字号/版心按文件记住，不进入应用设置
- S3 图片上传在设置里可直接测试预签名连接，只测服务不产生测试文件
- **本地版本历史**：保存前自动留快照，可预览、与当前对比、恢复、删除；保留数量和天数可配；恢复先进入编辑器，可撤销
- **文件回收站**：当前文件可软删除到应用回收站，支持恢复和彻底删除；恢复时原路径被占用会生成带“恢复 时间”的新文件
- **S3 文件同步**：设置里单独配置 S3 API、同步根目录和远端前缀；可同步当前文档或整个笔记目录，支持保存后自动同步；本地与远端一致时直传，本地未改会取回远端，双方都改则生成 `*.s3-remote-*.md` 冲突副本
- 已移除设置里的最近打开列表，打开入口仍走 `Ctrl+O` / 文件对话框

**界面**

- **极简模式**：只留 46px 顶栏和多标签，专注写作
- **详细模式**：+ 上下文栏（路径/字数/行号/保存时间）、左侧大纲、左侧笔记库、右侧阅读排版停靠、底部「文档信息 | 性能信息」状态栏；两种模式共用同一套正文排版，切换不跳
- 多标签：活动标签关闭、未保存圆点、`+` 新建、标签多了横向滚动
- `Ctrl+Shift+M` 切模式，`Ctrl+E` 切源码，`Esc` 关面板
- **原生菜单栏**：Windows 为文件 / 编辑 / 段落 / 视图 / 同步与历史 / 系统；macOS 额外有应用菜单（关于/服务/隐藏/退出）与窗口菜单；条目与「更多」菜单共用同一套命令分发。编辑类（撤销 / 重做 / 剪切 / 复制 / 粘贴 / 全选 / 查找）和段落命令**刻意不注册加速键**，免得把输入框里的 `Ctrl+Z/C/V/A/F` 抢走
- 更多菜单按「文件 / 编辑 / 视图 / 同步与历史 / 系统」分组，避免把低频项混成一条长列表
- `Ctrl/Cmd+K` 打开可搜索命令面板：应用设置（可直达分区）、阅读设置、同步、历史、回收站、标签切换、最近打开和当前文档标题跳转都能直接搜到
- 键盘焦点使用统一 `:focus-visible` 样式；应用设置支持 Esc 保存退出和“有未保存更改”提示

**渲染**

- 语法高亮（Rust 侧 syntect，按块懒做，颜色交给 CSS，明暗主题可切）
- 数学公式（KaTeX）、Mermaid 图（懒加载）、GFM 表格、任务列表、脚注、引用式链接
- callout / 警告框（`> [!NOTE]` 五种类型）

**文件与导出**

- 拖放 `.md`、双击关联、设为默认打开程序；macOS Finder「打开方式」通过 Apple Event 接入
- 导出：自包含 HTML / 整篇 PNG / **直接落盘 PDF**（Windows，无打印框）
- 图片粘贴 / 拖入自动存到文档旁的 `.assets/`；可选 **S3 预签名 URL** 上传（密钥不落本地）
- S3 文件同步需要直接填 Access Key / Secret Key：Windows / macOS 存入系统钥匙串；Linux 回退到本机设置文件（0600）
- 版本历史里的“删除”仍是永久删除；回收站目前只覆盖文件，不覆盖历史版本
- 目录同步支持双向删除传播：本地删除会删除对应远端对象，远端删除会把本地文件移入回收站；只对上次同步记录过的路径生效
- 远端列表使用 ListObjectsV2 分页（单次同步上限 100,000 个对象）；本地删除传播失败时不会把文件重新下载回来

## 性能

块级虚拟化：只把视口附近的块放进 DOM，DOM 规模与文档长度解耦。

| 指标 | 全量 DOM | 块级虚拟化 |
|---|---|---|
| 2.6 MB / 12,916 块文档的 DOM 元素 | 52,604 | **约 108** |
| 首次布局 | 523 ms | **1–2 ms** |
| 总打开耗时 | 719 ms | **63–81 ms** |
| 滚动帧间隔 | — | 中位 **16.7 ms**（60 Hz vsync） |
| 高度估算误差 | — | **约 3%**（目标 < 5%） |

> 数字为本机 Tauri 真实 WebView2、release 构建实测；不同机器会有差异。

## 快速开始

### 环境要求

| | 要求 |
|---|---|
| Rust | stable（`rustup`） |
| Node.js | **20+**（Vite 8 / TypeScript 7；CI 锁 22） |
| Windows | WebView2（Win11 自带；Win10 装 [Evergreen bootstrapper](https://developer.microsoft.com/microsoft-edge/webview2/)） |
| macOS | Xcode Command Line Tools |
| Linux | `libwebkit2gtk-4.1-dev build-essential libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev` |

### 构建与运行

```bash
npm ci                 # 安装前端依赖
npm run tauri dev      # 开发模式（Vite + Rust 热重载）

npm run tauri build    # 生成当前平台安装包
#   Windows: src-tauri/target/release/bundle/msi/*.msi
#   macOS:   src-tauri/target/release/bundle/dmg/*.dmg
#   Linux:   src-tauri/target/release/bundle/{deb,appimage}/
```

### 测试

```bash
cargo test --manifest-path src-tauri/Cargo.toml --lib   # Rust 单元测试
npm run build                                           # 前端类型检查 + 构建
npm test                                                # 虚拟滚动对账测试
```

应用还带真窗口自检：启动后打开 `?selftest=1`（编辑 / IME / caret / 导出等 18 项断言）与 `?verify=1`（滚动、滚动中输入、定位）。

### Windows 构建提示

如果编译卡在「应用程序控制策略已阻止此文件 (os error 4551)」，通常是 **Smart App Control** 拦截了未签名的 rustc 产物：

1. 管理员 PowerShell 给构建目录加排除项：`Add-MpExclusion -Path 'src-tauri\target'`
2. 或在「Windows 安全中心 → 应用和浏览器控制 → 智能应用控制」中关闭

## 目录结构

```
src-tauri/          Rust：Tauri 命令、文档模型、块索引、渲染、导出、设置
  src/doc/          核心：切块、sourcepos、编辑、撤销栈、渲染、搜索、高亮
web/src/            前端：虚拟滚动器、代理 textarea、caret 映射、面板、段落命令
web/test/           前端单元测试
docs/               截图
scripts/            本地打包辅助脚本
.github/workflows/  CI（三平台测试 / 打包）+ Release 发布
```

## 项目状态

已实现并验收：虚拟化、源码为准编辑、IME、语法高亮、KaTeX / Mermaid、图片、S3、大纲、搜索替换、自动保存、段落命令与右键菜单、双模式界面、多标签、直接 PDF。

当前已知限制：

- macOS / Linux 安装包由 GitHub Actions 构建，本机未直接验证
- 原生菜单栏的 Windows 菜单已确认挂在窗口上并有 6 个顶级菜单；macOS 应用菜单/窗口菜单未在 macOS 实机验证（本机无 macOS 运行环境，交叉编译缺 cc 工具链），菜单项点击行为尚未逐项点过；视图缩放、全屏只在 Windows 实测；剪切 / 粘贴依赖系统合成的 `Ctrl+X` / `Ctrl+V`，焦点不在编辑区时可能无反应
- 直接落盘 PDF 仅 Windows（WebView2）
- 三平台真实输入法的人工验证未做（自动项全过）
- PNG 导出对超长文档可能触及浏览器画布上限
- S3 需要自建预签名服务
- 产物未签名

## License

MIT，见 [LICENSE](LICENSE)。
