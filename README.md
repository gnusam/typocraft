<div align="center">

# Typocraft

**A WYSIWYG Markdown editor that leaves your source alone.**

Write on the rendered page, keep plain `.md` files. Built with Tauri 2 and Rust.

English | [Français](README.fr.md) | [Español](README.es.md)

<img src="docs/screenshots/en.png" alt="Typocraft showing the notes library, the outline and a rendered document with a diagram, a table, a callout, tasks and a formula">

</div>

## Features

### Write

- Edit directly in the rendered document, or switch to source mode.
- Saving does not reformat your Markdown, so diffs show only what you changed.
- Tabs, outline, find and replace, command palette.
- Minimal or detailed layout, focus mode, read-only mode, light and dark themes.

### Render

- GitHub-style tables, task lists, footnotes and `> [!NOTE]` callouts.
- Mermaid diagrams, KaTeX math, highlighted code blocks.
- Only the blocks near the viewport are rendered, so long documents stay fast.

### Keep your files safe

- Files changed by other programs reload automatically. If you have unsaved edits, you choose which version wins.
- Local version history and an in-app trash.
- A folder of Markdown files works as a notes library, with a collapsible subfolder tree, a fuzzy filter by file name, tags and stars.
- Pasted images are saved in a `<name>.assets` folder next to the document.
- Optional sync with S3-compatible storage. Conflicts become a separate copy, never a silent overwrite.
- Export to HTML or PNG.

### Shortcuts

| Keys | Action |
| --- | --- |
| `Ctrl+K` | Command palette |
| `Ctrl+E` | Source mode |
| `Ctrl+Shift+M` | Minimal or detailed layout |
| `Ctrl+Shift+O` | Outline |
| `Ctrl+B` | Bold |
| `Ctrl+I` | Italic |
| `Ctrl+Shift+X` | Strikethrough |
| `` Ctrl+Shift+` `` | Inline code |
| `Ctrl+Shift+K` | Link |
| `F8` | Focus mode |

## Install

Typocraft ships for Linux and Windows, both x86_64. Every release is published on [GitHub Releases](https://github.com/gnusam/typocraft/releases) with signed binaries.

### Linux, from a release

This installs the signed binary of the latest release under `~/.local`, without compiling anything.

You need:

- At run time: `webkit2gtk-4.1`, `gtk3`, `libsoup3`, `glib2`, `cairo`, `gdk-pixbuf2`, `dbus`, `wayland` (Arch package names).
- For file dialogs: `xdg-desktop-portal` with a backend such as GTK or KDE.
- For the install script: `xdg-utils`, `curl` and `minisign` (`sudo pacman -S minisign` or `sudo apt install minisign`), which checks the signature before anything is installed.
- `~/.local/bin` in your `PATH`.

```bash
git clone https://github.com/gnusam/typocraft.git
cd typocraft
scripts/install-linux.sh --release            # latest release
scripts/install-linux.sh --release v0.3.0     # or a given version
```

Then open files, or a folder to use it as your notes library:

```bash
typocraft notes.md todo.md
typocraft ~/notes
```

The installer adds Typocraft to "Open with" for Markdown files and leaves your default application unchanged. Logs go to `~/.cache/typocraft/typocraft.log`; set `TYPOCRAFT_FOREGROUND=1` to keep the app attached to the terminal.

### Linux, from source

The build runs in Docker, so you need neither Node.js nor Rust on your machine. The run-time requirements are the same as above, plus Docker with Compose and Buildx, run by a user with UID 1000.

```bash
git clone https://github.com/gnusam/typocraft.git
cd typocraft
docker buildx bake --allow=network.host dev   # build image, once
scripts/install-linux.sh                      # release build, installed under ~/.local
```

### Windows

Download `typocraft-windows-x86_64-setup.exe` from the [latest release](https://github.com/gnusam/typocraft/releases/latest/download/typocraft-windows-x86_64-setup.exe) and run it. The installer works per user and needs no administrator rights.

The installer is not signed with an Authenticode certificate, so SmartScreen warns you the first time: click "More info", then "Run anyway". Updates are signed separately and checked by Typocraft itself.

## Updates

Typocraft looks for a new release 60 seconds after it starts, then every 6 hours. A new version is downloaded silently, its signature is verified, and a small notice tells you it is ready. It runs at the next launch, so an open document is never interrupted. On Windows the update is installed when you close the app.

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#333333", "primaryTextColor": "#ffffff", "primaryBorderColor": "#F5A623", "lineColor": "#F5A623", "clusterBkg": "#FFF8EC", "clusterBorder": "#F5A623", "titleColor": "#333333", "background": "#ffffff", "textColor": "#333333", "secondaryColor": "#FFF8EC", "secondaryTextColor": "#333333", "tertiaryColor": "#ffffff", "tertiaryTextColor": "#333333", "edgeLabelBackground": "#ffffff", "labelBackground": "#ffffff", "fontFamily": "system-ui, sans-serif"}, "themeCSS": ".edgeLabel, .edgeLabel p, .edgeLabel span, .edgeLabel div { color: #333333 !important; background: #ffffff !important; } .edgeLabel rect, .edgeLabel foreignObject div { fill: #ffffff !important; background: #ffffff !important; }"}}%%
flowchart TB
    subgraph PU["Publication"]
        TG["Tag<br/>vX.Y.Z"]:::main
        CI["CI builds<br/>and signs"]:::worker
        RL["GitHub<br/>release"]:::lead
    end
    subgraph PC["Your machine"]
        CK["Check at launch,<br/>then every 6 h"]:::main
        VF["Signature<br/>verified"]:::worker
        RP["Binary<br/>replaced"]:::worker
        RS["New version at<br/>next launch"]:::lead
    end
    TG --> CI --> RL --> CK --> VF --> RP --> RS
    classDef worker fill:#333333,stroke:#F5A623,color:#ffffff,stroke-width:2px;
    classDef lead fill:#F5A623,stroke:#333333,color:#333333,stroke-width:2px;
    classDef main fill:#FFF8EC,stroke:#F5A623,color:#333333,stroke-width:1px;
```

- Binaries are signed, and nothing is written to disk before the signature is valid. A failed update leaves the installed version untouched and is retried at the next check.
- On Linux, only the copy in `~/.local/bin/typocraft` updates itself. A development build, a binary run from elsewhere or a copy started with a profile never does.
- To turn updates off, use the "Updates" category in the settings. The same page shows the installed version and any version waiting for the next launch.
- If a version does not start, reinstall a known one with `scripts/install-linux.sh --release vX.Y.Z` (or `scripts/install-linux.sh` to build from source). On Windows, run the installer of that release again.

## Development

Everything goes through Compose, with the same build image.

```bash
docker compose up --exit-code-from test test    # type check, web build, front-end and Rust tests
docker compose up --exit-code-from build build  # debug binary
docker compose up --exit-code-from e2e e2e      # real keystrokes on a virtual X display
```

## Architecture

The Rust side owns the document: source text, block index and undo stack. The web view only draws the blocks on screen and sends edits back.

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#333333", "primaryTextColor": "#ffffff", "primaryBorderColor": "#F5A623", "lineColor": "#F5A623", "clusterBkg": "#FFF8EC", "clusterBorder": "#F5A623", "titleColor": "#333333", "textColor": "#333333", "fontFamily": "system-ui, sans-serif"}}}%%
flowchart TB
    subgraph WEB["Web view, TypeScript"]
        direction TB
        V["Virtual<br/>scroller"]:::box
        I["Input and<br/>caret"]:::box
        P["Panels, diagrams<br/>and math"]:::box
    end
    IPC["Tauri IPC"]:::bridge
    subgraph CORE["Rust"]
        direction TB
        M["Document model<br/>and rendering"]:::box
        S["Files, history,<br/>trash and notes"]:::box
        X["HTML export<br/>and S3 sync"]:::box
    end
    WEB <--> IPC
    IPC <--> CORE
    classDef box fill:#333333,stroke:#F5A623,color:#ffffff,stroke-width:2px;
    classDef bridge fill:#F5A623,stroke:#333333,color:#333333,stroke-width:2px;
```

## Status

The interface is available in English, French and Spanish. It follows the system language, and falls back to English for any other language; you can pick one in the settings, and the change applies the next time Typocraft starts. Linux is the only platform this fork is developed and tested on. The macOS and Windows code inherited from upstream is still there, but is untested here. Direct PDF export exists only in the Windows code and does not work on Linux.

## Credits and license

Typocraft is a fork of [MarkEditor](https://github.com/laoertongxue/MarkEditor). MIT license, see [LICENSE](LICENSE).
