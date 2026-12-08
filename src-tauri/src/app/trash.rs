//! 文件回收站：把文件移到应用数据目录，而不是直接删除。
//!
//! 恢复时若原路径已被占用，会生成 `姓名 (恢复 时间).md`，不覆盖现有文件。
//! 回收站里的文件不会参与同步。

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use super::atomic::atomic_write;
use crate::tr;

fn id_error() -> String {
    tr!(
        fr: "Identifiant d’élément de corbeille invalide",
        en: "Invalid trash item ID",
        es: "Identificador de elemento de la papelera no válido"
    )
}

fn missing_error() -> String {
    tr!(
        fr: "Élément introuvable dans la corbeille",
        en: "Item not found in the trash",
        es: "No se encuentra el elemento en la papelera"
    )
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct TrashEntry {
    pub id: String,
    pub original_path: String,
    pub name: String,
    pub deleted_at: u64,
    pub size: u64,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn trash_root() -> PathBuf {
    super::settings::settings_path()
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("trash")
}

fn entry_dir(id: &str) -> PathBuf {
    trash_root().join(id)
}

fn safe_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn read_entry(dir: &Path) -> Option<TrashEntry> {
    let text = fs::read_to_string(dir.join("meta.json")).ok()?;
    serde_json::from_str(&text).ok()
}

/// 把文件移入回收站。返回条目信息。
pub fn trash_path(path: &str) -> Result<TrashEntry, String> {
    let src = Path::new(path)
        .canonicalize()
        .map_err(|e| {
            tr!(
                fr: "Fichier introuvable : {e}",
                en: "File not found: {e}",
                es: "No se encuentra el archivo: {e}"
            )
        })?;
    if !src.is_file() {
        return Err(tr!(
            fr: "Seul un fichier ordinaire peut aller à la corbeille",
            en: "Only a regular file can be moved to the trash",
            es: "Solo se puede mover a la papelera un archivo normal"
        ));
    }
    let size = fs::metadata(&src).map(|m| m.len()).unwrap_or(0);
    let now = now_ms();
    let name = src
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| tr!(fr: "Sans titre", en: "Untitled", es: "Sin título"));
    let id = format!("{now}-{}", sanitize(&name));
    let dir = entry_dir(&id);
    fs::create_dir_all(&dir).map_err(|e| {
        tr!(
            fr: "Impossible de créer le dossier de la corbeille : {e}",
            en: "Cannot create the trash folder: {e}",
            es: "No se puede crear la carpeta de la papelera: {e}"
        )
    })?;
    let dest = dir.join("content");
    if fs::rename(&src, &dest).is_err() {
        fs::copy(&src, &dest).map_err(|e| {
            tr!(
                fr: "Échec de la mise à la corbeille : {e}",
                en: "Could not move to the trash: {e}",
                es: "Error al mover a la papelera: {e}"
            )
        })?;
        fs::remove_file(&src).map_err(|e| {
            tr!(
                fr: "Impossible de supprimer le fichier d’origine : {e}",
                en: "Cannot delete the original file: {e}",
                es: "No se puede eliminar el archivo original: {e}"
            )
        })?;
    }
    let original = src.to_string_lossy();
    let original = original.strip_prefix(r"\\?\").unwrap_or(&original).to_string();
    let entry = TrashEntry {
        id,
        original_path: original,
        name,
        deleted_at: now,
        size,
    };
    let json = serde_json::to_string_pretty(&entry).map_err(|e| e.to_string())?;
    atomic_write(&dir.join("meta.json"), json.as_bytes())?;
    Ok(entry)
}

fn sanitize(name: &str) -> String {
    let stem = Path::new(name)
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".to_string());
    let cleaned: String = stem
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .take(24)
        .collect();
    if cleaned.is_empty() {
        "file".to_string()
    } else {
        cleaned
    }
}

pub fn list() -> Vec<TrashEntry> {
    let root = trash_root();
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };
    let mut out: Vec<TrashEntry> = entries
        .flatten()
        .filter(|e| e.path().is_dir())
        .filter_map(|e| read_entry(&e.path()))
        .filter(|e| entry_dir(&e.id).join("content").exists())
        .collect();
    out.sort_by(|a, b| b.deleted_at.cmp(&a.deleted_at));
    out
}

pub fn restore(id: &str) -> Result<String, String> {
    if !safe_id(id) {
        return Err(id_error());
    }
    let dir = entry_dir(id);
    let entry = read_entry(&dir).ok_or_else(missing_error)?;
    let src = dir.join("content");
    if !src.exists() {
        return Err(tr!(
            fr: "Le contenu de cet élément de la corbeille est perdu",
            en: "The content of this trash item is lost",
            es: "Se ha perdido el contenido de este elemento de la papelera"
        ));
    }
    let mut dest = PathBuf::from(&entry.original_path);
    if dest.exists() {
        let parent = dest.parent().unwrap_or_else(|| Path::new("."));
        let stem = dest
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| entry.name.clone());
        let ext = dest
            .extension()
            .map(|e| format!(".{}", e.to_string_lossy()))
            .unwrap_or_default();
        let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
        dest = parent.join(tr!(
            fr: "{stem} (restauré {stamp}){ext}",
            en: "{stem} (restored {stamp}){ext}",
            es: "{stem} (restaurado {stamp}){ext}"
        ));
    }
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| {
            tr!(
                fr: "Impossible de créer le dossier : {e}",
                en: "Cannot create the folder: {e}",
                es: "No se puede crear la carpeta: {e}"
            )
        })?;
    }
    if fs::rename(&src, &dest).is_err() {
        fs::copy(&src, &dest).map_err(|e| {
            tr!(
                fr: "Échec de la restauration : {e}",
                en: "Restore failed: {e}",
                es: "Error al restaurar: {e}"
            )
        })?;
        let _ = fs::remove_file(&src);
    }
    let _ = fs::remove_dir_all(&dir);
    Ok(dest.to_string_lossy().to_string())
}

pub fn purge(id: &str) -> Result<(), String> {
    if !safe_id(id) {
        return Err(id_error());
    }
    let dir = entry_dir(id);
    if !dir.exists() {
        return Err(missing_error());
    }
    fs::remove_dir_all(dir).map_err(|e| {
        tr!(
            fr: "Échec de la suppression définitive : {e}",
            en: "Permanent deletion failed: {e}",
            es: "Error al eliminar definitivamente: {e}"
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_keeps_safe_stem() {
        assert_eq!(sanitize("笔记 Name.md"), "Name");
        assert_eq!(sanitize("***.md"), "file");
    }
}
