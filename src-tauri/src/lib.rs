pub mod app;
pub mod doc;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::SystemTime;

use tauri::{Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

use app::files::{canonical_key, DiskState, DocMeta, DocSession};
use app::history;
use app::i18n::L;
use app::media::SavedImage;
use app::notes::RootOrigin;
use app::outline::OutlineItem;
use app::search::SearchHit;
use app::settings::{Settings, SyncConfig};
use doc::edit::EditOut;

/// 应用状态：待打开的文件路径 + **所有打开着的文档**。
///
/// M6/FA.3 起支持多标签：`docs` 按**标签页 id**（前端生成的字符串）存，
/// 每个标签一份独立的文档（源码 + 块索引 + 撤销栈）。
/// 前端每次调用都带上 `tab`，所以 Rust 侧不需要"当前标签"这种隐藏状态。
pub struct AppState {
    pending: Mutex<Vec<String>>,
    docs: Mutex<HashMap<String, DocSession>>,
    /// 本会话里用户真正选过的路径：对话框、命令行、拖入、最近打开。
    granted: Mutex<HashSet<String>>,
    /// 前端是否已经注册好"关闭前确认"监听。
    ///
    /// 关窗口要拦下来问"要不要保存"，但这件事只有前端能做。前端还没起来
    /// （白屏 / JS 报错 / 启动没完成）时如果照样拦，用户点 X 就**毫无反应**，
    /// 只能去任务管理器杀进程 —— 所以只在前端就绪后才拦。
    close_ready: AtomicBool,
    /// 只读模式：拦掉所有会改文档的调用。
    ///
    /// 拦在 Rust 侧而不是前端，是因为前端有十几处 `invoke('edit')` 调用点
    /// （打字、粘贴、段落命令、任务勾选、查找替换、源码模式…）——只读要真管用，
    /// 就得在**一处**拦住，而不是每处都记得判一下。
    read_only: AtomicBool,
    /// Dossier de bibliothèque choisi pour la session (ligne de commande ou dialogue).
    library_root: Mutex<Option<String>>,
    /// Décisions sur ce dossier : une ouverture de favori dépassée ne s'applique plus.
    library_generation: AtomicU64,
    /// Notes créées vides par « Nouveau » pendant la session : fermées sans contenu, elles disparaissent.
    created_notes: Mutex<HashSet<String>>,
    /// Document ouvert depuis la bibliothèque -> dossier de l'onglet qui l'a réclamé. Ajouté
    /// seulement par `claim_note`, retiré par `close_doc`, revérifié par `pinned_root`.
    library_pins: Mutex<HashMap<String, String>>,
    /// Dossier de la bibliothèque sans document (cwd ou home du premier processus), clé
    /// canonique ou vide. Écrit une seule fois dans `run()`.
    launch_dir: String,
}

/// 只读模式下拒绝改动（编辑 / 撤销 / 重做）。
fn ensure_writable(state: &AppState) -> Result<(), String> {
    if state.read_only.load(Ordering::Relaxed) {
        Err(tr!(
            fr: "Lecture seule : désactivez-la avant de modifier",
            en: "Read-only: turn it off before editing",
            es: "Solo lectura: desactivarla antes de editar",
        ))
    } else {
        Ok(())
    }
}

/// 只读模式开关（视图层的事，状态存在 Rust 侧）。
#[tauri::command]
fn set_read_only(on: bool, state: tauri::State<AppState>) {
    state.read_only.store(on, Ordering::Relaxed);
}

/// 整篇 HTML（"复制为 HTML"用）。跟导出走同一个 `export_html`。
#[tauri::command]
fn doc_html(tab: String, state: tauri::State<AppState>) -> Result<String, String> {
    with_doc(&state, &tab, |s| app::export::export_html(&s.editor, &s.title()))
}

/// 视图缩放：缩的是 WebView（`getBoundingClientRect` 仍是 CSS px，
/// 虚拟滚动的估算与锚点补偿不受影响），不动布局数学。
#[tauri::command]
fn set_view_zoom(window: tauri::WebviewWindow, factor: f64) -> Result<(), String> {
    window.set_zoom(factor.clamp(0.5, 3.0)).map_err(|e| e.to_string())
}

/// 全屏开关。
#[tauri::command]
fn set_fullscreen(window: tauri::WebviewWindow, on: bool) -> Result<(), String> {
    window.set_fullscreen(on).map_err(|e| e.to_string())
}

fn grant(state: &AppState, path: &str) -> Result<String, String> {
    let key = canonical_key(path)?;
    state.granted.lock().unwrap().insert(key.clone());
    Ok(key)
}

fn require_grant(state: &AppState, path: &str) -> Result<String, String> {
    let key = canonical_key(path)?;
    if state.granted.lock().unwrap().contains(&key) {
        Ok(key)
    } else {
        Err(tr!(
            fr: "Ce chemin ne vient ni d’un dialogue, ni d’une ouverture par le système, ni d’un glisser-déposer",
            en: "This path does not come from a dialog, a system open request or a drag and drop",
            es: "Esta ruta no procede de un cuadro de diálogo, de una apertura por el sistema ni de arrastrar y soltar",
        ))
    }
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
        .ok_or_else(|| tr!(fr: "Onglet introuvable : {tab}", en: "Tab not found: {tab}", es: "No se encuentra la pestaña: {tab}"))?;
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
    let path = require_grant(&state, &path)?;
    {
        let docs = state.docs.lock().unwrap();
        if let Some((id, _)) = docs.iter().find(|(id, s)| s.path == path && *id != &tab) {
            return Err(format!("already-open:{id}"));
        }
    }
    let session = DocSession::open(&path)?;
    let meta = session.meta();
    state.docs.lock().unwrap().insert(tab, session);
    Ok(meta)
}

/// 规范化路径。不授权，只给前端用来认出已经打开的同一份文件。
#[tauri::command]
fn canonical_path(path: String) -> Result<String, String> {
    canonical_key(&path)
}

/// 调试探针用来打开指定样本。发行构建里直接拒绝。
#[tauri::command]
fn debug_grant_path(path: String, state: tauri::State<AppState>) -> Result<(), String> {
    if !cfg!(debug_assertions) {
        return Err(tr!(
            fr: "L’autorisation par chemin n’existe que dans les builds de debug",
            en: "Authorization by path only exists in debug builds",
            es: "La autorización por ruta solo existe en las builds de debug",
        ));
    }
    grant(&state, &path)?;
    Ok(())
}

/// 弹出打开对话框，只把用户选中的路径记进本会话。
#[tauri::command]
async fn pick_open_path(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<Option<String>, String> {
    let picked = app
        .dialog()
        .file()
        .add_filter("Markdown", &["md", "markdown", "mdown", "mkd"])
        .blocking_pick_file();
    let Some(file) = picked else {
        return Ok(None);
    };
    let path = file.into_path().map_err(|e| e.to_string())?;
    Ok(Some(grant(&state, &path.to_string_lossy())?))
}

/// 最近打开列表里的第 `index` 条。路径从磁盘上的设置读，不信前端传来的字符串。
#[tauri::command]
fn claim_recent(index: usize, state: tauri::State<AppState>) -> Result<Option<String>, String> {
    let settings = app::settings::load_settings();
    let Some(path) = settings.recent.get(index) else {
        return Ok(None);
    };
    Ok(Some(grant(&state, path)?))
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
    close_doc(&state, &tab)
}

/// Le dossier conservé d'un document (`library_pins`) part avec son dernier onglet.
fn close_doc(state: &AppState, tab: &str) -> bool {
    let (closed, last) = {
        let mut docs = state.docs.lock().unwrap();
        match docs.remove(tab) {
            Some(s) => {
                let shared = docs.values().any(|d| d.path == s.path);
                (true, (!shared && !s.path.is_empty()).then_some(s.path))
            }
            None => (false, None),
        }
    };
    if let Some(path) = last {
        state.library_pins.lock().unwrap().remove(&path);
    }
    closed
}

/// 列出某个文件的本地历史版本（磁盘上的快照）。
#[tauri::command]
fn history_list(
    path: String,
    state: tauri::State<AppState>,
) -> Result<Vec<app::history::HistoryVersion>, String> {
    let key = require_grant(&state, &path)?;
    history::list(&key)
}

/// 读取一个历史版本的全文（只读预览）。
#[tauri::command]
fn history_read(path: String, id: String, state: tauri::State<AppState>) -> Result<String, String> {
    let key = require_grant(&state, &path)?;
    history::read(&key, &id)
}

/// 删除一个历史版本。
#[tauri::command]
fn history_delete(path: String, id: String, state: tauri::State<AppState>) -> Result<(), String> {
    let key = require_grant(&state, &path)?;
    history::delete(&key, &id)
}

/// 立即给当前文件留一版（手动“保存版本”）。
#[tauri::command]
fn history_capture(
    path: String,
    state: tauri::State<AppState>,
) -> Result<app::history::HistoryVersion, String> {
    let key = require_grant(&state, &path)?;
    history::capture_manual(&key)
}

/// 测试 S3 同步配置（HEAD bucket，不传文件）。
#[tauri::command]
async fn s3_sync_test(config: SyncConfig) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || app::s3_sync::test_connection(&config))
        .await
        .map_err(|e| tr!(fr: "Échec de la tâche de test : {e}", en: "Test task failed: {e}", es: "Error en la tarea de prueba: {e}"))?
}

/// 手动同步当前文件；冲突只生成 conflict 副本，不覆盖本地。
#[tauri::command]
async fn sync_document(
    tab: String,
    state: tauri::State<'_, AppState>,
) -> Result<app::s3_sync::SyncResult, String> {
    let (path, text) = with_doc(&state, &tab, |s| {
        Ok::<(String, String), String>((s.path.clone(), s.editor.doc.text().to_string()))
    })??;
    if path.is_empty() {
        return Err(tr!(
            fr: "Enregistrez ce document avant de le synchroniser",
            en: "Save this document before syncing it",
            es: "Hay que guardar este documento antes de sincronizarlo",
        ));
    }
    let cfg = app::settings::load_settings().sync;
    tauri::async_runtime::spawn_blocking(move || {
        app::s3_sync::sync_file(&cfg, &path, text.as_bytes())
    })
    .await
    .map_err(|e| tr!(fr: "Échec de la synchronisation : {e}", en: "Sync failed: {e}", es: "Error en la sincronización: {e}"))?
}

/// Dossier de bibliothèque pour un onglet, et son origine. Il vient toujours de Rust,
/// jamais d'une chaîne du front, et le dossier du document n'est pas écrit dans les réglages.
/// Un document ouvert depuis la liste garde le dossier depuis lequel il a été réclamé.
fn library_root(state: &AppState, tab: &str) -> (String, RootOrigin) {
    let doc = with_doc(state, tab, |s| s.path.clone()).unwrap_or_default();
    let session = state.library_root.lock().unwrap().clone();
    if session.is_none() {
        if let Some(root) = pinned_root(state, &doc) {
            return (root, RootOrigin::Document);
        }
    }
    app::notes::effective_root(session.as_deref(), &doc, &state.launch_dir)
}

/// Dossier retenu par `claim_note` pour ce document, s'il en fait toujours une note.
fn pinned_root(state: &AppState, doc: &str) -> Option<String> {
    if doc.is_empty() {
        return None;
    }
    let key = canonical_key(doc).ok()?;
    // Verrou relâché avant la vérification, qui lit le disque.
    let root = state.library_pins.lock().unwrap().get(&key).cloned()?;
    app::notes::note_in_root(&root, &key).ok()?;
    Some(root)
}

/// Seul un dossier choisi pour la session vaut autorisation de toute sa liste. Celui du
/// document ou du lancement n'autorise rien : chaque note passe par `claim_note`.
fn grant_listing(state: &AppState, origin: RootOrigin, notes: &[app::notes::NoteCard]) {
    if origin != RootOrigin::Session {
        return;
    }
    for card in notes {
        let _ = grant(state, &card.path);
    }
}

fn no_notes_root() -> String {
    tr!(fr: "Choisissez d’abord un dossier de notes", en: "Choose a notes folder first", es: "Elegir primero una carpeta de notas")
}

/// Note ouverte depuis la bibliothèque : revérifiée contre le dossier de l'onglet, puis autorisée.
/// Un dossier déduit d'un document ou du lancement reste celui de la note (`library_pins`) :
/// l'arbre affiché ne se ré-enracine pas sur son sous-dossier. Celui de la session prime de
/// toute façon et ne s'épingle pas.
fn claim_note(state: &AppState, tab: &str, path: &str) -> Result<String, String> {
    let (root, origin) = library_root(state, tab);
    if root.is_empty() {
        return Err(no_notes_root());
    }
    let key = app::notes::note_in_root(&root, path)?;
    let key = grant(state, &key)?;
    if origin != RootOrigin::Session {
        let mut pins = state.library_pins.lock().unwrap();
        if pins.len() >= 512 {
            pins.clear();
        }
        pins.insert(key.clone(), root);
    }
    Ok(key)
}

/// 笔记库：列出选中目录里的 Markdown。
#[tauri::command]
async fn list_notes(
    tab: String,
    state: tauri::State<'_, AppState>,
) -> Result<app::notes::Library, String> {
    // Origine lue avant le parcours : un dossier passé entre-temps par la ligne de
    // commande ne doit pas faire autoriser la liste du dossier du document.
    let (root, origin) = library_root(&state, &tab);
    if root.is_empty() {
        return Ok(Default::default());
    }
    // Hors du thread principal : un gros dossier ne doit pas figer la fenêtre.
    let scan = root.clone();
    let (notes, truncated) = tauri::async_runtime::spawn_blocking(move || app::notes::list_index(&scan))
        .await
        .map_err(|e| tr!(fr: "Échec de la lecture du dossier : {e}", en: "Failed to read the folder: {e}", es: "Error al leer la carpeta: {e}"))??;
    grant_listing(&state, origin, &notes);
    Ok(app::notes::Library { root, origin, notes, truncated })
}

/// Un dossier de la bibliothèque, lu au dépliage (`rel` relatif à la racine, `''` pour elle).
/// N'autorise rien, quelle que soit l'origine : chaque note passe par `claim_note`.
#[tauri::command]
async fn list_dir(
    tab: String,
    rel: String,
    state: tauri::State<'_, AppState>,
) -> Result<app::notes::DirListing, String> {
    let (root, origin) = library_root(&state, &tab);
    if root.is_empty() {
        return Ok(Default::default());
    }
    let doc = with_doc(&state, &tab, |s| s.path.clone()).unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        let mut listing = app::notes::list_dir(&root, &rel)?;
        listing.doc_rel = app::notes::rel_under(&root, &doc);
        listing.root = root;
        listing.origin = origin;
        Ok::<_, String>(listing)
    })
    .await
    .map_err(|e| tr!(fr: "Échec de la lecture du dossier : {e}", en: "Failed to read the folder: {e}", es: "Error al leer la carpeta: {e}"))?
}

/// Ouvrir une note de la bibliothèque : renvoie le chemin autorisé à passer à `open_document`.
#[tauri::command]
fn claim_library_note(
    tab: String,
    path: String,
    state: tauri::State<AppState>,
) -> Result<String, String> {
    claim_note(&state, &tab, &path)
}

/// Toute autre décision sur le dossier de la session périme une ouverture de favori en cours.
fn next_generation(state: &AppState) -> u64 {
    state.library_generation.fetch_add(1, Ordering::SeqCst) + 1
}

/// Pose le dossier de la session, sauf si une autre décision a été prise depuis `generation`.
fn set_root_if_current(state: &AppState, generation: u64, dir: String) {
    let mut root = state.library_root.lock().unwrap();
    if state.library_generation.load(Ordering::SeqCst) == generation {
        *root = Some(dir);
    }
}

/// Dossiers favoris, le courant et celui affiché (`root`) marqués. Ne touche pas à leurs disques.
#[tauri::command]
fn list_favorites(root: String, state: tauri::State<AppState>) -> Vec<app::favorites::Favorite> {
    let session = state.library_root.lock().unwrap().clone();
    app::favorites::list(&app::favorites::favorites_path(), session.as_deref(), &root)
}

/// Épingle le dossier `rel` de l'arbre de l'onglet, `''` pour la racine affichée. `shown`, la
/// racine que montre le front, ne sert qu'à refuser un arbre qui n'est plus celui de l'onglet.
#[tauri::command]
async fn add_favorite(
    tab: String,
    rel: String,
    shown: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    let (root, _) = library_root(&state, &tab);
    if root.is_empty() {
        return Err(no_notes_root());
    }
    if !app::favorites::same_dir(&root, &shown) {
        return Err(tr!(fr: "Le dossier affiché a changé, épinglez de nouveau", en: "The displayed folder has changed, pin it again", es: "La carpeta mostrada ha cambiado, fíjela de nuevo"));
    }
    tauri::async_runtime::spawn_blocking(move || pin_folder(&app::favorites::favorites_path(), &root, &rel))
        .await
        .map_err(|e| tr!(fr: "Échec de la lecture du dossier : {e}", en: "Failed to read the folder: {e}", es: "Error al leer la carpeta: {e}"))?
}

fn pin_folder(file: &Path, root: &str, rel: &str) -> Result<(), String> {
    let (_, dir, _) = app::notes::dir_in_root(root, rel)?;
    app::favorites::add(file, &dir)
}

/// Épingle un dossier choisi par le dialogue natif.
#[tauri::command]
async fn pick_favorite(app: tauri::AppHandle) -> Result<(), String> {
    let Some(folder) = app.dialog().file().blocking_pick_folder() else {
        return Ok(());
    };
    let path = folder.into_path().map_err(|e| e.to_string())?;
    app::favorites::add(&app::favorites::favorites_path(), &path.to_string_lossy())
}

/// `path`, le chemin affiché à ce rang, ne sert qu'à vérifier que la liste n'a pas changé.
#[tauri::command]
fn remove_favorite(index: usize, path: String, state: tauri::State<AppState>) -> Result<(), String> {
    next_generation(&state);
    app::favorites::remove(&app::favorites::favorites_path(), index, &path)
}

/// Le favori de rang `index` devient le dossier de la session, s'il se lit.
#[tauri::command]
async fn open_favorite(index: usize, state: tauri::State<'_, AppState>) -> Result<(), String> {
    let generation = next_generation(&state);
    // Hors du thread principal : un lecteur réseau absent répond lentement.
    let dir = tauri::async_runtime::spawn_blocking(move || {
        readable_favorite(&app::favorites::favorites_path(), index)
    })
    .await
    .map_err(|e| tr!(fr: "Échec de la lecture du dossier : {e}", en: "Failed to read the folder: {e}", es: "Error al leer la carpeta: {e}"))??;
    if let Some(dir) = dir {
        set_root_if_current(&state, generation, dir);
    }
    Ok(())
}

fn readable_favorite(file: &Path, index: usize) -> Result<Option<String>, String> {
    let Some(dir) = app::favorites::load(file).into_iter().nth(index) else {
        return Ok(None);
    };
    if std::fs::read_dir(&dir).is_err() {
        return Err(app::favorites::unreachable_error(&dir));
    }
    Ok(Some(dir))
}

/// Retour au dossier du document (ou du lancement).
#[tauri::command]
fn leave_favorite(state: tauri::State<AppState>) {
    next_generation(&state);
    *state.library_root.lock().unwrap() = None;
}

/// 给笔记库里的一篇记标签和星标。不改 Markdown 正文。
#[tauri::command]
fn set_note_meta(
    tab: String,
    path: String,
    tags: Vec<String>,
    starred: bool,
    state: tauri::State<AppState>,
) -> Result<app::notes::NoteCard, String> {
    let (root, _) = library_root(&state, &tab);
    if root.is_empty() {
        return Err(no_notes_root());
    }
    app::notes::set_meta(&root, &path, tags, starred)
}

/// 在笔记目录里新建一篇空文档，并授权打开。
///
/// Hors d'un dossier choisi pour la session, rien ne s'écrit sans confirmation : sans `confirmed`
/// égal à ce dossier, l'erreur `confirm-create:<dossier>` le fait demander au front.
#[tauri::command]
fn create_note(
    tab: String,
    confirmed: Option<String>,
    state: tauri::State<AppState>,
) -> Result<String, String> {
    create_library_note(&state, &tab, confirmed.as_deref())
}

fn create_library_note(state: &AppState, tab: &str, confirmed: Option<&str>) -> Result<String, String> {
    let (root, origin) = library_root(state, tab);
    if root.is_empty() {
        return Err(no_notes_root());
    }
    if origin != RootOrigin::Session && confirmed != Some(root.as_str()) {
        return Err(format!("confirm-create:{root}"));
    }
    let path = app::notes::create(&root)?;
    grant(state, &path)?;
    state.created_notes.lock().unwrap().insert(path.clone());
    Ok(path)
}

/// Supprime une note créée par « Nouveau » pendant cette session si elle est toujours vide sur
/// le disque (ni éditée ni enregistrée). Tout autre fichier est laissé tel quel. Rend `true` si
/// la note a été supprimée.
#[tauri::command]
fn discard_new_note(path: String, state: tauri::State<AppState>) -> Result<bool, String> {
    discard_empty_note(&state, &path)
}

fn discard_empty_note(state: &AppState, path: &str) -> Result<bool, String> {
    let Ok(key) = canonical_key(path) else {
        return Ok(false);
    };
    if !state.created_notes.lock().unwrap().remove(&key) {
        return Ok(false);
    }
    // Encore ouverte dans un autre onglet : on la garde, et elle reste candidate.
    if state.docs.lock().unwrap().values().any(|d| d.path == key) {
        state.created_notes.lock().unwrap().insert(key);
        return Ok(false);
    }
    remove_if_empty(&key)
}

/// Supprime le fichier s'il existe et ne contient rien.
fn remove_if_empty(key: &str) -> Result<bool, String> {
    match std::fs::metadata(key) {
        Ok(m) if m.is_file() && m.len() == 0 => {
            std::fs::remove_file(key).map_err(|e| e.to_string())?;
            Ok(true)
        }
        _ => Ok(false),
    }
}

/// 选择 S3 同步的本地根目录。
#[tauri::command]
async fn pick_sync_root(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let Some(folder) = app.dialog().file().blocking_pick_folder() else {
        return Ok(None);
    };
    let path = folder.into_path().map_err(|e| e.to_string())?;
    Ok(Some(path.to_string_lossy().to_string()))
}

/// 手动同步配置的整个笔记根目录（不删除文件）。
#[tauri::command]
async fn sync_root(open_paths: Vec<String>) -> Result<app::s3_sync::SyncRootResult, String> {
    let cfg = app::settings::load_settings().sync;
    tauri::async_runtime::spawn_blocking(move || app::s3_sync::sync_root(&cfg, &open_paths))
        .await
        .map_err(|e| tr!(fr: "Échec de la synchronisation : {e}", en: "Sync failed: {e}", es: "Error en la sincronización: {e}"))?
}

/// 把文件移入应用回收站（软删除）。
#[tauri::command]
fn trash_file(
    path: String,
    state: tauri::State<AppState>,
) -> Result<app::trash::TrashEntry, String> {
    let key = require_grant(&state, &path)?;
    app::trash::trash_path(&key)
}

#[tauri::command]
fn trash_list() -> Vec<app::trash::TrashEntry> {
    app::trash::list()
}

/// 从回收站恢复，并授权恢复后的路径以便前端直接打开。
#[tauri::command]
fn trash_restore(id: String, state: tauri::State<AppState>) -> Result<String, String> {
    let path = app::trash::restore(&id)?;
    grant(&state, &path)?;
    Ok(path)
}

#[tauri::command]
fn trash_purge(id: String) -> Result<(), String> {
    app::trash::purge(&id)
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
    ensure_writable(&state)?;
    Ok(with_doc(&state, &tab, |s| s.editor.edit(start, end, &text))?)
}

/// Retour arrière (`backward`) ou Suppr en bord de row : retire le saut de ligne voisin de la
/// row `block`. `None` au début ou à la fin du document.
#[tauri::command]
fn delete_break(
    tab: String,
    block: usize,
    backward: bool,
    state: tauri::State<AppState>,
) -> Result<Option<EditOut>, String> {
    ensure_writable(&state)?;
    Ok(with_doc(&state, &tab, |s| s.editor.delete_break(block, backward))?)
}

/// 撤销一步。返回 None 表示没有可撤销的步骤。
#[tauri::command]
fn undo(tab: String, state: tauri::State<AppState>) -> Result<Option<EditOut>, String> {
    ensure_writable(&state)?;
    Ok(with_doc(&state, &tab, |s| s.editor.undo())?)
}

/// 重做一步。返回 None 表示没有可重做的步骤。
#[tauri::command]
fn redo(tab: String, state: tauri::State<AppState>) -> Result<Option<EditOut>, String> {
    ensure_writable(&state)?;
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
    let path = with_doc(&state, &tab, |s| Ok::<String, String>(s.path.clone()))??;
    if !path.is_empty() {
        let _ = history::snapshot_before_save(&path, "save");
    }
    with_doc(&state, &tab, |s| {
        s.save()?;
        Ok(s.path.clone())
    })?
}

/// Un document ouvert dont le fichier a changé ou disparu.
#[derive(serde::Serialize)]
struct DiskChange {
    tab: String,
    path: String,
    state: DiskState,
    clean: bool,
}

/// Tous les onglets en un seul passage sous le verrou `docs`.
fn list_disk_changes(state: &AppState, now: SystemTime) -> Vec<DiskChange> {
    let mut docs = state.docs.lock().unwrap();
    docs.iter_mut()
        .filter(|(_, s)| !s.path.is_empty())
        .filter_map(|(tab, s)| {
            let disk = s.check_disk(now);
            (disk != DiskState::Same).then(|| DiskChange {
                tab: tab.clone(),
                path: s.path.clone(),
                state: disk,
                clean: s.is_clean(),
            })
        })
        .collect()
}

/// Sondé par le front : les fichiers modifiés ou supprimés par un autre programme.
#[tauri::command]
fn disk_changes(state: tauri::State<AppState>) -> Vec<DiskChange> {
    list_disk_changes(&state, SystemTime::now())
}

/// Recharge depuis le disque. Pas de `ensure_writable` : ce n'est pas une édition de
/// l'utilisateur. En forçant, la version locale part d'abord dans l'historique.
#[tauri::command]
fn reload_document(
    tab: String,
    force: bool,
    state: tauri::State<AppState>,
) -> Result<Option<EditOut>, String> {
    with_doc(&state, &tab, |s| {
        if force && !s.is_clean() {
            history::snapshot(&s.path, s.editor.doc.text().as_bytes(), "avant-rechargement")?;
        }
        s.reload(force)
    })?
}

/// Garde le texte local : la version du disque part dans l'historique avant que
/// l'enregistrement suivant ne l'écrase.
#[tauri::command]
fn keep_local_version(tab: String, state: tauri::State<AppState>) -> Result<(), String> {
    with_doc(&state, &tab, |s| {
        let disk = std::fs::read(&s.path).map_err(|e| {
            tr!(fr: "Échec de la lecture de {} : {e}", en: "Failed to read {}: {e}", es: "Error al leer {}: {e}"; s.path)
        })?;
        history::snapshot(&s.path, &disk, "externe-ecartee")?;
        s.keep_local()
    })?
}

/// **另存为**：写到新路径，并把当前文档的归属路径换过去。
#[tauri::command]
async fn save_document_as(
    app: tauri::AppHandle,
    tab: String,
    state: tauri::State<'_, AppState>,
) -> Result<Option<String>, String> {
    let (default_name, current) = with_doc(&state, &tab, |s| {
        let untitled = || tr!(fr: "Sans titre.md", en: "Untitled.md", es: "Sin título.md");
        let name = if s.path.is_empty() {
            untitled()
        } else {
            Path::new(&s.path)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(untitled)
        };
        (name, s.path.clone())
    })?;
    let mut dialog = app
        .dialog()
        .file()
        .add_filter("Markdown", &["md", "markdown"])
        .set_file_name(default_name);
    if !current.is_empty() {
        if let Some(dir) = Path::new(&current).parent() {
            dialog = dialog.set_directory(dir);
        }
    }
    let Some(file) = dialog.blocking_save_file() else {
        return Ok(None);
    };
    let path = file.into_path().map_err(|e| e.to_string())?;
    let key = grant(&state, &path.to_string_lossy())?;
    {
        let docs = state.docs.lock().unwrap();
        if let Some((id, _)) = docs.iter().find(|(id, s)| s.path == key && *id != &tab) {
            return Err(tr!(
                fr: "Ce fichier est déjà ouvert dans l’onglet {id}",
                en: "This file is already open in tab {id}",
                es: "Este archivo ya está abierto en la pestaña {id}",
            ));
        }
    }
    if Path::new(&key).exists() {
        let _ = history::snapshot_before_save(&key, "save-as");
    }
    let saved = with_doc(&state, &tab, |s| {
        s.save_as(&key)?;
        Ok::<String, String>(s.path.clone())
    })??;
    Ok(Some(saved))
}

/// 读当前文档目录里的一张图。路径出了这个目录就拒绝，不经过 asset 协议。
///
/// 回**原始字节**（`tauri::ipc::Response`）：`Vec<u8>` 默认会被序列化成 JSON 数字数组，
/// 一张 2 MB 的图 = 7 MB JSON 文本 + 200 万元素的 JS 数组（内存和 CPU 都差一个量级）；
/// 原始字节在 JS 那边就是一个 ArrayBuffer。
#[tauri::command]
fn read_doc_image(
    tab: String,
    src: String,
    state: tauri::State<AppState>,
) -> Result<tauri::ipc::Response, String> {
    let bytes = with_doc(&state, &tab, |s| app::media::read_image_in_doc(&s.path, &src))??;
    Ok(tauri::ipc::Response::new(bytes))
}

/// 导出 HTML：对话框由这里弹出，写到用户选中的路径。
#[tauri::command]
async fn export_html_file(
    app: tauri::AppHandle,
    tab: String,
    default_name: String,
    state: tauri::State<'_, AppState>,
) -> Result<Option<String>, String> {
    let html = with_doc(&state, &tab, |s| app::export::export_html(&s.editor, &s.title()))?;
    let Some(file) = app
        .dialog()
        .file()
        .add_filter("HTML", &["html"])
        .set_file_name(default_name)
        .blocking_save_file()
    else {
        return Ok(None);
    };
    let path = file.into_path().map_err(|e| e.to_string())?;
    app::atomic::atomic_write(&path, html.as_bytes())?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

/// 导出 PNG：字节由前端画好，路径只来自这里的保存对话框。
#[tauri::command]
async fn export_png_file(
    app: tauri::AppHandle,
    default_name: String,
    bytes: Vec<u8>,
) -> Result<Option<String>, String> {
    let Some(file) = app
        .dialog()
        .file()
        .add_filter("PNG", &["png"])
        .set_file_name(default_name)
        .blocking_save_file()
    else {
        return Ok(None);
    };
    let path = file.into_path().map_err(|e| e.to_string())?;
    app::atomic::atomic_write(&path, &bytes)?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

/// 把 `foo (1).pdf`、`foo (2).pdf` 这类候选找一个不存在的。
#[cfg(target_os = "windows")]
fn unique_pdf_path(base: PathBuf) -> PathBuf {
    if !base.exists() {
        return base;
    }
    let parent = base.parent().map(Path::to_path_buf).unwrap_or_default();
    let stem = base
        .file_stem()
        .and_then(|s| s.to_str())
        .map(str::to_string)
        .unwrap_or_else(|| tr!(fr: "Sans titre", en: "Untitled", es: "Sin título"));
    let ext = base
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("pdf")
        .to_string();
    for n in 1..1000 {
        let candidate = parent.join(format!("{stem} ({n}).{ext}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    base
}

/// PDF 直接落盘的位置：优先文档同目录同名 `.pdf`；未保存文档放「文档/Typocraft」。
#[cfg(target_os = "windows")]
fn pdf_output_path(app: &tauri::AppHandle, doc_path: &str) -> Result<PathBuf, String> {
    if doc_path.is_empty() {
        let dir = app
            .path()
            .document_dir()
            .map_err(|e| tr!(fr: "Dossier Documents introuvable : {e}", en: "Documents folder not found: {e}", es: "No se encuentra la carpeta Documentos: {e}"))?
            .join("Typocraft");
        std::fs::create_dir_all(&dir).map_err(|e| tr!(fr: "Impossible de créer le dossier : {e}", en: "Cannot create the folder: {e}", es: "No se puede crear la carpeta: {e}"))?;
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let name = tr!(fr: "Sans titre-{stamp}.pdf", en: "Untitled-{stamp}.pdf", es: "Sin título-{stamp}.pdf");
        return Ok(unique_pdf_path(dir.join(name)));
    }
    let p = Path::new(doc_path);
    let parent = p.parent().ok_or_else(|| {
        tr!(fr: "Le document n’a pas de dossier parent", en: "The document has no parent folder", es: "El documento no tiene carpeta superior")
    })?;
    let stem = p
        .file_stem()
        .and_then(|s| s.to_str())
        .map(str::to_string)
        .unwrap_or_else(|| tr!(fr: "Sans titre", en: "Untitled", es: "Sin título"));
    Ok(unique_pdf_path(parent.join(format!("{stem}.pdf"))))
}

/// 直接导出 PDF：用 WebView2 的 `PrintToPdf` 写文件，**不弹系统打印框**。
///
/// 前端会先把整篇文档摆到一个 `#print-root` 里、切到打印布局，再调这个命令。
/// `PrintToPdf` 是异步的，完成回调可能回到 UI 线程，所以命令通过 channel 等结果，
/// 不能在 `with_webview` 的闭包里同步阻塞。
#[cfg(target_os = "windows")]
#[tauri::command]
async fn export_pdf_file(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    tab: String,
) -> Result<String, String> {
    let doc_path = with_doc(&state, &tab, |s| s.path.clone())?;
    let out = pdf_output_path(&app, &doc_path)?;
    let out_str = out.to_string_lossy().into_owned();
    let print_path = out_str.clone();
    let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
    let tx_setup = tx.clone();
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| tr!(fr: "Fenêtre principale introuvable", en: "Main window not found", es: "No se encuentra la ventana principal"))?;
    window
        .with_webview(move |webview| {
            use webview2_com::Microsoft::Web::WebView2::Win32::{
                ICoreWebView2Environment6, ICoreWebView2_7,
            };
            use webview2_com::PrintToPdfCompletedHandler;
            use windows::core::{Interface, PCWSTR};

            let result = (|| -> Result<(), String> {
                unsafe {
                    let core = webview
                        .controller()
                        .CoreWebView2()
                        .map_err(|e| e.to_string())?;
                    let core: ICoreWebView2_7 = core.cast().map_err(|e| e.to_string())?;
                    let env: ICoreWebView2Environment6 =
                        webview.environment().cast().map_err(|e| e.to_string())?;
                    let settings = env.CreatePrintSettings().map_err(|e| e.to_string())?;
                    // A4（英寸），四周 0.55in ≈ 14mm；打印底色，不要页眉页脚。
                    settings.SetPageWidth(8.27).map_err(|e| e.to_string())?;
                    settings.SetPageHeight(11.69).map_err(|e| e.to_string())?;
                    settings.SetMarginTop(0.55).map_err(|e| e.to_string())?;
                    settings.SetMarginBottom(0.55).map_err(|e| e.to_string())?;
                    settings.SetMarginLeft(0.55).map_err(|e| e.to_string())?;
                    settings.SetMarginRight(0.55).map_err(|e| e.to_string())?;
                    settings.SetScaleFactor(1.0).map_err(|e| e.to_string())?;
                    settings
                        .SetShouldPrintBackgrounds(true)
                        .map_err(|e| e.to_string())?;
                    settings
                        .SetShouldPrintHeaderAndFooter(false)
                        .map_err(|e| e.to_string())?;

                    let wide: Vec<u16> = print_path
                        .encode_utf16()
                        .chain(std::iter::once(0))
                        .collect();
                    let tx_pdf = tx.clone();
                    let handler = PrintToPdfCompletedHandler::create(Box::new(move |hr, ok| {
                        let res = if hr.is_ok() && ok {
                            Ok(())
                        } else {
                            Err(tr!(
                                fr: "Échec de l’impression WebView2 : {hr:?}",
                                en: "WebView2 printing failed: {hr:?}",
                                es: "Error en la impresión de WebView2: {hr:?}",
                            ))
                        };
                        let _ = tx_pdf.send(res);
                        Ok(())
                    }));
                    core.PrintToPdf(PCWSTR(wide.as_ptr()), &settings, &handler)
                        .map_err(|e| e.to_string())?;
                }
                Ok(())
            })();
            if let Err(e) = result {
                let _ = tx_setup.send(Err(e));
            }
        })
        .map_err(|e| e.to_string())?;

    let printed = tauri::async_runtime::spawn_blocking(move || {
        rx.recv_timeout(std::time::Duration::from_secs(120))
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|_| tr!(fr: "Délai dépassé pour l’export PDF", en: "PDF export timed out", es: "Tiempo de espera agotado al exportar a PDF"))?;
    printed?;
    Ok(out_str)
}

/// 非 Windows（项目主要目标是 Windows）没有 WebView2，保留明确报错。
#[cfg(not(target_os = "windows"))]
#[tauri::command]
async fn export_pdf_file(
    _app: tauri::AppHandle,
    _state: tauri::State<'_, AppState>,
    _tab: String,
) -> Result<String, String> {
    Err(tr!(
        fr: "L’export PDF direct n’est pris en charge que sous Windows (WebView2 PrintToPdf)",
        en: "Direct PDF export is only supported on Windows (WebView2 PrintToPdf)",
        es: "La exportación directa a PDF solo es compatible con Windows (WebView2 PrintToPdf)",
    ))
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
fn save_settings(app: tauri::AppHandle, settings: Settings) -> Result<(), String> {
    let changed = app::settings::load_settings().recent != settings.recent;
    app::settings::save_settings(&settings)?;
    // Les récents ont changé : le menu natif se reconstruit pour les montrer.
    if changed {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Ok(menu) = build_menu(&handle) {
                let _ = handle.set_menu(menu);
            }
        });
    }
    Ok(())
}

/// État de la mise à jour automatique : version courante, copie éligible ou non,
/// version déjà préparée pour le prochain démarrage.
#[tauri::command]
fn update_status(state: tauri::State<'_, app::update::UpdateState>) -> app::update::UpdateStatus {
    state.status()
}

/// 当前平台（`windows` / `macos` / `linux`）。
///
/// "设为默认 Markdown 编辑器"要走各平台不同的入口（计划 17.3 节）。
#[tauri::command]
fn app_platform() -> String {
    std::env::consts::OS.to_string()
}

/// 前端说"关闭前确认的监听已经挂上了"。
///
/// 从这一刻起，窗口的关闭请求才交给前端处理（问"要不要保存"）。
/// 之前一律放行 —— 否则前端没起来时用户点 X 会毫无反应，只能杀进程。
#[tauri::command]
fn set_close_ready(state: tauri::State<AppState>) {
    state.close_ready.store(true, Ordering::Relaxed);
}

/// 前端处理完未保存的标签后，让 Rust 真正销毁主窗口。
///
/// 不用前端 `getCurrentWindow().destroy()`：那需要 `core:window:allow-destroy`
/// 权限，默认 capability 没有，Tauri 会拒绝 → 用户点右上角 X 看起来毫无反应。
/// 走 Rust 命令不走前端权限表，三平台行为一致。
#[tauri::command]
fn close_main_window(app: tauri::AppHandle, state: tauri::State<AppState>) {
    // Les questions d'enregistrement sont déjà posées : une note neuve restée vide part avec la fenêtre.
    let created: Vec<String> = state.created_notes.lock().unwrap().drain().collect();
    for key in created {
        let _ = remove_if_empty(&key);
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.destroy();
    }
}

/// 原生菜单栏：`(分组名, [(id, 文案, 快捷键)])`。
///
/// id 必须能在前端找到对应的命令（`web/index.html` 的 `data-cmd` 或 `web/src/main.ts`
/// 里 `runCmd` 的 case）：点击后 Rust 只把 id 发给前端，由前端统一分发，所以这里不重复
/// 任何业务逻辑。空 id = 分隔线；`cut` / `paste` 走系统预置项（见 `build_menu`）。
/// 快捷键沿用前端已有的键位（见 index.html 的 `<kbd>`）。注册成原生加速键后，
/// Tauri 在 Windows 上会用 `TranslateAcceleratorW` 先吃掉按键（tauri/src/app.rs 的 msg_hook，
/// tao 命中就不再 DispatchMessage），webview 收不到 keydown —— 前端那套监听只是兜底。
type MenuGroup = (L, &'static [(&'static str, L, Option<&'static str>)]);
const MENU: &[MenuGroup] = &[
    (
        L { fr: "Fichier", en: "File", es: "Archivo" },
        &[
            ("new", L { fr: "Nouveau document", en: "New document", es: "Nuevo documento" }, Some("CmdOrCtrl+N")),
            ("open", L { fr: "Ouvrir…", en: "Open…", es: "Abrir…" }, Some("CmdOrCtrl+O")),
            ("", L::NONE, None),
            ("save", L { fr: "Enregistrer", en: "Save", es: "Guardar" }, Some("CmdOrCtrl+S")),
            ("save-as", L { fr: "Enregistrer sous…", en: "Save as…", es: "Guardar como…" }, Some("CmdOrCtrl+Shift+S")),
            ("save-all", L { fr: "Tout enregistrer", en: "Save all", es: "Guardar todo" }, Some("CmdOrCtrl+Alt+S")),
            ("close-tab", L { fr: "Fermer l’onglet", en: "Close tab", es: "Cerrar pestaña" }, None),
            // Sans accélérateur natif, comme `close-tab` : Ctrl+Shift+T n'est écouté que par le front (un seul déclenchement).
            ("reopen-tab", L { fr: "Rouvrir l’onglet fermé", en: "Reopen closed tab", es: "Reabrir la pestaña cerrada" }, None),
            ("", L::NONE, None),
            ("quick-export", L { fr: "Exporter au format par défaut", en: "Export in default format", es: "Exportar en el formato predeterminado" }, None),
            ("export", L { fr: "Exporter…", en: "Export…", es: "Exportar…" }, None),
        ],
    ),
    (
        L { fr: "Édition", en: "Edit", es: "Edición" },
        &[
            ("undo", L { fr: "Annuler", en: "Undo", es: "Deshacer" }, Some("CmdOrCtrl+Z")),
            ("redo", L { fr: "Rétablir", en: "Redo", es: "Rehacer" }, Some("CmdOrCtrl+Shift+Z")),
            ("", L::NONE, None),
            ("cut", L { fr: "Couper", en: "Cut", es: "Cortar" }, None),
            ("copy", L { fr: "Copier", en: "Copy", es: "Copiar" }, Some("CmdOrCtrl+C")),
            ("paste", L { fr: "Coller", en: "Paste", es: "Pegar" }, None),
            ("select-all", L { fr: "Tout sélectionner", en: "Select all", es: "Seleccionar todo" }, Some("CmdOrCtrl+A")),
            ("", L::NONE, None),
            ("copy-plain", L { fr: "Copier en texte brut", en: "Copy as plain text", es: "Copiar como texto sin formato" }, None),
            ("copy-html", L { fr: "Copier en HTML", en: "Copy as HTML", es: "Copiar como HTML" }, None),
            ("", L::NONE, None),
            ("find", L { fr: "Rechercher…", en: "Find…", es: "Buscar…" }, Some("CmdOrCtrl+F")),
        ],
    ),
    (
        L { fr: "Paragraphe", en: "Paragraph", es: "Párrafo" },
        &[
            ("p", L { fr: "Corps de texte", en: "Body text", es: "Texto normal" }, None),
            ("h1", L { fr: "Titre 1", en: "Heading 1", es: "Título 1" }, None),
            ("h2", L { fr: "Titre 2", en: "Heading 2", es: "Título 2" }, None),
            ("h3", L { fr: "Titre 3", en: "Heading 3", es: "Título 3" }, None),
            ("h4", L { fr: "Titre 4", en: "Heading 4", es: "Título 4" }, None),
            ("h5", L { fr: "Titre 5", en: "Heading 5", es: "Título 5" }, None),
            ("h6", L { fr: "Titre 6", en: "Heading 6", es: "Título 6" }, None),
        ],
    ),
    (
        L { fr: "Affichage", en: "View", es: "Ver" },
        &[
            ("source", L { fr: "Mode source", en: "Source mode", es: "Modo código fuente" }, Some("CmdOrCtrl+E")),
            ("outline", L { fr: "Plan", en: "Outline", es: "Esquema" }, Some("CmdOrCtrl+Shift+O")),
            ("library", L { fr: "Bibliothèque de notes", en: "Notes library", es: "Biblioteca de notas" }, None),
            ("reading-settings", L { fr: "Réglages de lecture…", en: "Reading settings…", es: "Ajustes de lectura…" }, None),
            ("focus", L { fr: "Mode concentration", en: "Focus mode", es: "Modo concentración" }, Some("F8")),
            ("read-only", L { fr: "Lecture seule", en: "Read-only", es: "Solo lectura" }, None),
            ("fullscreen", L { fr: "Plein écran", en: "Full screen", es: "Pantalla completa" }, Some("F11")),
            ("zoom-in", L { fr: "Zoom avant", en: "Zoom in", es: "Acercar" }, Some("CmdOrCtrl+=")),
            ("zoom-out", L { fr: "Zoom arrière", en: "Zoom out", es: "Alejar" }, Some("CmdOrCtrl+-")),
            ("zoom-reset", L { fr: "Taille réelle", en: "Actual size", es: "Tamaño real" }, Some("CmdOrCtrl+Alt+0")),
        ],
    ),
    (
        L { fr: "Synchro et historique", en: "Sync and history", es: "Sincronización e historial" },
        &[
            ("history", L { fr: "Historique des versions…", en: "Version history…", es: "Historial de versiones…" }, None),
            ("sync", L { fr: "Synchroniser ce document", en: "Sync this document", es: "Sincronizar este documento" }, None),
            ("sync-root", L { fr: "Synchroniser tout le dossier de notes", en: "Sync the whole notes folder", es: "Sincronizar toda la carpeta de notas" }, None),
            ("trash", L { fr: "Corbeille…", en: "Trash…", es: "Papelera…" }, None),
            ("trash-file", L { fr: "Mettre ce fichier à la corbeille", en: "Move this file to trash", es: "Mover este archivo a la papelera" }, None),
        ],
    ),
    (
        L { fr: "Système", en: "System", es: "Sistema" },
        &[
            ("command-palette", L { fr: "Palette de commandes…", en: "Command palette…", es: "Paleta de comandos…" }, Some("CmdOrCtrl+K")),
            ("app-settings", L { fr: "Réglages…", en: "Settings…", es: "Ajustes…" }, Some("CmdOrCtrl+,")),
            ("default", L { fr: "Définir comme éditeur Markdown par défaut", en: "Set as default Markdown editor", es: "Establecer como editor Markdown predeterminado" }, None),
        ],
    ),
];

/// Sous-menu Fichier > Ouverts récemment : une entrée `recent:N` par fichier de `settings.recent`
/// (le front rouvre le N-ième, `claim_recent` relit la liste sur le disque), puis « Vider la liste ».
fn recent_submenu<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<tauri::menu::Submenu<R>> {
    use tauri::menu::{MenuItemBuilder, SubmenuBuilder};
    let title = L { fr: "Ouverts récemment", en: "Open recent", es: "Abiertos recientemente" };
    let mut sub = SubmenuBuilder::new(app, title.get());
    let recent = app::settings::load_settings().recent;
    if recent.is_empty() {
        let none = L { fr: "Aucun fichier récent", en: "No recent files", es: "Ningún archivo reciente" };
        sub = sub.item(&MenuItemBuilder::with_id("recent-none", none.get()).enabled(false).build(app)?);
    } else {
        for (i, path) in recent.iter().take(12).enumerate() {
            let p = std::path::Path::new(path);
            let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| path.clone());
            let dir = p.parent().map(|d| d.to_string_lossy().into_owned()).unwrap_or_default();
            let label = format!("{name}    {dir}").replace('&', "&&");
            sub = sub.item(&MenuItemBuilder::with_id(format!("recent:{i}"), label).build(app)?);
        }
        let clear = L { fr: "Vider la liste", en: "Clear list", es: "Vaciar la lista" };
        sub = sub.separator().item(&MenuItemBuilder::with_id("recent-clear", clear.get()).build(app)?);
    }
    sub.build()
}

fn build_menu<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<tauri::menu::Menu<R>> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};

    let mut bar = MenuBuilder::new(app);

    // macOS 的系统应用菜单：About / Services / Hide / Quit。
    // 第一个 submenu 必须是应用菜单，否则会显示成普通的“文件”菜单。
    #[cfg(target_os = "macos")]
    {
        let app_menu = SubmenuBuilder::new(app, "Typocraft")
            .about(None)
            .separator()
            .services()
            .separator()
            .hide()
            .hide_others()
            .show_all()
            .separator()
            .quit()
            .build()?;
        bar = bar.item(&app_menu);
    }

    for (title, items) in MENU {
        let mut group = SubmenuBuilder::new(app, title.get());
        for (id, label, accel) in *items {
            let label = label.get();
            group = match *id {
                "" => group.separator(),
                // 剪切/粘贴前端没有实现，交给系统预置项：点它 = 给当前焦点发 Ctrl+X / Ctrl+V。
                // 预置项只把快捷键写进文字，不进加速键表（muda 只有 set_accelerator 才入表），
                // 所以 Ctrl+X / Ctrl+V 不会被菜单抢走，输入框里照常可用。
                "cut" => group.item(&PredefinedMenuItem::cut(app, Some(label))?),
                "copy" => group.item(&PredefinedMenuItem::copy(app, Some(label))?),
                "paste" => group.item(&PredefinedMenuItem::paste(app, Some(label))?),
                _ => {
                    let mut item = MenuItemBuilder::with_id(*id, label);
                    if let Some(accel) = accel {
                        item = item.accelerator(*accel);
                    }
                    let built = item.build(app)?;
                    let group = group.item(&built);
                    // Sous « Ouvrir… » : la liste des derniers fichiers ouverts.
                    if *id == "open" {
                        group.item(&recent_submenu(app)?)
                    } else {
                        group
                    }
                }
            };
        }
        bar = bar.item(&group.build()?);
    }

    #[cfg(target_os = "macos")]
    {
        let title = L { fr: "Fenêtre", en: "Window", es: "Ventana" };
        let window_menu = SubmenuBuilder::new(app, title.get())
            .minimize()
            .fullscreen()
            .separator()
            .close_window()
            .build()?;
        bar = bar.item(&window_menu);
    }

    bar.build()
}

pub fn run() {
    let cwd = std::env::current_dir().unwrap_or_default();
    let args = std::env::args().collect::<Vec<_>>();
    let pending = app::files::paths_in_args(&args, &cwd);
    let library_root = app::files::dir_in_args(&args, &cwd);
    let launch_dir = app::files::launch_dir(&cwd);
    let mut granted = HashSet::new();
    for path in &pending {
        if let Ok(key) = canonical_key(path) {
            granted.insert(key);
        }
    }

    // Identifiant suffixé par le profil : nom D-Bus de single-instance et données
    // de la webview en dérivent, une instance de test reste donc à part.
    let mut ctx = tauri::generate_context!();
    if let Some(profile) = app::settings::profile() {
        let identifier = &mut ctx.config_mut().identifier;
        identifier.push('.');
        identifier.push_str(profile);
    }

    // Copie éligible à la mise à jour automatique : décidée une fois, avant la
    // fenêtre, pour que `update_status` réponde dès le premier appel.
    let update_target = app::update::eligible_target();

    let builder = tauri::Builder::default()
        // single-instance 必须第一个注册，否则热启动不生效
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let cwd = std::path::Path::new(&cwd);
            let files = app::files::paths_in_args(&argv, cwd);
            let dir = app::files::dir_in_args(&argv, cwd);
            if files.is_empty() && dir.is_none() {
                return;
            }
            let st = app.state::<AppState>();
            if let Some(dir) = dir {
                next_generation(&st);
                *st.library_root.lock().unwrap() = Some(dir);
                // Événement à part : un dossier seul n'a rien à ouvrir.
                let _ = app.emit("library-root", ());
            }
            if let Some(first) = files.first() {
                for path in &files {
                    let _ = grant(&st, path);
                }
                st.pending.lock().unwrap().extend(files.clone());
                // 通知前端把文件打开：路径进队列还不够——前端只在启动时取一次，
                // 不发事件的话"应用已运行时再双击 .md"什么都不会发生。
                let _ = app.emit("open-request", first.clone());
            }
            // 把已打开的窗口叫回来
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(app::i18n::plugin());
    // Mise à jour Windows : le plugin officiel, piloté depuis `app::update` (aucune
    // API JS, aucune capability).
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    let app = builder
        .manage(AppState {
            pending: Mutex::new(pending),
            docs: Mutex::new(HashMap::new()),
            granted: Mutex::new(granted),
            close_ready: AtomicBool::new(false),
            read_only: AtomicBool::new(false),
            library_root: Mutex::new(library_root),
            library_generation: AtomicU64::new(0),
            created_notes: Mutex::new(HashSet::new()),
            library_pins: Mutex::new(HashMap::new()),
            launch_dir,
        })
        .manage(app::update::UpdateState::new(update_target.is_some()))
        .setup(move |app| {
            app::update::start(app.handle(), update_target);
            Ok(())
        })
        .menu(build_menu)
        // 菜单条目不做任何事：把 id 发给前端，由前端的命令分发统一处理。
        .on_menu_event(|app, event| {
            let _ = app.emit("menu-cmd", event.id().as_ref());
        })
        .invoke_handler(tauri::generate_handler![
            take_pending_paths,
            canonical_path,
            debug_grant_path,
            pick_open_path,
            claim_recent,
            open_document,
            new_document,
            close_document,
            get_blocks_html,
            edit,
            delete_break,
            undo,
            redo,
            get_block_source,
            doc_meta,
            get_document_text,
            footnote_block,
            save_document,
            save_document_as,
            disk_changes,
            reload_document,
            keep_local_version,
            history_list,
            history_read,
            history_delete,
            history_capture,
            s3_sync_test,
            sync_document,
            sync_root,
            pick_sync_root,
            list_notes,
            list_dir,
            claim_library_note,
            list_favorites,
            add_favorite,
            pick_favorite,
            remove_favorite,
            open_favorite,
            leave_favorite,
            set_note_meta,
            create_note,
            discard_new_note,
            trash_file,
            trash_list,
            trash_restore,
            trash_purge,
            search_document,
            outline_document,
            export_html,
            read_doc_image,
            export_html_file,
            export_png_file,
            export_pdf_file,
            save_image,
            load_settings,
            save_settings,
            update_status,
            app_platform,
            set_close_ready,
            close_main_window,
            set_read_only,
            doc_html,
            set_view_zoom,
            set_fullscreen
        ])
        .on_webview_event(|webview, event| {
            if let tauri::WebviewEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                let st = webview.state::<AppState>();
                for path in paths {
                    let _ = grant(&st, &path.to_string_lossy());
                }
            }
        })
        .on_page_load(|webview, payload| {
            // 页面重新加载（前端崩了、被刷新）→ 先当"没就绪"，
            // 否则前端没了、标志还在，窗口就再也关不掉。
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                webview.state::<AppState>().close_ready.store(false, Ordering::Relaxed);
            }
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                // 前端没就绪就别拦：拦了也没人处理，用户点 X 会毫无反应。
                if !window.state::<AppState>().close_ready.load(Ordering::Relaxed) {
                    return;
                }
                api.prevent_close();
                let _ = window.emit("close-requested", ());
            }
        })
        .build(ctx)
        .expect("échec du démarrage de l’application Tauri");

    app.run(|app_handle, event| {
        // macOS：Finder / 打开方式 / Dock 拖入传的是 Apple Event，不是命令行参数。
        // 不接 RunEvent::Opened，冷启动和已运行状态都会"看起来什么都没发生"。
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = event {
            let state = app_handle.state::<AppState>();
            let mut files = Vec::new();
            for url in urls {
                if let Ok(path) = url.to_file_path() {
                    let path = path.to_string_lossy().to_string();
                    if let Ok(key) = grant(&state, &path) {
                        files.push(key);
                    }
                }
            }
            if files.is_empty() {
                return;
            }
            state.pending.lock().unwrap().extend(files.clone());
            let _ = app_handle.emit("open-request", files[0].clone());
            if let Some(window) = app_handle.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }
        // Windows : installe la version préparée à la fermeture ; le plugin lance
        // l'installeur silencieux puis termine le processus.
        #[cfg(windows)]
        if matches!(event, tauri::RunEvent::Exit) {
            app_handle.state::<app::update::UpdateState>().install_staged();
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (app_handle, event);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state_vide() -> AppState {
        AppState {
            pending: Mutex::new(Vec::new()),
            docs: Mutex::new(HashMap::new()),
            granted: Mutex::new(HashSet::new()),
            close_ready: AtomicBool::new(false),
            read_only: AtomicBool::new(false),
            library_root: Mutex::new(None),
            library_generation: AtomicU64::new(0),
            created_notes: Mutex::new(HashSet::new()),
            library_pins: Mutex::new(HashMap::new()),
            launch_dir: String::new(),
        }
    }

    #[test]
    fn favori_lent_depasse_ne_revient_pas() {
        let st = state_vide();
        let lent = next_generation(&st);
        // Retour, retrait ou autre ouverture pendant la lecture du dossier.
        next_generation(&st);
        set_root_if_current(&st, lent, "lent".into());
        assert_eq!(*st.library_root.lock().unwrap(), None);
        let courant = next_generation(&st);
        set_root_if_current(&st, courant, "courant".into());
        assert_eq!(st.library_root.lock().unwrap().as_deref(), Some("courant"));
    }

    #[test]
    fn favori_epingle_sous_la_racine_et_injoignable_refuse() {
        let base = std::env::temp_dir().join(format!("typocraft-epingle-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("racine/sous")).unwrap();
        std::fs::create_dir_all(base.join("voisin")).unwrap();
        let k = |p: PathBuf| canonical_key(&p.to_string_lossy()).unwrap();
        let root = k(base.join("racine"));
        let file = base.join("favorites.json");

        assert!(pin_folder(&file, &root, "../voisin").is_err());
        assert!(pin_folder(&file, &root, &k(base.join("voisin"))).is_err());
        assert!(pin_folder(&file, &root, "absent").is_err());
        pin_folder(&file, &root, "sous").unwrap();
        pin_folder(&file, &root, "").unwrap();
        let sous = k(base.join("racine/sous"));
        assert_eq!(app::favorites::load(&file), vec![sous.clone(), root.clone()]);
        let listed = app::favorites::list(&file, Some(&root), &sous);
        assert_eq!(listed.iter().map(|f| f.active).collect::<Vec<_>>(), vec![false, true]);
        assert_eq!(listed.iter().map(|f| f.shown).collect::<Vec<_>>(), vec![true, false]);

        assert_eq!(readable_favorite(&file, 0), Ok(Some(sous.clone())));
        assert_eq!(readable_favorite(&file, 7), Ok(None));
        std::fs::remove_dir_all(&sous).unwrap();
        assert!(readable_favorite(&file, 0).is_err());
        assert_eq!(app::favorites::load(&file).len(), 2);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn note_neuve_vide_supprimee_a_la_fermeture() {
        let dir = std::env::temp_dir().join(format!("typocraft-discard-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let root = dir.to_string_lossy().to_string();
        let st = state_vide();

        // Créée puis fermée sans contenu : supprimée.
        let vide = app::notes::create(&root).unwrap();
        st.created_notes.lock().unwrap().insert(vide.clone());
        assert!(discard_empty_note(&st, &vide).unwrap());
        assert!(!std::path::Path::new(&vide).exists());

        // Créée puis enregistrée avec du texte : gardée.
        let remplie = app::notes::create(&root).unwrap();
        st.created_notes.lock().unwrap().insert(remplie.clone());
        std::fs::write(&remplie, "# Titre\n").unwrap();
        assert!(!discard_empty_note(&st, &remplie).unwrap());
        assert!(std::path::Path::new(&remplie).exists());

        // Fichier vide que l'application n'a pas créé : jamais touché.
        let autre = dir.join("autre.md");
        std::fs::write(&autre, "").unwrap();
        assert!(!discard_empty_note(&st, autre.to_str().unwrap()).unwrap());
        assert!(autre.exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 只读模式必须真的拦住改动。
    ///
    /// 这是信任边界：前端有十几处 `invoke('edit')` 调用点（打字、粘贴、段落命令、
    /// 任务勾选、查找替换、源码模式…），只读要管用就得在 Rust 侧这一处拦住。
    #[test]
    fn 只读时拒绝改动() {
        let st = AppState {
            pending: Mutex::new(Vec::new()),
            docs: Mutex::new(HashMap::new()),
            granted: Mutex::new(HashSet::new()),
            close_ready: AtomicBool::new(false),
            read_only: AtomicBool::new(false),
            library_root: Mutex::new(None),
            library_generation: AtomicU64::new(0),
            created_notes: Mutex::new(HashSet::new()),
            library_pins: Mutex::new(HashMap::new()),
            launch_dir: String::new(),
        };
        assert!(ensure_writable(&st).is_ok(), "默认不是只读");
        st.read_only.store(true, Ordering::Relaxed);
        assert!(ensure_writable(&st).is_err(), "只读时必须拒绝");
        st.read_only.store(false, Ordering::Relaxed);
        assert!(ensure_writable(&st).is_ok(), "关掉只读后恢复");
    }

    /// La liste ne porte que les fichiers modifiés ou supprimés, avec l'état du texte.
    #[test]
    fn liste_des_changements_sur_disque() {
        let chemin = |nom: &str| {
            std::env::temp_dir().join(format!("md_editor_changes_{}_{nom}.md", std::process::id()))
        };
        let mut docs = HashMap::new();
        for nom in ["propre", "modifie", "supprime", "intact"] {
            std::fs::write(chemin(nom), "avant\n").unwrap();
            let session = DocSession::open(&chemin(nom).to_string_lossy()).unwrap();
            docs.insert(nom.to_string(), session);
        }
        docs.insert("neuf".to_string(), DocSession::empty());
        docs.get_mut("modifie").unwrap().editor.edit(0, 0, "x");
        let st = AppState {
            pending: Mutex::new(Vec::new()),
            docs: Mutex::new(docs),
            granted: Mutex::new(HashSet::new()),
            close_ready: AtomicBool::new(false),
            read_only: AtomicBool::new(false),
            library_root: Mutex::new(None),
            library_generation: AtomicU64::new(0),
            created_notes: Mutex::new(HashSet::new()),
            library_pins: Mutex::new(HashMap::new()),
            launch_dir: String::new(),
        };
        std::fs::write(chemin("propre"), "avant\napres\n").unwrap();
        std::fs::write(chemin("modifie"), "avant\napres\n").unwrap();
        std::fs::remove_file(chemin("supprime")).unwrap();

        // Une seconde plus tard : les écritures ne sont plus "en cours".
        let now = SystemTime::now() + std::time::Duration::from_secs(1);
        let mut vus: Vec<_> = list_disk_changes(&st, now)
            .into_iter()
            .map(|c| (c.tab, c.state, c.clean))
            .collect();
        vus.sort_by(|a, b| a.0.cmp(&b.0));
        assert_eq!(
            vus,
            [
                ("modifie".to_string(), DiskState::Changed, false),
                ("propre".to_string(), DiskState::Changed, true),
                ("supprime".to_string(), DiskState::Missing, true),
            ]
        );

        for nom in ["propre", "modifie", "intact"] {
            let _ = std::fs::remove_file(chemin(nom));
        }
    }

    /// Bibliothèque déduite du document : la liste n'autorise rien, l'ouverture d'une note
    /// revérifie dossier, extension et fichier, et créer une note demande confirmation.
    #[test]
    fn bibliotheque_du_document_n_autorise_qu_a_l_ouverture() {
        let base = std::env::temp_dir().join(format!("md_editor_lib_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let dir = base.join("projet");
        std::fs::create_dir_all(dir.join("sous")).unwrap();
        std::fs::create_dir_all(dir.join("dossier.md")).unwrap();
        std::fs::create_dir_all(base.join("voisin")).unwrap();
        // Ce que le parcours ignore : cachés, node_modules, *.assets, plus de 8 niveaux.
        let limite = dir.join("a/b/c/d/e/f/g/h").join("limite.md");
        let ignores = [
            dir.join(".config").join("reglages.md"),
            dir.join(".brouillon.md"),
            dir.join("node_modules").join("paquet").join("lisez-moi.md"),
            dir.join("schema.assets").join("legende.md"),
            dir.join("a/b/c/d/e/f/g/h/i").join("profond.md"),
        ];
        for (path, text) in [
            (dir.join("lisez-moi.md"), "# Projet\n"),
            (dir.join("idees.md"), "# Idées\n"),
            (dir.join("sous").join("journal.md"), "# Journal\n"),
            (dir.join("budget.txt"), "pas une note\n"),
            (base.join("voisin").join("prive.md"), "# Privé\n"),
            (limite.clone(), "# Limite\n"),
        ]
        .into_iter()
        .chain(ignores.iter().map(|p| (p.clone(), "# Ignorée\n")))
        {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        let s = |p: &Path| p.to_string_lossy().into_owned();
        let mut docs = HashMap::new();
        docs.insert("t".to_string(), DocSession::open(&s(&dir.join("lisez-moi.md"))).unwrap());
        let st = AppState {
            pending: Mutex::new(Vec::new()),
            docs: Mutex::new(docs),
            granted: Mutex::new(HashSet::new()),
            close_ready: AtomicBool::new(false),
            read_only: AtomicBool::new(false),
            library_root: Mutex::new(None),
            library_generation: AtomicU64::new(0),
            created_notes: Mutex::new(HashSet::new()),
            library_pins: Mutex::new(HashMap::new()),
            launch_dir: String::new(),
        };

        let (root, origin) = library_root(&st, "t");
        assert_eq!(origin, RootOrigin::Document);
        let notes = app::notes::list(&root).unwrap();
        assert_eq!(notes.len(), 4);
        grant_listing(&st, origin, &notes);
        for card in &notes {
            assert!(require_grant(&st, &card.path).is_err(), "autorisé par la liste : {}", card.path);
        }
        // Ce qui s'ouvre est exactement ce que la liste montre.
        let listed: HashSet<_> = notes.iter().map(|c| c.path.clone()).collect();
        assert!(listed.contains(&canonical_key(&s(&limite)).unwrap()));
        assert!(claim_note(&st, "t", &s(&limite)).is_ok());
        for ignore in &ignores {
            assert!(!listed.contains(&canonical_key(&s(ignore)).unwrap()), "listé : {}", ignore.display());
            assert!(claim_note(&st, "t", &s(ignore)).is_err(), "accepté : {}", ignore.display());
        }

        let idees = s(&dir.join("idees.md"));
        assert_eq!(claim_note(&st, "t", &idees).unwrap(), canonical_key(&idees).unwrap());
        assert!(require_grant(&st, &idees).is_ok());
        assert!(claim_note(&st, "t", &s(&dir.join("sous").join("journal.md"))).is_ok());
        for refuse in [
            dir.join("budget.txt"),
            dir.join("dossier.md"),
            dir.join("absent.md"),
            base.join("voisin").join("prive.md"),
            dir.join("..").join("voisin").join("prive.md"),
        ] {
            assert!(claim_note(&st, "t", &s(&refuse)).is_err(), "accepté : {}", refuse.display());
        }
        #[cfg(unix)]
        {
            let lien = dir.join("raccourci.md");
            std::os::unix::fs::symlink(base.join("voisin").join("prive.md"), &lien).unwrap();
            assert!(claim_note(&st, "t", &s(&lien)).is_err(), "lien sortant du dossier accepté");
        }
        #[cfg(target_os = "linux")]
        {
            // Voisin qui ne diffère que par la casse : un autre dossier sous Linux.
            std::fs::create_dir_all(base.join("Projet")).unwrap();
            std::fs::write(base.join("Projet").join("cache.md"), "# Caché\n").unwrap();
            assert!(claim_note(&st, "t", &s(&base.join("Projet").join("cache.md"))).is_err());
        }

        // Créer une note : rien sans confirmation de ce dossier-là.
        let err = create_library_note(&st, "t", None).unwrap_err();
        assert_eq!(err, format!("confirm-create:{root}"));
        assert!(create_library_note(&st, "t", Some(&s(&base))).is_err());
        assert!(!dir.join("Sans titre.md").exists());
        let cree = create_library_note(&st, "t", Some(&root)).unwrap();
        assert!(require_grant(&st, &cree).is_ok());

        // Dossier choisi pour la session : la liste vaut autorisation, la création est directe.
        *st.library_root.lock().unwrap() = Some(root.clone());
        let (root, origin) = library_root(&st, "t");
        assert_eq!(origin, RootOrigin::Session);
        grant_listing(&st, origin, &app::notes::list(&root).unwrap());
        assert!(require_grant(&st, &s(&dir.join("lisez-moi.md"))).is_ok());
        assert!(create_library_note(&st, "t", None).is_ok());

        let _ = std::fs::remove_dir_all(&base);
    }

    /// Note ouverte depuis la liste d'un document : son onglet garde le dossier de cette liste,
    /// sans rien autoriser de plus que l'onglet d'origine. La session prime toujours.
    #[test]
    fn library_racine_conservee_pour_une_note_ouverte_depuis_la_liste() {
        let base = std::env::temp_dir().join(format!("md_editor_pins_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let dir = base.join("projet");
        std::fs::create_dir_all(dir.join("doc")).unwrap();
        std::fs::create_dir_all(base.join("voisin")).unwrap();
        let lisez_moi = dir.join("lisez-moi.md");
        let guide = dir.join("doc").join("guide.md");
        let autre = dir.join("doc").join("autre.md");
        let prive = base.join("voisin").join("prive.md");
        for path in [&lisez_moi, &guide, &autre, &prive] {
            std::fs::write(path, "# Note\n").unwrap();
        }
        let s = |p: &Path| p.to_string_lossy().into_owned();
        let k = |p: &Path| canonical_key(&s(p)).unwrap();
        let st = state_vide();
        let ouvrir = |tab: &str, p: &Path| {
            st.docs.lock().unwrap().insert(tab.to_string(), DocSession::open(&s(p)).unwrap());
        };

        ouvrir("t", &lisez_moi);
        let cle = claim_note(&st, "t", &s(&guide)).unwrap();
        ouvrir("u", Path::new(&cle));
        assert_eq!(library_root(&st, "u"), (k(&dir), RootOrigin::Document));
        // La liste du dossier conservé n'autorise toujours rien.
        let (root, origin) = library_root(&st, "u");
        grant_listing(&st, origin, &app::notes::list(&root).unwrap());
        assert!(require_grant(&st, &s(&autre)).is_err());

        // Document du même sous-dossier jamais réclamé : son propre dossier, sans le pin du voisin.
        ouvrir("v", &autre);
        assert_eq!(library_root(&st, "v"), (k(&dir.join("doc")), RootOrigin::Document));
        assert!(claim_note(&st, "v", &s(&lisez_moi)).is_err());
        // Pin vers un dossier qui ne contient pas le document : ignoré.
        st.library_pins.lock().unwrap().insert(k(&autre), k(&base.join("voisin")));
        assert_eq!(library_root(&st, "v"), (k(&dir.join("doc")), RootOrigin::Document));

        // Depuis `u` : le lisez-moi reste accessible, rien au-dessus du dossier conservé.
        assert!(claim_note(&st, "u", &s(&lisez_moi)).is_ok());
        assert!(claim_note(&st, "u", &s(&prive)).is_err());
        assert!(claim_note(&st, "u", &s(&dir.join("..").join("voisin").join("prive.md"))).is_err());

        // Dossier de session : il prime sur le pin, et ce qu'il ouvre ne s'épingle pas.
        *st.library_root.lock().unwrap() = Some(k(&base.join("voisin")));
        assert_eq!(library_root(&st, "u"), (k(&base.join("voisin")), RootOrigin::Session));
        assert!(claim_note(&st, "u", &s(&prive)).is_ok());
        assert!(!st.library_pins.lock().unwrap().contains_key(&k(&prive)));
        *st.library_root.lock().unwrap() = None;
        assert_eq!(library_root(&st, "u"), (k(&dir), RootOrigin::Document));

        // Fermeture : le pin reste tant qu'un autre onglet montre le document, puis part avec lui.
        ouvrir("u2", Path::new(&cle));
        assert!(close_doc(&st, "u2"));
        assert_eq!(library_root(&st, "u"), (k(&dir), RootOrigin::Document));
        assert!(close_doc(&st, "u"));
        assert!(!st.library_pins.lock().unwrap().contains_key(&cle));
        ouvrir("u", Path::new(&cle));
        assert_eq!(library_root(&st, "u"), (k(&dir.join("doc")), RootOrigin::Document));
        assert!(!close_doc(&st, "absent"));

        // Table bornée : pleine, elle repart de zéro.
        {
            let mut pins = st.library_pins.lock().unwrap();
            for i in 0..512 {
                pins.insert(format!("/x/{i}.md"), "/x".into());
            }
        }
        claim_note(&st, "t", &s(&guide)).unwrap();
        assert_eq!(st.library_pins.lock().unwrap().len(), 1);

        let _ = std::fs::remove_dir_all(&base);
    }

    /// Sans document, la bibliothèque est le dossier du lancement : sa liste n'autorise rien,
    /// la création demande confirmation, et une note réclamée garde ce dossier.
    #[test]
    fn library_au_dossier_de_lancement_sans_document() {
        let base = std::env::temp_dir().join(format!("md_editor_launch_lib_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let dir = base.join("lancement");
        std::fs::create_dir_all(dir.join("doc")).unwrap();
        let guide = dir.join("doc").join("guide.md");
        std::fs::write(&guide, "# Guide\n").unwrap();
        let s = |p: &Path| p.to_string_lossy().into_owned();
        let k = |p: &Path| canonical_key(&s(p)).unwrap();

        // Pas de dossier de lancement : pas de bibliothèque.
        let st = state_vide();
        assert_eq!(library_root(&st, "t"), (String::new(), RootOrigin::Launch));
        assert!(claim_note(&st, "t", &s(&guide)).is_err());
        assert_eq!(create_library_note(&st, "t", None).unwrap_err(), no_notes_root());

        let st = AppState { launch_dir: k(&dir), ..state_vide() };
        // Onglet inconnu ou document jamais enregistré : même racine.
        assert_eq!(library_root(&st, "t"), (k(&dir), RootOrigin::Launch));
        st.docs.lock().unwrap().insert("t".into(), DocSession::empty());
        let (root, origin) = library_root(&st, "t");
        assert_eq!((root.clone(), origin), (k(&dir), RootOrigin::Launch));
        grant_listing(&st, origin, &app::notes::list(&root).unwrap());
        assert!(require_grant(&st, &s(&guide)).is_err());

        let err = create_library_note(&st, "t", None).unwrap_err();
        assert_eq!(err, format!("confirm-create:{root}"));
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1, "note créée sans confirmation");

        // Réclamée : autorisée et épinglée, l'onglet qui l'ouvre garde le dossier du lancement.
        let cle = claim_note(&st, "t", &s(&guide)).unwrap();
        assert!(require_grant(&st, &cle).is_ok());
        assert_eq!(st.library_pins.lock().unwrap().get(&cle), Some(&root));
        st.docs.lock().unwrap().insert("u".into(), DocSession::open(&cle).unwrap());
        assert_eq!(library_root(&st, "u"), (root.clone(), RootOrigin::Document));

        let _ = std::fs::remove_dir_all(&base);
    }

    /// Chaque libellé du menu existe en trois langues, et en/es ne recopient pas le français.
    #[test]
    fn menu_traduit_en_trois_langues() {
        // Libellés qui s'écrivent comme en français.
        const IDENTIQUES: &[&str] = &[];
        let labels = MENU.iter().flat_map(|(title, items)| {
            let items = items.iter().filter(|(id, _, _)| !id.is_empty());
            std::iter::once(title).chain(items.map(|(_, label, _)| label))
        });
        for l in labels {
            assert!(!l.fr.is_empty() && !l.en.is_empty() && !l.es.is_empty(), "libellé vide : {l:?}");
            if !IDENTIQUES.contains(&l.fr) {
                assert!(l.en != l.fr && l.es != l.fr, "libellé non traduit : {l:?}");
            }
        }
    }

    /// 原生菜单的 id 必须都能在前端找到对应的命令。
    ///
    /// 对不上就是"点了没反应"，而这种错在界面上很难看出来。三个方向都查：
    /// id 不重复、更多菜单的按钮都在原生菜单里、菜单里每个会发事件的条目都有 `case`。
    #[test]
    fn 菜单_id_与前端命令一致() {
        let root = concat!(env!("CARGO_MANIFEST_DIR"), "/..");
        let html = std::fs::read_to_string(format!("{root}/web/index.html")).expect("读 index.html");
        let ts = std::fs::read_to_string(format!("{root}/web/src/main.ts")).expect("读 main.ts");

        let mut menu: HashSet<&str> = HashSet::new();
        for (_, items) in MENU {
            for (id, _, _) in *items {
                if !id.is_empty() {
                    assert!(menu.insert(id), "菜单 id 重复：{id}");
                }
            }
        }
        for part in html.split("data-cmd=\"").skip(1) {
            let cmd = part.split('"').next().unwrap();
            assert!(menu.contains(cmd), "更多菜单的 {cmd} 不在原生菜单里");
        }
        // 剪切/粘贴是预置项，不发事件；其余每个 id 都得有 case。
        for id in &menu {
            if matches!(*id, "cut" | "paste") {
                continue;
            }
            assert!(
                ts.contains(&format!("case '{id}':")),
                "菜单条目 {id} 在前端没有对应的 case"
            );
        }
    }
}
