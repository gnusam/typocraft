//! 笔记库：一个文件夹里的 Markdown 就是全部笔记。
//!
//! 正文仍是文件本身（Model B）。标签和星标写在旁边的 `notes-meta.json`，
//! 不改用户的源码字节。

use std::collections::{BTreeMap, HashSet, VecDeque};
use std::fs::File;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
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
/// Sonde d'un sous-dossier de `list_dir` : entrées lues au plus par sous-dossier, et pour tout l'appel.
const PROBE_PER_DIR: usize = 2_000;
const PROBE_TOTAL: usize = 30_000;
/// Sous-dossiers rendus au plus par `list_dir`, sondés ou non.
const MAX_DIRS: usize = 2_000;

/// Bornes d'une lecture : entrées visitées, notes retenues.
#[derive(Clone, Copy)]
struct Bounds {
    entries: usize,
    notes: usize,
}

const BOUNDS: Bounds = Bounds {
    entries: MAX_ENTRIES,
    notes: MAX_NOTES,
};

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
    /// Dossier du lancement (cwd ou home), sans document ni choix de l'utilisateur.
    #[default]
    Launch,
}

/// Ce que la bibliothèque affiche : le dossier retenu (vide s'il n'y en a pas) et ses notes.
#[derive(Debug, Default, Serialize)]
pub struct Library {
    pub root: String,
    pub origin: RootOrigin,
    pub notes: Vec<NoteCard>,
    /// Parcours coupé par une borne : la liste n'est pas complète.
    pub truncated: bool,
}

/// Sous-dossier montré par `list_dir`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct DirEntry {
    pub name: String,
    /// Chemin relatif à la racine, séparé par `/`.
    pub rel: String,
}

/// Un seul dossier de la bibliothèque, lu au dépliage : ses sous-dossiers qui contiennent
/// (peut-être) du Markdown et ses notes directes.
#[derive(Debug, Default, Serialize)]
pub struct DirListing {
    pub root: String,
    pub origin: RootOrigin,
    /// Celui de la demande, `''` pour la racine.
    pub rel: String,
    /// Chemin relatif du document de l'onglet, `''` s'il n'est pas sous la racine.
    pub doc_rel: String,
    pub dirs: Vec<DirEntry>,
    pub notes: Vec<NoteCard>,
    pub truncated: bool,
}

/// Dossier de la bibliothèque : le dernier choix explicite de la session (ligne de
/// commande ou dialogue), sinon celui du document, sinon celui du lancement.
pub fn effective_root(session: Option<&str>, doc: &str, launch: &str) -> (String, RootOrigin) {
    if let Some(root) = session {
        return (root.to_string(), RootOrigin::Session);
    }
    match Path::new(doc).parent() {
        Some(dir) if !dir.as_os_str().is_empty() => {
            (dir.to_string_lossy().into_owned(), RootOrigin::Document)
        }
        _ => (launch.to_string(), RootOrigin::Launch),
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

fn outside_error() -> String {
    tr!(
        fr: "Ce fichier n’est pas dans le dossier de la bibliothèque",
        en: "This file is not in the notes library folder",
        es: "Este archivo no está en la carpeta de la biblioteca de notas"
    )
}

/// Chemin venu du front pour une note de la bibliothèque : une fois résolu (liens
/// compris), un fichier Markdown que `walk` aurait listé. Comparaison par composants
/// et casse exacte, `under_root` ignorant la casse.
pub fn note_in_root(root: &str, path: &str) -> Result<String, String> {
    let root_key = canonical_key(root)?;
    let key = canonical_key(path)?;
    let file = Path::new(&key);
    let outside = outside_error;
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
    list_index(root).map(|(notes, _)| notes)
}

/// Index de la bibliothèque, et s'il a été tronqué par une borne.
pub fn list_index(root: &str) -> Result<(Vec<NoteCard>, bool), String> {
    index_with(root, BOUNDS, &load_meta())
}

fn index_with(
    root: &str,
    bounds: Bounds,
    meta: &BTreeMap<String, NoteMeta>,
) -> Result<(Vec<NoteCard>, bool), String> {
    let root_key = canonical_key(root)?;
    let root_path = PathBuf::from(&root_key);
    if !root_path.is_dir() {
        return Err(no_dir_error());
    }
    let mut out = Vec::new();
    let truncated = walk(&root_path, &root_key, meta, &mut out, bounds)?;
    // Étoiles et étiquettes hors de la partie parcourue : favoris et tags restent exacts.
    let mut listed: HashSet<String> = out.iter().map(|c| c.path.clone()).collect();
    for key in meta.keys() {
        if listed.contains(key) || !under_root(&root_key, key) {
            continue;
        }
        if let Ok(key) = note_in_root(&root_key, key) {
            if listed.insert(key.clone()) {
                out.push(card(Path::new(&key), &root_key, &key, meta.get(&key)));
            }
        }
    }
    sort_cards(&mut out);
    Ok((out, truncated))
}

fn sort_cards(cards: &mut [NoteCard]) {
    cards.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms).then(a.title.cmp(&b.title)));
}

/// Parcours en largeur : quand la borne coupe, les notes les plus proches sont déjà là.
/// Rend `true` si une borne a coupé.
fn walk(
    root: &Path,
    root_key: &str,
    meta: &BTreeMap<String, NoteMeta>,
    out: &mut Vec<NoteCard>,
    bounds: Bounds,
) -> Result<bool, String> {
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
            if seen > bounds.entries || out.len() >= bounds.notes {
                return Ok(true);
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
    Ok(false)
}

/// Chemin de dossiers que `walk` visiterait : au plus `MAX_DEPTH` noms simples non ignorés
/// (ni vide, ni `.`, ni `..`, ni absolu, ni préfixe de lecteur, ni séparateur).
fn dirs_walkable<S: AsRef<str>>(parts: &[S]) -> bool {
    parts.len() <= MAX_DEPTH
        && parts.iter().all(|s| {
            let s = s.as_ref();
            let mut c = Path::new(s).components();
            let simple = matches!((c.next(), c.next()), (Some(Component::Normal(n)), None) if n == s);
            simple && !skipped(s, true)
        })
}

/// Chemin relatif de `path` sous la racine, `''` s'il est vide, introuvable, hors de la
/// racine ou la racine elle-même.
pub fn rel_under(root: &str, path: &str) -> String {
    if path.is_empty() {
        return String::new();
    }
    let (Ok(root_key), Ok(key)) = (canonical_key(root), canonical_key(path)) else {
        return String::new();
    };
    match Path::new(&key).strip_prefix(&root_key) {
        Ok(rest) if !rest.as_os_str().is_empty() => rel_of(&root_key, &key),
        _ => String::new(),
    }
}

/// Un dossier de la bibliothèque, désigné par son chemin relatif à la racine (`''` pour
/// elle) : ses notes directes et ses sous-dossiers qui contiennent du Markdown. Ne montre
/// que ce que `note_in_root` accepterait depuis la même racine, et n'autorise rien.
pub fn list_dir(root: &str, rel: &str) -> Result<DirListing, String> {
    dir_with(root, rel, BOUNDS, PROBE_PER_DIR, PROBE_TOTAL, &load_meta())
}

/// Dossier `rel` de la racine (`''` pour elle), liens résolus : clé de la racine, clé du
/// dossier et sa profondeur. Refusé hors de la racine ou dans un dossier que `walk` ignore.
pub fn dir_in_root(root: &str, rel: &str) -> Result<(String, String, usize), String> {
    // Validé avant tout accès au disque.
    let segments: Vec<&str> = if rel.is_empty() { Vec::new() } else { rel.split('/').collect() };
    if !dirs_walkable(&segments) {
        return Err(outside_error());
    }
    let root_key = canonical_key(root)?;
    let mut path = PathBuf::from(&root_key);
    if !path.is_dir() {
        return Err(no_dir_error());
    }
    path.extend(&segments);
    // Une fois les liens résolus, le dossier doit passer les mêmes contrôles.
    let key = canonical_key(&path.to_string_lossy())?;
    let resolved = Path::new(&key).strip_prefix(&root_key).map_err(|_| outside_error())?;
    let resolved: Option<Vec<&str>> = resolved.components().map(|c| c.as_os_str().to_str()).collect();
    let depth = match resolved {
        Some(parts) if dirs_walkable(&parts) => parts.len(),
        _ => return Err(outside_error()),
    };
    if !Path::new(&key).is_dir() {
        return Err(no_dir_error());
    }
    Ok((root_key, key, depth))
}

fn dir_with(
    root: &str,
    rel: &str,
    bounds: Bounds,
    per_dir: usize,
    total: usize,
    meta: &BTreeMap<String, NoteMeta>,
) -> Result<DirListing, String> {
    let (root_key, key, depth) = dir_in_root(root, rel)?;
    let dir = Path::new(&key);
    let entries = std::fs::read_dir(dir).map_err(|e| {
        tr!(
            fr: "Impossible de lire {} : {e}",
            en: "Cannot read {}: {e}",
            es: "No se puede leer {}: {e}";
            dir.display()
        )
    })?;
    let mut out = DirListing {
        rel: rel.to_string(),
        ..Default::default()
    };
    let mut subdirs = Vec::new();
    let mut seen = 0;
    for entry in entries.flatten() {
        seen += 1;
        if seen > bounds.entries || out.notes.len() >= bounds.notes {
            out.truncated = true;
            break;
        }
        let path = entry.path();
        // Un lien n'est ni un dossier ni un fichier : pas suivi, comme dans `walk`.
        let Ok(kind) = entry.file_type() else { continue };
        let Some(name) = entry.file_name().to_str().map(str::to_string) else { continue };
        if skipped(&name, kind.is_dir()) {
            continue;
        }
        if kind.is_dir() {
            if depth < MAX_DEPTH {
                subdirs.push((name, path));
            }
            continue;
        }
        if !kind.is_file() || !is_note_ext(&path) {
            continue;
        }
        let Some(path_str) = path.to_str() else { continue };
        let Ok(key) = canonical_key(path_str) else { continue };
        if !under_root(&root_key, &key) {
            continue;
        }
        out.notes.push(card(&path, &root_key, &key, meta.get(&key)));
    }
    sort_cards(&mut out.notes);
    // Triés avant la sonde : quand le budget s'épuise, le résultat reste stable d'un appel à l'autre.
    subdirs.sort_by(|a, b| a.0.to_lowercase().cmp(&b.0.to_lowercase()).then(a.0.cmp(&b.0)));
    let mut left = total;
    for (name, path) in subdirs {
        if has_note(&path, depth + 1, per_dir, &mut left) == Some(false) {
            continue;
        }
        if out.dirs.len() >= MAX_DIRS {
            out.truncated = true;
            break;
        }
        let rel = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
        out.dirs.push(DirEntry { name, rel });
    }
    Ok(out)
}

/// Le dossier, à `depth` segments de la racine, contient-il un Markdown que `walk` listerait ?
/// `None` : budget épuisé avant de le savoir (`per_dir` entrées pour ce dossier, `total`
/// partagé par l'appel).
fn has_note(dir: &Path, depth: usize, per_dir: usize, total: &mut usize) -> Option<bool> {
    let mut queue = VecDeque::from([(dir.to_path_buf(), depth)]);
    let mut seen = 0;
    while let Some((dir, depth)) = queue.pop_front() {
        if seen >= per_dir || *total == 0 {
            return None;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            if seen >= per_dir || *total == 0 {
                return None;
            }
            seen += 1;
            *total -= 1;
            let Ok(kind) = entry.file_type() else { continue };
            if skipped(&entry.file_name().to_string_lossy(), kind.is_dir()) {
                continue;
            }
            let path = entry.path();
            if kind.is_dir() {
                if depth < MAX_DEPTH {
                    queue.push_back((path, depth + 1));
                }
            } else if kind.is_file() && is_note_ext(&path) && path.to_str().is_some() {
                return Some(true);
            }
        }
    }
    Some(false)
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
    // Mêmes refus que l'ouverture : la carte rendue ne lit le titre que d'une note listable.
    let key = note_in_root(&root_key, path)?;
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
    fn dossier_de_session_puis_du_document_puis_du_lancement() {
        use RootOrigin::*;
        assert_eq!(effective_root(Some("/choisi"), "/docs/a.md", "/notes"), ("/choisi".into(), Session));
        assert_eq!(effective_root(None, "/docs/a.md", "/notes"), ("/docs".into(), Document));
        assert_eq!(effective_root(None, "", "/notes"), ("/notes".into(), Launch));
        assert_eq!(effective_root(None, "", ""), (String::new(), Launch));
        assert_eq!(serde_json::to_string(&Launch).unwrap(), "\"launch\"");
    }

    /// `base/racine` : a.md, vide/, img/x.png, doc/b.md, deep/x/y/c.md, et ce que le
    /// parcours ignore (.cache/, node_modules/, x.assets/). Rend `(base, racine)`.
    fn arbre(nom: &str) -> (PathBuf, PathBuf) {
        let base = std::env::temp_dir().join(format!("md_notes_{nom}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let d = base.join("racine");
        std::fs::create_dir_all(d.join("vide")).unwrap();
        for rel in ["a.md", "img/x.png", "doc/b.md", "deep/x/y/c.md", ".cache/h.md", "node_modules/m.md", "x.assets/n.md"] {
            let p = d.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, "# Note\n").unwrap();
        }
        (base, d)
    }

    fn rels(notes: &[NoteCard]) -> Vec<String> {
        let mut rels: Vec<_> = notes.iter().map(|c| c.rel.clone()).collect();
        rels.sort();
        rels
    }

    #[test]
    fn dossier_lu_a_la_demande_sans_ce_que_le_parcours_ignore() {
        let (base, d) = arbre("dir");
        let root = d.to_str().unwrap();
        let racine = list_dir(root, "").unwrap();
        assert_eq!(racine.rel, "");
        let dirs: Vec<_> = racine.dirs.iter().map(|e| (e.name.as_str(), e.rel.as_str())).collect();
        assert_eq!(dirs, [("deep", "deep"), ("doc", "doc")]);
        assert_eq!(rels(&racine.notes), ["a.md"]);
        assert_eq!(rels(&list_dir(root, "doc").unwrap().notes), ["doc/b.md"]);
        let deep = list_dir(root, "deep").unwrap();
        assert_eq!(deep.rel, "deep");
        assert_eq!(deep.dirs, [DirEntry { name: "x".into(), rel: "deep/x".into() }]);
        assert!(deep.notes.is_empty());
        assert_eq!(rels(&list_dir(root, "deep/x/y").unwrap().notes), ["deep/x/y/c.md"]);
        // Tout ce qui est montré s'ouvre depuis la même racine.
        for rel in ["", "doc", "deep", "deep/x", "deep/x/y"] {
            for note in list_dir(root, rel).unwrap().notes {
                assert_eq!(note_in_root(root, &note.path).unwrap(), note.path);
            }
        }
        assert_eq!(rel_under(root, &d.join("doc").join("b.md").to_string_lossy()), "doc/b.md");
        let autre = base.join("autre.md").to_string_lossy().into_owned();
        for hors in ["", root, autre.as_str()] {
            assert_eq!(rel_under(root, hors), "", "{hors}");
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn dossier_hors_racine_ignore_ou_trop_profond_refuse() {
        let (base, d) = arbre("dir_refus");
        let root = d.to_str().unwrap();
        let huit = "p1/p2/p3/p4/p5/p6/p7/p8";
        let neuf = format!("{huit}/p9");
        std::fs::create_dir_all(d.join(&neuf)).unwrap();
        std::fs::write(d.join(huit).join("huit.md"), "# 8\n").unwrap();
        std::fs::write(d.join(&neuf).join("neuf.md"), "# 9\n").unwrap();
        for rel in ["..", "doc/../..", "/etc", "doc/", "./doc", "doc/.", ".cache", "node_modules", "x.assets", neuf.as_str()] {
            assert_eq!(list_dir(root, rel).unwrap_err(), outside_error(), "{rel}");
        }
        for rel in ["a.md", "absent", "vide/absent"] {
            assert_eq!(list_dir(root, rel).unwrap_err(), no_dir_error(), "{rel}");
        }
        // Huit niveaux : ses notes, plus aucun sous-dossier, comme `note_in_root`.
        let fond = list_dir(root, huit).unwrap();
        assert!(fond.dirs.is_empty());
        assert_eq!(rels(&fond.notes), [format!("{huit}/huit.md")]);
        assert!(note_in_root(root, &d.join(&neuf).join("neuf.md").to_string_lossy()).is_err());
        #[cfg(unix)]
        {
            std::fs::create_dir_all(base.join("voisin")).unwrap();
            std::fs::write(base.join("voisin").join("v.md"), "# Voisin\n").unwrap();
            std::os::unix::fs::symlink("../voisin", d.join("lien")).unwrap();
            std::os::unix::fs::symlink(".cache", d.join("cache")).unwrap();
            let dirs: Vec<_> = list_dir(root, "").unwrap().dirs.into_iter().map(|e| e.name).collect();
            assert_eq!(dirs, ["deep", "doc", "p1"]);
            for rel in ["lien", "cache"] {
                assert_eq!(list_dir(root, rel).unwrap_err(), outside_error(), "{rel}");
            }
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn etiquettes_refusees_hors_de_ce_que_la_liste_montre() {
        let (base, d) = arbre("meta_refus");
        let root = d.to_str().unwrap();
        let profond = d.join("p1/p2/p3/p4/p5/p6/p7/p8/p9");
        std::fs::create_dir_all(&profond).unwrap();
        std::fs::write(profond.join("neuf.md"), "# 9\n").unwrap();
        std::fs::write(base.join("dehors.md"), "# Dehors\n").unwrap();
        let mut refus = vec![
            d.join(".cache/h.md"),
            d.join("node_modules/m.md"),
            d.join("x.assets/n.md"),
            d.join("img/x.png"),
            d.join("doc"),
            d.join("doc/absent.md"),
            profond.join("neuf.md"),
            base.join("dehors.md"),
            d.join("..").join("dehors.md"),
        ];
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(base.join("dehors.md"), d.join("lien.md")).unwrap();
            refus.push(d.join("lien.md"));
        }
        // Refusé avant toute écriture de l'index des notes (une note listée : test précédent).
        for path in &refus {
            let err = set_meta(root, path.to_str().unwrap(), vec!["t".into()], true);
            assert!(err.is_err(), "accepté : {}", path.display());
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn sonde_epuisee_garde_le_dossier() {
        let (base, d) = arbre("sonde");
        let root = d.to_str().unwrap();
        std::fs::create_dir_all(d.join("photos")).unwrap();
        for i in 0..5 {
            std::fs::write(d.join("photos").join(format!("{i}.png")), "png").unwrap();
        }
        let meta = BTreeMap::new();
        let noms = |per_dir, total| -> Vec<String> {
            let listing = dir_with(root, "", BOUNDS, per_dir, total, &meta).unwrap();
            listing.dirs.into_iter().map(|e| e.name).collect()
        };
        assert_eq!(noms(PROBE_PER_DIR, PROBE_TOTAL), ["deep", "doc"]);
        assert_eq!(noms(3, PROBE_TOTAL), ["deep", "doc", "photos"]);
        // Budget de l'appel épuisé : les sous-dossiers restants sont montrés sans sonde.
        assert_eq!(noms(PROBE_PER_DIR, 0), ["deep", "doc", "img", "photos", "vide"]);
        for i in 0..MAX_DIRS {
            std::fs::create_dir(d.join(format!("n{i}"))).unwrap();
        }
        let listing = dir_with(root, "", BOUNDS, PROBE_PER_DIR, 0, &meta).unwrap();
        assert_eq!((listing.dirs.len(), listing.truncated), (MAX_DIRS, true));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn index_et_dossier_marques_tronques_favoris_complets() {
        let (base, d) = arbre("tronque");
        let root = d.to_str().unwrap();
        let aucune = BTreeMap::new();
        let (notes, truncated) = index_with(root, BOUNDS, &aucune).unwrap();
        assert!(!truncated);
        assert_eq!(rels(&notes), ["a.md", "deep/x/y/c.md", "doc/b.md"]);
        assert!(index_with(root, Bounds { entries: MAX_ENTRIES, notes: 1 }, &aucune).unwrap().1);

        // Coupé à la racine : la note profonde étoilée vient de l'index des notes, pas
        // ce que `note_in_root` refuse.
        std::fs::write(base.join("dehors.md"), "# Dehors\n").unwrap();
        let k = |p: PathBuf| canonical_key(p.to_str().unwrap()).unwrap();
        let star = NoteMeta { tags: vec!["t".into()], starred: true };
        let meta: BTreeMap<_, _> = [
            k(d.join("deep/x/y/c.md")),
            k(d.join(".cache/h.md")),
            k(d.join("img/x.png")),
            k(base.join("dehors.md")),
        ]
        .into_iter()
        .map(|key| (key, star.clone()))
        .collect();
        let (notes, truncated) = index_with(root, Bounds { entries: 3, notes: MAX_NOTES }, &meta).unwrap();
        assert!(truncated);
        let profonde = notes.iter().find(|c| c.rel == "deep/x/y/c.md").expect("note étoilée absente");
        assert!(profonde.starred && profonde.tags == ["t"]);
        assert!(notes.iter().all(|c| note_in_root(root, &c.path).is_ok()), "{:?}", rels(&notes));

        let tronque = |bounds| dir_with(root, "", bounds, PROBE_PER_DIR, PROBE_TOTAL, &aucune).unwrap().truncated;
        assert!(!tronque(BOUNDS));
        assert!(tronque(Bounds { entries: 2, notes: MAX_NOTES }));
        std::fs::write(d.join("z.md"), "# Z\n").unwrap();
        assert!(tronque(Bounds { entries: MAX_ENTRIES, notes: 1 }));
        let _ = std::fs::remove_dir_all(&base);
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
