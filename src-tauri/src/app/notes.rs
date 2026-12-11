//! 笔记库：一个文件夹里的 Markdown 就是全部笔记。
//!
//! 正文仍是文件本身（Model B）。标签和星标写在旁边的 `notes-meta.json`，
//! 不改用户的源码字节。

use std::collections::{BTreeMap, VecDeque};
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

use super::atomic::atomic_write;
use super::files::canonical_key;
use super::settings::settings_path;
use crate::tr;

fn no_dir_error() -> String {
    tr!(
        fr: "Dossier de notes introuvable",
        en: "Notes folder not found",
        es: "No se encuentra la carpeta de notas"
    )
}

const MAX_NOTES: usize = 2000;
const PREVIEW_BYTES: usize = 16 * 1024;
const MAX_DEPTH: usize = 8;
/// Entrées visitées au plus : le dossier d'un document peut être `~` ou `/tmp`.
const MAX_ENTRIES: usize = 20_000;

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
struct NoteMeta {
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default)]
    starred: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct NoteCard {
    pub path: String,
    /// Chemin relatif au dossier de la bibliothèque, séparé par `/`.
    pub rel: String,
    pub title: String,
    pub preview: String,
    pub modified_ms: u64,
    pub tags: Vec<String>,
    pub starred: bool,
}

/// D'où vient le dossier de la bibliothèque.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RootOrigin {
    /// Choisi pour la session : ligne de commande ou dialogue.
    Session,
    /// Déduit du document de l'onglet, sans choix de l'utilisateur.
    Document,
    #[default]
    Settings,
}

/// Ce que la bibliothèque affiche : le dossier retenu (vide s'il n'y en a pas) et ses notes.
#[derive(Debug, Default, Serialize)]
pub struct Library {
    pub root: String,
    pub origin: RootOrigin,
    pub notes: Vec<NoteCard>,
}

/// Dossier de la bibliothèque : le dernier choix explicite de la session (ligne de
/// commande ou dialogue), sinon celui du document, sinon celui des réglages.
pub fn effective_root(session: Option<&str>, doc: &str, saved: &str) -> (String, RootOrigin) {
    if let Some(root) = session {
        return (root.to_string(), RootOrigin::Session);
    }
    match Path::new(doc).parent() {
        Some(dir) if !dir.as_os_str().is_empty() => {
            (dir.to_string_lossy().into_owned(), RootOrigin::Document)
        }
        _ => (saved.trim().to_string(), RootOrigin::Settings),
    }
}

fn is_note_ext(path: &Path) -> bool {
    let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("");
    matches!(ext.to_ascii_lowercase().as_str(), "md" | "markdown" | "mdown")
}

/// Noms que le parcours ignore : cachés, `node_modules`, et dossiers `*.assets`.
fn skipped(name: &str, dir: bool) -> bool {
    name.starts_with('.') || name == "node_modules" || (dir && name.ends_with(".assets"))
}

/// Chemin venu du front pour une note de la bibliothèque : une fois résolu (liens
/// compris), un fichier Markdown que `walk` aurait listé. Comparaison par composants
/// et casse exacte, `under_root` ignorant la casse.
pub fn note_in_root(root: &str, path: &str) -> Result<String, String> {
    let root_key = canonical_key(root)?;
    let key = canonical_key(path)?;
    let file = Path::new(&key);
    let outside = || {
        tr!(
            fr: "Ce fichier n’est pas dans le dossier de la bibliothèque",
            en: "This file is not in the notes library folder",
            es: "Este archivo no está en la carpeta de la biblioteca de notas"
        )
    };
    let rel = file.strip_prefix(&root_key).map_err(|_| outside())?;
    let parts: Vec<_> = rel.components().map(|c| c.as_os_str().to_string_lossy()).collect();
    let Some((name, dirs)) = parts.split_last() else {
        return Err(outside());
    };
    // Mêmes refus que le parcours : un document dans `~` n'ouvre pas `~/.config`.
    if dirs.len() > MAX_DEPTH || skipped(name, false) || dirs.iter().any(|d| skipped(d, true)) {
        return Err(outside());
    }
    if !is_note_ext(file) || !file.is_file() {
        return Err(tr!(
            fr: "Ce chemin n’est pas une note Markdown",
            en: "This path is not a Markdown note",
            es: "Esta ruta no es una nota Markdown"
        ));
    }
    Ok(key)
}

fn meta_path() -> PathBuf {
    settings_path()
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("notes-meta.json")
}

fn load_meta() -> BTreeMap<String, NoteMeta> {
    let raw = std::fs::read_to_string(meta_path()).unwrap_or_default();
    serde_json::from_str(&raw).unwrap_or_default()
}

fn save_meta(meta: &BTreeMap<String, NoteMeta>) -> Result<(), String> {
    let path = meta_path();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| {
            tr!(
                fr: "Impossible d’écrire l’index des notes : {e}",
                en: "Cannot write the notes index: {e}",
                es: "No se puede escribir el índice de notas: {e}"
            )
        })?;
    }
    let json = serde_json::to_string_pretty(meta).map_err(|e| e.to_string())?;
    atomic_write(&path, json.as_bytes())
}

fn under_root(root: &str, path: &str) -> bool {
    let root = root.replace('\\', "/").trim_end_matches('/').to_ascii_lowercase();
    let path = path.replace('\\', "/").to_ascii_lowercase();
    path == root || path.starts_with(&(root.clone() + "/"))
}

/// Chemin de la note sous la racine, séparé par `/`, casse ignorée comme `under_root` ;
/// hors de la racine, le seul nom de fichier.
fn rel_of(root_key: &str, key: &str) -> String {
    let root = root_key.replace('\\', "/");
    let root = root.trim_end_matches('/');
    let key = key.replace('\\', "/");
    if let Some(head) = key.get(..root.len()) {
        if head.eq_ignore_ascii_case(root) {
            if let Some(rest) = key[root.len()..].strip_prefix('/').filter(|r| !r.is_empty()) {
                return rest.to_string();
            }
        }
    }
    key.rsplit('/').next().unwrap_or_default().to_string()
}

/// 扫描笔记目录。只读每个文件开头，用来取标题和摘要。
pub fn list(root: &str) -> Result<Vec<NoteCard>, String> {
    let root_key = canonical_key(root)?;
    let root_path = PathBuf::from(&root_key);
    if !root_path.is_dir() {
        return Err(no_dir_error());
    }
    let meta = load_meta();
    let mut out = Vec::new();
    walk(&root_path, &root_key, &meta, &mut out)?;
    out.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms).then(a.title.cmp(&b.title)));
    Ok(out)
}

/// Parcours en largeur : quand la borne coupe, les notes les plus proches sont déjà là.
fn walk(
    root: &Path,
    root_key: &str,
    meta: &BTreeMap<String, NoteMeta>,
    out: &mut Vec<NoteCard>,
) -> Result<(), String> {
    let mut queue = VecDeque::from([(root.to_path_buf(), 0)]);
    let mut seen = 0;
    while let Some((dir, depth)) = queue.pop_front() {
        let entries = match std::fs::read_dir(&dir) {
            Ok(entries) => entries,
            // Un sous-dossier illisible ne fait pas échouer toute la liste.
            Err(_) if depth > 0 => continue,
            Err(e) => {
                return Err(tr!(
                    fr: "Impossible de lire {} : {e}",
                    en: "Cannot read {}: {e}",
                    es: "No se puede leer {}: {e}";
                    dir.display()
                ))
            }
        };
        for entry in entries.flatten() {
            seen += 1;
            if seen > MAX_ENTRIES || out.len() >= MAX_NOTES {
                return Ok(());
            }
            let name = entry.file_name();
            let path = entry.path();
            let Ok(kind) = entry.file_type() else { continue };
            if skipped(&name.to_string_lossy(), kind.is_dir()) {
                continue;
            }
            if kind.is_dir() {
                if depth < MAX_DEPTH {
                    queue.push_back((path, depth + 1));
                }
                continue;
            }
            if !kind.is_file() || !is_note_ext(&path) {
                continue;
            }
            let Some(path_str) = path.to_str() else { continue };
            let Ok(key) = canonical_key(path_str) else { continue };
            if !under_root(root_key, &key) {
                continue;
            }
            out.push(card(&path, root_key, &key, meta.get(&key)));
        }
    }
    Ok(())
}

fn card(path: &Path, root_key: &str, key: &str, meta: Option<&NoteMeta>) -> NoteCard {
    let modified_ms = std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let head = read_head(path);
    let file_name = path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| tr!(fr: "Sans titre", en: "Untitled", es: "Sin título"));
    let (title, preview) = title_preview(&head, &file_name);
    let (tags, starred) = match meta {
        Some(m) => (normalize_tags(&m.tags), m.starred),
        None => (Vec::new(), false),
    };
    NoteCard {
        path: key.to_string(),
        rel: rel_of(root_key, key),
        title,
        preview,
        modified_ms,
        tags,
        starred,
    }
}

fn read_head(path: &Path) -> String {
    let Ok(mut f) = File::open(path) else {
        return String::new();
    };
    let mut buf = vec![0u8; PREVIEW_BYTES];
    let n = f.read(&mut buf).unwrap_or(0);
    String::from_utf8_lossy(&buf[..n]).into_owned()
}

fn title_preview(text: &str, file_name: &str) -> (String, String) {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut title = String::new();
    let mut preview = String::new();
    for line in text.lines().take(80) {
        let t = line.trim();
        if t.is_empty() || t.starts_with("```") || t.starts_with("---") {
            continue;
        }
        if title.is_empty() {
            if let Some(rest) = t.strip_prefix('#') {
                let rest = rest.trim_start_matches('#').trim();
                if !rest.is_empty() {
                    title = clip(rest, 80);
                    continue;
                }
            }
        }
        if preview.is_empty() && !t.starts_with('#') && !t.starts_with("![") {
            preview = clip(t, 96);
        }
        if !title.is_empty() && !preview.is_empty() {
            break;
        }
    }
    if title.is_empty() {
        title = file_name.to_string();
    }
    (title, preview)
}

fn clip(s: &str, max: usize) -> String {
    let mut out = String::new();
    for (i, ch) in s.chars().enumerate() {
        if i >= max {
            out.push('…');
            break;
        }
        out.push(ch);
    }
    out
}

fn normalize_tags(tags: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for tag in tags {
        let tag = tag.trim().trim_start_matches('#').trim();
        if tag.is_empty() || tag.chars().count() > 24 {
            continue;
        }
        if out.iter().any(|t: &String| t.eq_ignore_ascii_case(tag)) {
            continue;
        }
        out.push(tag.to_string());
        if out.len() >= 12 {
            break;
        }
    }
    out
}

pub fn set_meta(root: &str, path: &str, tags: Vec<String>, starred: bool) -> Result<NoteCard, String> {
    let root_key = canonical_key(root)?;
    let key = canonical_key(path)?;
    if !under_root(&root_key, &key) {
        return Err(tr!(
            fr: "Ce fichier n’est pas dans le dossier de notes",
            en: "This file is not in the notes folder",
            es: "Este archivo no está en la carpeta de notas"
        ));
    }
    let mut all = load_meta();
    let tags = normalize_tags(&tags);
    if tags.is_empty() && !starred {
        all.remove(&key);
    } else {
        all.insert(
            key.clone(),
            NoteMeta {
                tags: tags.clone(),
                starred,
            },
        );
    }
    save_meta(&all)?;
    Ok(card(Path::new(&key), &root_key, &key, all.get(&key)))
}

/// 在笔记目录里新建一篇空 Markdown，名字不和现有文件撞。
pub fn create(root: &str) -> Result<String, String> {
    let root_key = canonical_key(root)?;
    let dir = PathBuf::from(&root_key);
    if !dir.is_dir() {
        return Err(no_dir_error());
    }
    for n in 0..100 {
        let name = if n == 0 {
            tr!(fr: "Sans titre.md", en: "Untitled.md", es: "Sin título.md")
        } else {
            tr!(fr: "Sans titre-{n}.md", en: "Untitled-{n}.md", es: "Sin título-{n}.md")
        };
        let path = dir.join(&name);
        if path.exists() {
            continue;
        }
        atomic_write(&path, b"")?;
        return canonical_key(path.to_str().unwrap_or(""));
    }
    Err(tr!(
        fr: "Trop de fichiers « Sans titre » dans le dossier de notes",
        en: "Too many “Untitled” files in the notes folder",
        es: "Demasiados archivos «Sin título» en la carpeta de notas"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 标题取第一行标题_摘要跳过空行() {
        let (title, preview) = title_preview("# 技术栈\n\nReact 与 Vite\n", "x");
        assert_eq!(title, "技术栈");
        assert_eq!(preview, "React 与 Vite");
        let (bom_title, bom_preview) = title_preview("\u{feff}# 周记\n\n只有正文，没有标签。\n", "plain");
        assert_eq!(bom_title, "周记");
        assert_eq!(bom_preview, "只有正文，没有标签。");
    }

    #[test]
    fn 没有标题就用文件名() {
        let (title, preview) = title_preview("只有正文\n", "周记");
        assert_eq!(title, "周记");
        assert_eq!(preview, "只有正文");
    }

    #[test]
    fn dossier_de_session_puis_du_document_puis_des_reglages() {
        use RootOrigin::*;
        assert_eq!(effective_root(Some("/choisi"), "/docs/a.md", "/notes"), ("/choisi".into(), Session));
        assert_eq!(effective_root(None, "/docs/a.md", "/notes"), ("/docs".into(), Document));
        assert_eq!(effective_root(None, "", "/notes"), ("/notes".into(), Settings));
        assert_eq!(effective_root(None, "", ""), (String::new(), Settings));
    }

    #[test]
    fn 标签去重并去掉井号() {
        let tags = normalize_tags(&[" #工作 ".into(), "工作".into(), "".into(), "AI".into()]);
        assert_eq!(tags, vec!["工作".to_string(), "AI".to_string()]);
    }

    #[test]
    fn 扫描只看见笔记目录里面的文件() {
        let d = std::env::temp_dir().join(format!("md_notes_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("sub")).unwrap();
        std::fs::write(d.join("a.md"), "# 甲\n\n第一篇\n").unwrap();
        std::fs::write(d.join("sub").join("b.md"), "没有标题的正文\n").unwrap();
        std::fs::write(d.join("skip.txt"), "no").unwrap();
        let cards = list(d.to_str().unwrap()).unwrap();
        assert_eq!(cards.len(), 2);
        assert!(cards.iter().any(|c| c.title == "甲"));
        assert!(cards.iter().any(|c| c.preview.contains("没有标题")));
        let outside = std::env::temp_dir().join(format!("md_notes_out_{}", std::process::id()));
        std::fs::write(&outside, "# 外面\n").unwrap();
        let err = set_meta(d.to_str().unwrap(), outside.to_str().unwrap(), vec![], true);
        assert!(err.is_err());
        let _ = std::fs::remove_dir_all(&d);
        let _ = std::fs::remove_file(&outside);
    }

    #[test]
    fn chemin_relatif_des_notes_sous_la_racine() {
        let d = std::env::temp_dir().join(format!("md_notes_rel_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("doc").join("sub")).unwrap();
        for rel in ["a.md", "doc/b.md", "doc/sub/c.md"] {
            std::fs::write(d.join(rel), "# Note\n").unwrap();
        }
        let rels = |root: &Path| {
            let mut rels: Vec<_> = list(root.to_str().unwrap()).unwrap().into_iter().map(|c| c.rel).collect();
            rels.sort();
            rels
        };
        let b = d.join("doc").join("b.md");
        assert_eq!(rels(&d), ["a.md", "doc/b.md", "doc/sub/c.md"]);
        // Sans étiquette ni étoile : rien ne reste dans l'index des notes.
        let card = set_meta(d.to_str().unwrap(), b.to_str().unwrap(), vec![], false).unwrap();
        assert_eq!(card.rel, "doc/b.md");
        #[cfg(unix)]
        {
            let lien = std::env::temp_dir().join(format!("md_notes_rel_lien_{}", std::process::id()));
            let _ = std::fs::remove_file(&lien);
            std::os::unix::fs::symlink(&d, &lien).unwrap();
            assert_eq!(rels(&lien), ["a.md", "doc/b.md", "doc/sub/c.md"]);
            let card = set_meta(lien.to_str().unwrap(), b.to_str().unwrap(), vec![], false).unwrap();
            assert_eq!(card.rel, "doc/b.md");
            let _ = std::fs::remove_file(&lien);
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn chemin_relatif_windows_casse_et_hors_racine() {
        assert_eq!(rel_of(r"C:\Notes\", r"c:\notes\doc\b.md"), "doc/b.md");
        assert_eq!(rel_of(r"\\serveur\partage", r"\\serveur\partage\a.md"), "a.md");
        assert_eq!(rel_of("/", "/a/b.md"), "a/b.md");
        // Préfixe de nom sans séparateur, ou coupure au milieu d'un caractère : nom seul.
        assert_eq!(rel_of("/notes", "/notes-bis/x.md"), "x.md");
        assert_eq!(rel_of("/a", "/éa/y.md"), "y.md");
    }
}
