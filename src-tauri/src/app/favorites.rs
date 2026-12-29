//! Dossiers favoris de la bibliothèque : `favorites.json`, à côté de `settings.json` et hors de
//! `Settings`, que `save_settings` venu du front écraserait. Chaque chemin est canonicalisé une
//! fois, à l'ajout : lire ou retirer un favori ne touche jamais à son disque.

use std::path::{Path, PathBuf};

use crate::app::atomic::atomic_write;
use crate::app::files::canonical_key;
use crate::app::settings::settings_path;
use crate::tr;

/// Emplacement de la liste, à côté de `settings.json`.
pub fn favorites_path() -> PathBuf {
    settings_path()
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("favorites.json")
}

/// Un favori tel que le front l'affiche.
#[derive(Debug, PartialEq, Eq, serde::Serialize)]
pub struct Favorite {
    /// Dernier segment du chemin.
    pub name: String,
    pub path: String,
    /// Racine actuelle de la bibliothèque.
    pub active: bool,
}

/// Dernier segment, coupé sur `/` et `\` : un chemin Windows se lit aussi ailleurs.
fn label(path: &str) -> String {
    path.split(['/', '\\'])
        .filter(|s| !s.is_empty())
        .last()
        .unwrap_or(path)
        .to_string()
}

/// La liste à afficher, sans accès au disque des favoris ; `session` : dossier choisi en cours.
pub fn list(file: &Path, session: Option<&str>) -> Vec<Favorite> {
    load(file)
        .into_iter()
        .map(|path| Favorite {
            name: label(&path),
            active: session == Some(path.as_str()),
            path,
        })
        .collect()
}

/// Liste enregistrée ; fichier absent ou illisible : liste vide.
pub fn load(file: &Path) -> Vec<String> {
    let raw = std::fs::read_to_string(file).unwrap_or_default();
    serde_json::from_str(&raw).unwrap_or_default()
}

fn save(file: &Path, dirs: &[String]) -> Result<(), String> {
    let failed = |e: std::io::Error| {
        tr!(
            fr: "Impossible d’écrire les dossiers favoris : {e}",
            en: "Cannot write the favorite folders: {e}",
            es: "No se pueden escribir las carpetas favoritas: {e}"
        )
    };
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(failed)?;
    }
    let json = serde_json::to_string_pretty(dirs).map_err(|e| e.to_string())?;
    atomic_write(file, json.as_bytes())
}

pub fn unreachable_error(dir: &str) -> String {
    tr!(
        fr: "Dossier injoignable : {dir}",
        en: "Folder unreachable: {dir}",
        es: "No se puede acceder a la carpeta: {dir}"
    )
}

/// Ajoute un dossier sous sa clé canonique ; déjà présent, la liste reste telle quelle.
pub fn add(file: &Path, dir: &str) -> Result<(), String> {
    let key = canonical_key(dir)?;
    if !Path::new(&key).is_dir() {
        return Err(unreachable_error(&key));
    }
    let mut dirs = load(file);
    if dirs.contains(&key) {
        return Ok(());
    }
    dirs.push(key);
    save(file, &dirs)
}

/// Retire le favori de rang `index`, joignable ou non ; hors liste, rien.
pub fn remove(file: &Path, index: usize) -> Result<(), String> {
    let mut dirs = load(file);
    if index >= dirs.len() {
        return Ok(());
    }
    dirs.remove(index);
    save(file, &dirs)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("typocraft-fav-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn k(p: &Path) -> String {
        canonical_key(&p.to_string_lossy()).unwrap()
    }

    #[test]
    fn absent_ou_illisible_liste_vide() {
        let dir = tmp("illisible");
        let file = dir.join("favorites.json");
        assert!(load(&file).is_empty());
        std::fs::write(&file, "{ pas du json").unwrap();
        assert!(load(&file).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ajout_sans_doublon_et_retrait() {
        let dir = tmp("ajout");
        let file = dir.join("conf").join("favorites.json");
        let a = dir.join("a");
        let b = dir.join("b");
        std::fs::create_dir_all(&a).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        std::fs::write(a.join("note.md"), "x").unwrap();
        add(&file, &a.to_string_lossy()).unwrap();
        add(&file, &b.to_string_lossy()).unwrap();
        // Même dossier désigné autrement.
        add(&file, &b.join("..").join("a").to_string_lossy()).unwrap();
        assert_eq!(load(&file), vec![k(&a), k(&b)]);
        assert!(add(&file, &a.join("note.md").to_string_lossy()).is_err());
        assert!(add(&file, &dir.join("absent").to_string_lossy()).is_err());
        remove(&file, 5).unwrap();
        remove(&file, 0).unwrap();
        assert_eq!(load(&file), vec![k(&b)]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn libelle_dernier_segment() {
        assert_eq!(label(r"C:\Users\gab\Notes"), "Notes");
        assert_eq!(label(r"\\?\C:\Projets"), "Projets");
        assert_eq!(label(r"\\serveur\partage\Docs"), "Docs");
        assert_eq!(label("/home/gab/notes/"), "notes");
        assert_eq!(label(r"D:\"), "D:");
        assert_eq!(label("/"), "/");
    }

    #[test]
    fn injoignable_conserve_et_retirable() {
        let dir = tmp("injoignable");
        let file = dir.join("favorites.json");
        let parti = dir.join("cle-usb");
        let reste = dir.join("reste");
        std::fs::create_dir_all(&parti).unwrap();
        std::fs::create_dir_all(&reste).unwrap();
        add(&file, &parti.to_string_lossy()).unwrap();
        let key = k(&parti);
        std::fs::remove_dir_all(&parti).unwrap();
        add(&file, &reste.to_string_lossy()).unwrap();
        assert_eq!(load(&file), vec![key, k(&reste)]);
        remove(&file, 0).unwrap();
        assert_eq!(load(&file), vec![k(&reste)]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
