# MarkEditor 发布手册

> 面向维护者：怎么出包、怎么签名、发版前查什么、CI 在干什么。
> 项目结构：后端 `src-tauri/`（Rust crate `md-editor`），前端 `web/`（Vite + TypeScript），
> 构建产物统一落在 `src-tauri/target/release/bundle/<target>/`。

---

## 0. 速查表

| 平台 | 在哪个目录跑 | 命令 | 产物 |
|---|---|---|---|
| Windows (MSI) | 项目根目录 | `npx tauri build --bundles msi` | `src-tauri/target/release/bundle/msi/MarkEditor_<版本>_x64_en-US.msi` |
| Windows (NSIS) | 项目根目录 | `powershell -ExecutionPolicy Bypass -File scripts\build-nsis.ps1` | `src-tauri/target/release/bundle/nsis/MarkEditor_<版本>_x64-setup.exe` |
| macOS (dmg) | 项目根目录 | `npx tauri build --bundles dmg` | `src-tauri/target/release/bundle/dmg/MarkEditor_<版本>_<arch>.dmg` |
| Linux (deb) | 项目根目录 | `npx tauri build --bundles deb` | `src-tauri/target/release/bundle/deb/markeditor_<版本>_amd64.deb` |
| Linux (AppImage) | 项目根目录 | `npx tauri build --bundles appimage` | `src-tauri/target/release/bundle/appimage/markeditor_<版本>_amd64.AppImage` |

> ⚠️ Windows **不要**直接跑 `npx tauri build --bundles nsis`，会被 Defender 拦死（见第 3 节）。
> ⚠️ 打包前先关掉正在运行的 MarkEditor，否则 `cargo` 覆写 `md-editor.exe` 会报「拒绝访问 (os error 5)」。

---

## 1. 前置环境

| 依赖 | 版本 | 说明 |
|---|---|---|
| Node | **20+，建议 22** | 项目用 vite 8 + typescript 7，Node 20 以下跑不动 |
| Rust | stable | `dtolnay/rust-toolchain@stable` 装的版本即可 |
| Tauri CLI | 2.13.x | 走 `npm ci` 装本地 `@tauri-apps/cli`，**不要**全局装 |

Windows 上 PowerShell 里 cargo 不在默认 PATH，先补上：

```powershell
$env:PATH="$env:USERPROFILE\.cargo\bin;$env:PATH"
```

npm 在 PowerShell 下要用 `npm.cmd`（`npm` 会被 PowerShell 的别名机制拦掉）。

Linux 上打包需要 Tauri 的系统依赖（CI 的 workflow 里已经装）：

```bash
sudo apt-get update
sudo apt-get install -y libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev
```

---

## 2. 各平台出包

### 2.1 Windows — MSI

MSI 由 WiX 工具链出，**不依赖** NSIS 插件，所以没有 Defender 那个坑，CI 里也走这条路。

```powershell
cd E:\MarkEditor
npx tauri build --bundles msi
```

产物：`src-tauri/target/release/bundle/msi/MarkEditor_0.1.0_x64_en-US.msi`（约 7.06 MiB）。

> 坑：MSI 捆绑曾报 `Couldn't find a .ico icon` —— `icons/icon.ico` 明明在（16/24/32/48/64/256 六个尺寸）。
> 根因是 bundler 没用默认的图标列表，必须在 `tauri.conf.json` 里**显式写** `bundle.icon`。
> 现在 `bundle.icon` 已经写死了，MSI 与 NSIS 都能出包。

### 2.2 Windows — NSIS（走脚本）

```powershell
cd E:\MarkEditor
powershell -ExecutionPolicy Bypass -File scripts\build-nsis.ps1
```

脚本干的事：先让 `tauri build --bundles nsis` 生成 NSIS 模板（这一步**预期失败**，因为插件被 Defender 隔离），
再把模板里仅有的 3 类插件调用换成 NSIS 自带能力，最后自己调 makensis 编译并把产物归位。

产物：`src-tauri/target/release/bundle/nsis/MarkEditor_0.1.0_x64-setup.exe`（约 5.58 MiB）。

脚本有两处必须注意的行为：
- 每处替换都**断言命中数**，命中数不对就抛错停下（防止 Tauri 改了模板却默默产出坏包）；
- makensis 失败自动**重试 3 次**（Defender 偶尔会连坐杀掉 makensis）。

### 2.3 macOS — dmg

必须在 macOS 上出（Linux/Windows 打不出能用的 dmg）。

```bash
cd /path/to/MarkEditor
npx tauri build --bundles dmg
```

产物：
- `src-tauri/target/release/bundle/dmg/MarkEditor_0.1.0_aarch64.dmg`（Apple Silicon）或 `..._x64.dmg`（Intel）
- `src-tauri/target/release/bundle/macos/MarkEditor.app`（未压缩的 app，签名/公证针对它）

> CI 矩阵里 macOS 用的是 `macos-latest`，那是 **arm64** 机，只会出 aarch64 的包。
> 要同时出 Intel 版，在 `release.yml` / `ci.yml` 的矩阵里再加一行 `macos-13`（x64）。

### 2.4 Linux — deb / AppImage

必须在 Linux 上出。

```bash
cd /path/to/MarkEditor
npx tauri build --bundles "deb,appimage"
```

> 引号不能省。PowerShell 里不加引号，`deb,appimage` 会被解析成两个参数传给 `--bundles`。

产物：
- `src-tauri/target/release/bundle/deb/markeditor_0.1.0_amd64.deb`
- `src-tauri/target/release/bundle/appimage/markeditor_0.1.0_amd64.AppImage`

AppImage 需要 FUSE 才能运行；构建机上如果提示缺 FUSE，Ubuntu 24.04 装 `libfuse2t64`、22.04 装 `libfuse2`。

---

## 3. Windows 的 NSIS 坑：Defender 误报 `nsis_tauri_utils.dll`

### 3.1 症状

```powershell
npx tauri build --bundles nsis
# → Failed to bundle app with makensis
```

报错只有这一句，**看起来像"静默崩溃"**。真正的原因被吞掉了，拿回 makensis 手动复现才看得到：

```
Plugin not found, cannot call nsis_tauri_utils::SemverCompare
```

出错位置在模板的 `pages\reinstall.nsh` 上。

### 3.2 根因

**Windows Defender 把 Tauri 的 NSIS 插件 `nsis_tauri_utils.dll` 误判成木马并当场隔离**：

```
ThreatName : Trojan:Win32/Wacatac.H!ml
Resources  : ...\tauri\NSIS-plugins\nsis_tauri_utils-0.6.1\Plugins\x86-unicode\nsis_tauri_utils.dll
```

每次 `tauri build` 把插件解压出来，都会被 Defender 立刻删掉（实测连续 5 次被隔离）。
`amd64-unicode` 和 `x86-ansi` 两份没被误判，但 **makensis 是 32 位进程、只吃 x86-unicode 那份**，所以照样挂。

### 3.3 绕过办法（项目采用的做法）

不去求 Defender 加白名单（要管理员权限，而且削弱这台机器的防护），而是**让安装包不再需要那个插件**。
Tauri 的 NSIS 模板里插件调用总共只有 3 类，全部能用 NSIS 自带能力替代：

| 插件调用 | 出现位置 | 换成 | 注意 |
|---|---|---|---|
| `SemverCompare` | `installer.nsi`、`pages/reinstall.nsh` | `!insertmacro VersionCompareCall` | **返回值约定不同**：插件返回 -1/0/1，NSIS 返回 0/1/**2**（2 = 对方更新）→ 必须用 `StrCmp` 把 2 映射回 -1 |
| `StrReplace` | `process.nsh` ×4 | `!insertmacro WordReplaceCall ... -1` | -1 = 全部替换 |
| `RunAsUser` | `installer.nsi` ×2 | `ExecShell "open"` | 同样异步起进程；当前是每用户安装，无需提权回落 |

另外**必须删掉模板里的 `!addplugindir`**（2 行）：留着会让 makensis 去扫那个被 Defender 盯着的目录，
实测 makensis 被**连坐终止**——退出码 `0xC0000005`（访问冲突）且 stdout/stderr **全空**。

这套替换已固化成 `scripts/build-nsis.ps1`（生成模板 → 改模板 → 跑 makensis → 归位产物），
每处替换都断言命中数，makensis 失败重试 3 次。**CI 里不要试图绕过这个脚本**，Windows 只出 MSI。

### 3.4 如果还是想用官方流程：给 Defender 加白名单

只建议在**专用的打包机**上做（会削弱该机的防护）。**以下命令需要管理员权限**：
右键「以管理员身份运行」PowerShell，或在管理员 PowerShell 里执行。

```powershell
# 1) 把 Tauri 解压出来的 NSIS 目录整个排除（插件 + makensis 都在这下面）
Add-MpPreference -ExclusionPath "$env:LOCALAPPDATA\tauri"

# 2) 排除构建产物目录（cargo 会把插件解压到 target 下）
Add-MpPreference -ExclusionPath "E:\MarkEditor\src-tauri\target"

# 3) 可选：直接排除 makensis 进程
Add-MpPreference -ExclusionProcess "makensis.exe"

# 查看当前排除项
Get-MpPreference | Select-Object -ExpandProperty ExclusionPath

# 临时关掉实时防护（打完包记得开回来，代价最大，慎用）
# Set-MpPreference -DisableRealtimeMonitoring $true
# Set-MpPreference -DisableRealtimeMonitoring $false
```

删除排除项：

```powershell
Remove-MpPreference -ExclusionPath "$env:LOCALAPPDATA\tauri"
Remove-MpPreference -ExclusionPath "E:\MarkEditor\src-tauri\target"
```

注意点：
- 需要管理员权限，缺权限会报「拒绝访问」；
- 某些公司电脑 Defender 是**被动模式**（由第三方杀软接管），`Add-MpPreference` 会报不支持，这种机器加白名单也没用；
- 就算加了白名单，Defender 也可能拦 `nsis_tauri_utils.dll` 的**下载/解压**动作（`ExclusionPath` 覆盖解压目录，`ExclusionProcess` 只覆盖进程）——所以白名单**不保证**一次成功，脚本路线仍然是唯一稳定解。

---

## 4. 代码签名

> **当前状态：本仓库没有任何签名证书，所有产物都是未签名的。**
> 未签名不影响功能：macOS 首次打开要右键打开（或 `xattr -dr com.apple.quarantine <app>`），
> Windows 会弹 SmartScreen「未知发布者」警告。签名需要花钱买证书（Windows）或 Apple 开发者账号（macOS）。

### 4.1 Windows（Authenticode）

**配置位置**：`src-tauri/tauri.conf.json` 的 `bundle.windows` 段：

```jsonc
"windows": {
  "certificateThumbprint": "…证书指纹…",   // 证书装在系统证书库里时用
  "timestampUrl": "http://timestamp.digeststamps.com",
  "digestAlgorithm": "sha256",
  "signCommand": "…"                        // 或者自定义签名命令
}
```

**另一种走法（CI 用这个）**：证书以 PFX 文件形式存在，用 `signtool` 签。CI 里因为不能改
`tauri.conf.json`，用的是「先出包、再用 signtool 签 MSI」的方式，secret 名字见 `release.yml`：

| 环境变量 / secret | 含义 |
|---|---|
| `WINDOWS_CERT_PFX_BASE64` | PFX 证书文件的 base64（`[Convert]::FromBase64String` 解回 .pfx） |
| `WINDOWS_CERT_PASSWORD` | PFX 密码 |

手工签名的命令（`signtool.exe` 随 Windows SDK 装，GitHub 的 windows runner 上直接可用）：

```powershell
signtool sign /fd sha256 /td sha256 /tr http://timestamp.digeststamps.com `
  /f cert.pfx /p "<PFX 密码>" "src-tauri\target\release\bundle\msi\MarkEditor_0.1.0_x64_en-US.msi"

signtool verify /pa "src-tauri\target\release\bundle\msi\MarkEditor_0.1.0_x64_en-US.msi"
```

> 注意：`TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` 是 **Tauri updater 插件**用来签
> 更新包的密钥，**不是** Windows 安装包签名用的。本项目没接 updater 插件，这两个变量用不上。

### 4.2 macOS（Developer ID + 公证）

**配置位置**：`src-tauri/tauri.conf.json` 的 `bundle.macOS` 段（可选）：

```jsonc
"macOS": {
  "signingIdentity": "Developer ID Application: Your Name (TEAMID)",
  "entitlements": "…"
}
```

CI 里走环境变量（tauri 的 bundler 会自己导入证书、签名、再调 notarytool 公证）：

| 环境变量 | 含义 |
|---|---|
| `APPLE_CERTIFICATE` | **base64 编码**的 .p12 证书 |
| `APPLE_CERTIFICATE_PASSWORD` | .p12 密码 |
| `APPLE_SIGNING_IDENTITY` | 签名身份，如 `Developer ID Application: Xxx (TEAMID)` |
| `APPLE_ID` | Apple ID（公证用） |
| `APPLE_PASSWORD` | Apple ID 的**专用密码**（不是登录密码） |
| `APPLE_TEAM_ID` | 开发者团队 ID |

没配 `APPLE_*` 时，bundler 不会签名也不会公证，**出包照样成功**（就是未签名包）。

> `release.yml` 里这些变量是**只在值非空时才注入**到构建环境的：GitHub 对缺失的 secret 会给一个空字符串，
> 而 tauri 是用 `env::var` 判断有没有配置的，空字符串会被当成"已配置" → 构建直接失败。

未签名包的绕过（用户侧）：

```bash
xattr -dr com.apple.quarantine /Applications/MarkEditor.app
```

### 4.3 Linux

Linux 一般**不做代码签名**：deb 的信任来自 apt 仓库的 Release 签名（由打包者/仓库维护者负责，不是应用签名），
AppImage 本身没有签名机制。想让用户能校验完整性的话，在 Release 说明里给 sha256 即可：

```bash
sha256sum src-tauri/target/release/bundle/deb/*.deb
```

---

## 5. 发布前检查清单

### 5.1 必跑的三条命令

```powershell
cd E:\MarkEditor
$env:PATH="$env:USERPROFILE\.cargo\bin;$env:PATH"

# 1) Rust 单测（当前 107 个用例全过）
cargo test --manifest-path src-tauri/Cargo.toml --lib

# 2) 前端类型检查 + 构建（产物在 web/dist）
npm.cmd run build

# 3) 静态检查：clippy 当前有 15 条既有告警（lib），不阻断；告警清零后可加 -D warnings
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets
```

补充：`cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` 目前**对既有代码不通过**（会报 diff），
CI 里是 `continue-on-error` 的非阻断步骤。真要收干净需要一次性 `cargo fmt`，属于独立改动。

### 5.2 产物大小

出包后核对体积，跟已知基线对比，异常偏大/偏小都要查原因：

| 产物 | 基线（0.1.0） |
|---|---|
| `MarkEditor_0.1.0_x64_en-US.msi` | 7.06 MiB |
| `MarkEditor_0.1.0_x64-setup.exe`（NSIS） | 5.58 MiB |

```powershell
Get-ChildItem src-tauri\target\release\bundle -Recurse -File |
  Select-Object Name, @{n='MiB';e={[math]::Round($_.Length/1MB,2)}}
```

### 5.3 版本号一致性

`package.json`、`src-tauri/tauri.conf.json`、git tag 三处必须一致：

```powershell
node -p "require('./package.json').version"        # 0.1.0
(Get-Content src-tauri\tauri.conf.json -Raw | ConvertFrom-Json).version
```

`release.yml` 里也会自动校验 `tag == v<package.json 版本>`，不一致直接失败。

### 5.4 fileAssociations 验证

配置在 `tauri.conf.json` 的 `bundle.fileAssociations`：扩展名 `md / markdown / mdown / mkd`，
ProgId `MarkEditor.<ext>`（MSI），`name` = `Markdown 文档`（NSIS 用的 ProgId 名字）。

**A. 看 MSI 里的表**（`Extension` / `Verb` / `ProgId`）：

```powershell
$msi = 'E:\MarkEditor\src-tauri\target\release\bundle\msi\MarkEditor_0.1.0_x64_en-US.msi'
$installer = New-Object -ComObject WindowsInstaller.Installer
$db = $installer.OpenDatabase($msi, 0)   # 0 = 只读

# Extension 表
$view = $db.OpenView('SELECT `Extension`, `Component_`, `ProgId_`, `MIME_` FROM `Extension`')
$view.Execute()
while ($rec = $view.Fetch()) {
  # 索引必须是字面量：$rec.StringData($i) 传变量会取不到值
  Write-Output ("{0} | {1} | {2} | {3}" -f $rec.StringData(1), $rec.StringData(2), $rec.StringData(3), $rec.StringData(4))
}

# Verb 表
$view = $db.OpenView('SELECT `Extension_`, `Verb`, `Sequence`, `Command` FROM `Verb`')
$view.Execute()
while ($rec = $view.Fetch()) {
  Write-Output ("{0} | {1} | {2} | {3}" -f $rec.StringData(1), $rec.StringData(2), $rec.StringData(3), $rec.StringData(4))
}

# ProgId 表
$view = $db.OpenView('SELECT `ProgId`, `ProgId_Parent`, `Description` FROM `ProgId`')
$view.Execute()
while ($rec = $view.Fetch()) {
  Write-Output ("{0} | {1} | {2}" -f $rec.StringData(1), $rec.StringData(2), $rec.StringData(3))
}
```

当前 MSI 的预期输出：

```
Extension: md | Path | MarkEditor.md |      （markdown / mdown / mkd 同理）
Verb:      md | open |  | Open with MarkEditor
ProgId:    MarkEditor.md |  |
```

> 注意 SQL 里的反引号要写在**单引号** PowerShell 字符串里（单引号里反引号是字面量）。
> 另外 `Extension` 表没有 `Verb`/`ProgId` 这两个字段名，`Verb` 表用的是 `Extension_`，写错列名会报 `OpenView,Sql`。

**B. 装完之后查注册表**（MSI 是每用户安装，键落在 `HKCU\Software\Classes`；`HKCR` 是合并视图）：

```powershell
# NSIS 包：ProgId 叫「Markdown 文档」
Get-ItemProperty 'Registry::HKEY_CURRENT_USER\Software\Classes\.md' | Select-Object -ExpandProperty '(default)'
Get-ItemProperty 'Registry::HKEY_CURRENT_USER\Software\Classes\Markdown 文档\shell\open\command' | Select-Object -ExpandProperty '(default)'
# → "…\MarkEditor\md-editor.exe" "%1"
```

**C. 装完再卸**，确认 `.md` 的默认值被还原、旧默认处理器被备份而不是删除：

```powershell
Get-Item 'Registry::HKEY_CURRENT_USER\Software\Classes' | Where-Object { $_.PSChildName -like '*.md*' -or $_.PSChildName -like 'Markdown*' }
```

### 5.5 双击 .md 验收

1. **先确认应用没在跑**（单实例插件会把新进程立刻交接给旧实例，不先确认会误判成「双击没反应」）：

   ```powershell
   Get-Process md-editor -ErrorAction SilentlyContinue
   ```

2. 在资源管理器里双击一个 `.md` 文件 → 应该拉起**安装版** MarkEditor 并显示内容。
3. 命令行验证 shell 真的带上了文件路径：

   ```powershell
   Start-Process "C:\path\to\some.md"
   Get-CimInstance Win32_Process -Filter "Name='md-editor.exe'" | Select-Object ProcessId, CommandLine
   # CommandLine 里应带 "…\some.md"
   ```

4. **热启动**：应用已经开着的时候，再双击另一个 `.md` → 应该是**同一个进程**（pid 不变）切换文档，
   不是新开进程；切走前原文档会先自动存盘。
5. **卸载后**再双击 `.md` → 应该回到原来的默认程序（如 `MdView`），本应用的 ProgId 键消失。

> macOS 走 `RunEvent::Opened`，Linux 走 argv + 单实例插件，三平台的详细对照见
> `md-editor-plan.md` 第 17 章的验收表（FA.1–FA.6）。

---

## 6. CI 说明

仓库里有两个 workflow：

### 6.1 `.github/workflows/ci.yml` —— 持续集成

**触发**：push / pull_request（不区分分支）。

| job | 干什么 | 平台 |
|---|---|---|
| `test` | `npm ci` → `npm run build`（tsc 类型检查 + vite 构建）→ `cargo test --manifest-path src-tauri/Cargo.toml --lib` | ubuntu / macos / windows 三平台矩阵 |
| `build` | 依赖 `test` 通过后出安装包，上传成 artifact | 同上三平台 |
| `lint` | `cargo clippy --all-targets`（当前 15 条告警，**不**加 `-D warnings`，否则必红）+ `cargo fmt --check`（对既有代码不通过，`continue-on-error` 不阻断） | ubuntu |

各平台的打包命令（Windows 只出 MSI，原因见第 3 节）：

| 平台 | 命令 |
|---|---|
| Linux | `npx tauri build --bundles "deb,appimage"` |
| macOS | `npx tauri build --bundles dmg` |
| Windows | `npx tauri build --bundles msi` |

**artifact 在哪**：CI 运行页面底部的 Artifacts 栏，名字是 `MarkEditor-<平台>-<版本>`
（如 `MarkEditor-windows-latest-0.1.0`）。本地对应的产物在 `src-tauri/target/release/bundle/`。

### 6.2 `.github/workflows/release.yml` —— 发版

**触发**：push 一个 `v*` tag，例如：

```powershell
git tag v0.1.0
git push origin v0.1.0
```

流程：三平台并行出包 → 归一化成带版本号的文件名（`MarkEditor_0.1.0_x64.msi` /
`MarkEditor_0.1.0_macOS_aarch64.dmg` / `MarkEditor_0.1.0_amd64.deb` /
`MarkEditor_0.1.0_amd64.AppImage`）→ 上传 artifact → 合并后创建 GitHub Release（附件就是上面这些文件）。

签名是**可选**的：secret 没配就出未签名包，**不会让发布失败**。要签就配这些 secret：

| secret | 平台 | 作用 |
|---|---|---|
| `APPLE_CERTIFICATE` / `APPLE_CERTIFICATE_PASSWORD` / `APPLE_SIGNING_IDENTITY` | macOS | 导入证书并签名 |
| `APPLE_ID` / `APPLE_PASSWORD` / `APPLE_TEAM_ID` | macOS | notarytool 公证 |
| `WINDOWS_CERT_PFX_BASE64` / `WINDOWS_CERT_PASSWORD` | Windows | signtool 签 MSI |

workflow 里还会校验 `tag` 和 `package.json` 的版本号是否一致，不一致直接失败（避免发出版本号骗人的包）。

### 6.3 本地复现 CI 的每一步

```powershell
cd E:\MarkEditor
$env:PATH="$env:USERPROFILE\.cargo\bin;$env:PATH"

# test job
npm.cmd ci
npm.cmd run build
cargo test --manifest-path src-tauri/Cargo.toml --lib

# lint job
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check

# build job（Windows 分支）
npx tauri build --bundles msi
```

改 workflow 之后想确认 YAML 没写错，可以本地跑 actionlint：

```bash
actionlint .github/workflows/ci.yml .github/workflows/release.yml
```

---

## 7. 一次完整发版的动作清单

1. 改 `package.json` 和 `src-tauri/tauri.conf.json` 的 `version`（两处都要改）。
2. 跑第 5.1 节的三条命令，全绿。
3. 打 tag 并推送：`git tag v0.1.0 && git push origin v0.1.0`。
4. 等 `.github/workflows/release.yml` 跑完，确认 Release 页面上的附件齐全：
   `MarkEditor_<版本>_x64.msi`、`MarkEditor_<版本>_macOS_<arch>.dmg`、
   `MarkEditor_<版本>_amd64.deb`、`MarkEditor_<版本>_amd64.AppImage`。
5. Windows 的 NSIS 安装包不在 CI 里（Defender 的坑），需要单独用
   `scripts\build-nsis.ps1` 出，手动挂到 Release 上。
6. Release 说明里写明「产物未签名」以及对应的绕过方式（第 4 节）。
