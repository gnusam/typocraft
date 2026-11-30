pub mod app;
pub mod doc;

use std::collections::HashMap;
use std::sync::Mutex;

use tauri::{Emitter, Manager};

use app::files::{DocMeta, DocSession};
use app::media::SavedImage;
use app::outline::OutlineItem;
use app::search::SearchHit;
use app::settings::Settings;
use doc::edit::EditOut;

/// 应用状态：待打开的文件路径 + **所有打开着的文档**。
///
/// M6/FA.3 起支持多标签：`docs` 按**标签页 id**（前端生成的字符串）存，
/// 每个标签一份独立的文档（源码 + 块索引 + 撤销栈）。
/// 前端每次调用都带上 `tab`，所以 Rust 侧不需要"当前标签"这种隐藏状态。
pub struct AppState {
    pending: Mutex<Vec<String>>,
    docs: Mutex<HashMap<String, DocSession>>,
}

/// 取出某个标签页的文档并对它做点什么。
///
/// 没有这个标签 → 报错（前端标签被关掉了还发请求的情况）。
fn with_doc<R>(
    state: &AppState,
    tab: &str,
    f: impl FnOnce(&mut DocSession) -> R,
) -> Result<R, String> {
    let mut docs = state.docs.lock().unwrap();
    let session = docs
        .get_mut(tab)
        .ok_or_else(|| format!("没有这个标签页：{tab}"))?;
    Ok(f(session))
}

/// 取走待打开的文件路径（取走后清空）。
#[tauri::command]
fn take_pending_paths(state: tauri::State<AppState>) -> Vec<String> {
    std::mem::take(&mut *state.pending.lock().unwrap())
}

/// 打开一个 markdown 文件到**指定标签页**（新建或替换该标签的文档）。
#[tauri::command]
fn open_document(
    tab: String,
    path: String,
    state: tauri::State<AppState>,
) -> Result<DocMeta, String> {
    let session = DocSession::open(&path)?;
    let meta = session.meta();
    state.docs.lock().unwrap().insert(tab, session);
    Ok(meta)
}

/// 新建一个**空文档**到指定标签页（还没存过盘）。
#[tauri::command]
fn new_document(tab: String, state: tauri::State<AppState>) -> Result<DocMeta, String> {
    let session = DocSession::empty();
    let meta = session.meta();
    state.docs.lock().unwrap().insert(tab, session);
    Ok(meta)
}

/// 关掉一个标签页（把文档从内存里放掉）。返回是否真的关掉了。
#[tauri::command]
fn close_document(tab: String, state: tauri::State<AppState>) -> bool {
    state.docs.lock().unwrap().remove(&tab).is_some()
}

/// 取 `[from, from + count)` 区间的块 HTML（虚拟滚动器按视口范围来取）。
#[tauri::command]
fn get_blocks_html(
    tab: String,
    from: usize,
    count: usize,
    state: tauri::State<AppState>,
) -> Result<Vec<String>, String> {
    with_doc(&state, &tab, |s| s.blocks_html(from, count))
}

/// 编辑：把**全局 UTF-16** 区间 `[start, end)` 替换成 `text`。
///
/// 偏移是全局的而不是块内的，这样"删掉块间空白把两块合并"也能表达。
/// 撤销栈在 Rust 侧（字节偏移），见 `doc/edit.rs`。
#[tauri::command]
fn edit(
    tab: String,
    start: u32,
    end: u32,
    text: String,
    state: tauri::State<AppState>,
) -> Result<EditOut, String> {
    Ok(with_doc(&state, &tab, |s| s.editor.edit(start, end, &text))?)
}

/// 撤销一步。返回 None 表示没有可撤销的步骤。
#[tauri::command]
fn undo(tab: String, state: tauri::State<AppState>) -> Result<Option<EditOut>, String> {
    Ok(with_doc(&state, &tab, |s| s.editor.undo())?)
}

/// 重做一步。返回 None 表示没有可重做的步骤。
#[tauri::command]
fn redo(tab: String, state: tauri::State<AppState>) -> Result<Option<EditOut>, String> {
    Ok(with_doc(&state, &tab, |s| s.editor.redo())?)
}

/// 取某个块的源码（代理 textarea 要的就是它）。
#[tauri::command]
fn get_block_source(
    tab: String,
    index: usize,
    state: tauri::State<AppState>,
) -> Result<Option<String>, String> {
    Ok(with_doc(&state, &tab, |s| s.editor.block_source(index).map(|s| s.to_string()))?)
}

/// 当前文档的块表（**不重读文件**）。源码模式改完文档后用它刷新前端。
#[tauri::command]
fn doc_meta(tab: String, state: tauri::State<AppState>) -> Result<DocMeta, String> {
    Ok(with_doc(&state, &tab, |s| s.meta())?)
}

/// 当前文档的全部源码（源码编辑模式用）。
#[tauri::command]
fn get_document_text(tab: String, state: tauri::State<AppState>) -> Result<String, String> {
    Ok(with_doc(&state, &tab, |s| s.editor.doc.text().to_string())?)
}

/// 脚注定义所在的**块索引**（前端点脚注引用 `<sup>` 时要跳过去）。
///
/// 返回 None = 没有这个脚注定义（悬空的引用）。
#[tauri::command]
fn footnote_block(
    tab: String,
    label: String,
    state: tauri::State<AppState>,
) -> Result<Option<u32>, String> {
    Ok(with_doc(&state, &tab, |s| {
        s.editor.footnote_block(&label).map(|i| i as u32)
    })?)
}

/// **保存**：原样写回磁盘（Model B）。
///
/// 返回写到的路径（另存为后是新的路径）。
#[tauri::command]
fn save_document(tab: String, state: tauri::State<AppState>) -> Result<String, String> {
    with_doc(&state, &tab, |s| {
        s.save()?;
        Ok(s.path.clone())
    })?
}

/// **另存为**：写到新路径，并把当前文档的归属路径换过去。
#[tauri::command]
fn save_document_as(
    tab: String,
    path: String,
    state: tauri::State<AppState>,
) -> Result<String, String> {
    with_doc(&state, &tab, |s| {
        s.save_as(&path)?;
        Ok(s.path.clone())
    })?
}

/// 全文搜索（M6.1）：返回命中位置（块索引 + 全局 UTF-16 偏移）。
#[tauri::command]
fn search_document(
    tab: String,
    query: String,
    limit: Option<usize>,
    state: tauri::State<AppState>,
) -> Result<Vec<SearchHit>, String> {
    Ok(with_doc(&state, &tab, |s| {
        app::search::search_doc(&s.editor, &query, limit.unwrap_or(200))
    })?)
}

/// 大纲（M6.2）：标题列表（块索引 + 级别 + 纯文本）。
#[tauri::command]
fn outline_document(
    tab: String,
    state: tauri::State<AppState>,
) -> Result<Vec<OutlineItem>, String> {
    Ok(with_doc(&state, &tab, |s| app::outline::outline_doc(&s.editor))?)
}

/// 导出**自包含 HTML**（M6.3）：内联 CSS，不依赖外部资源。
#[tauri::command]
fn export_html(tab: String, state: tauri::State<AppState>) -> Result<String, String> {
    with_doc(&state, &tab, |s| app::export::export_html(&s.editor, &s.title()))
}

/// 存一张图片到文档旁边（M5.2）：粘贴/拖入图片时用。
///
/// 返回落盘的绝对路径 + 写进 markdown 的相对路径。
#[tauri::command]
fn save_image(
    tab: String,
    bytes: Vec<u8>,
    ext: String,
    folder: Option<String>,
    state: tauri::State<AppState>,
) -> Result<SavedImage, String> {
    with_doc(&state, &tab, |s| {
        app::media::save_image_near(&s.path, &bytes, &ext, folder.as_deref().unwrap_or(""))
    })?
}

/// 读应用级设置（M6.5）。
#[tauri::command]
fn load_settings() -> Settings {
    app::settings::load_settings()
}

/// 写应用级设置（M6.5）。
#[tauri::command]
fn save_settings(settings: Settings) -> Result<(), String> {
    app::settings::save_settings(&settings)
}

/// 把一段文本写到文件里（M6.3 导出 HTML 用）。
#[tauri::command]
fn write_text_file(path: String, content: String) -> Result<(), String> {
    std::fs::write(&path, content.as_bytes()).map_err(|e| format!("写入 {path} 失败：{e}"))
}

/// 把一段二进制写到文件里（M6.3 导出 PNG 用）。
#[tauri::command]
fn write_binary_file(path: String, bytes: Vec<u8>) -> Result<(), String> {
    std::fs::write(&path, &bytes).map_err(|e| format!("写入 {path} 失败：{e}"))
}

/// 当前平台（`windows` / `macos` / `linux`）。
///
/// "设为默认 Markdown 编辑器"要走各平台不同的入口（计划 17.3 节）。
#[tauri::command]
fn app_platform() -> String {
    std::env::consts::OS.to_string()
}

pub fn run() {
    let pending = app::files::paths_in_args(&std::env::args().collect::<Vec<_>>());

    tauri::Builder::default()
        // single-instance 必须第一个注册，否则热启动不生效
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            let files = app::files::paths_in_args(&argv);
            if files.is_empty() {
                return;
            }
            app.state::<AppState>()
                .pending
                .lock()
                .unwrap()
                .extend(files.clone());
            // 通知前端把文件打开：路径进队列还不够——前端只在启动时取一次，
            // 不发事件的话"应用已运行时再双击 .md"什么都不会发生。
            let _ = app.emit("open-request", files[0].clone());
            // 把已打开的窗口叫回来
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .manage(AppState {
            pending: Mutex::new(pending),
            docs: Mutex::new(HashMap::new()),
        })
        .invoke_handler(tauri::generate_handler![
            take_pending_paths,
            open_document,
            new_document,
            close_document,
            get_blocks_html,
            edit,
            undo,
            redo,
            get_block_source,
            doc_meta,
            get_document_text,
            footnote_block,
            save_document,
            save_document_as,
            search_document,
            outline_document,
            export_html,
            save_image,
            load_settings,
            save_settings,
            write_text_file,
            write_binary_file,
            app_platform
        ])
        .run(tauri::generate_context!())
        .expect("启动 Tauri 应用失败");
}
