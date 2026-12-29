//! Dossiers favoris de la bibliothèque : `favorites.json`, à côté de `settings.json` et hors de
//! `Settings`, que `save_settings` venu du front écraserait. Chaque chemin est canonicalisé une
//! fois, à l'ajout : lire ou retirer un favori ne touche jamais à son disque.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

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
    /// Dossier affiché par la bibliothèque : déjà épinglé.
    pub shown: bool,
}

/// Couvre lecture et écriture : deux changements simultanés n'en perdent aucun.
static WRITING: Mutex<()> = Mutex::new(());

/// Même dossier d'après leurs clés ; Windows ne distingue pas la casse.
pub fn same_dir(a: &str, b: &str) -> bool {
    if cfg!(windows) {
        a.to_lowercase() == b.to_lowercase()
    } else {
        a == b
    }
}

/// Dernier segment, coupé sur `/` et `\` : un chemin Windows se lit aussi ailleurs.
fn label(path: &str) -> String {
    path.split(['/', '\\'])
        .filter(|s| !s.is_empty())
        .last()
        .unwrap_or(path)
        .to_string()
}

/// La liste à afficher, sans accès au disque des favoris ; `session` : dossier choisi en cours,
/// `shown` : dossier affiché, qui ne sert qu'à la comparaison.
pub fn list(file: &Path, session: Option<&str>, shown: &str) -> Vec<Favorite> {
    load(file)
        .into_iter()
        .map(|path| Favorite {
            name: label(&path),
            active: session.is_some_and(|dir| same_dir(dir, &path)),
            shown: same_dir(shown, &path),
            path,
        })
        .collect()
}

/// Liste à afficher ; fichier absent ou illisible : liste vide.
pub fn load(file: &Path) -> Vec<String> {
    let raw = std::fs::read_to_string(file).unwrap_or_default();
    serde_json::from_str(&raw).unwrap_or_default()
}

/// Liste à réécrire : seul un fichier absent vaut liste vide. Un fichier qui n'est pas la liste
/// attendue est mis de côté en `.bak`, une autre erreur de lecture arrête l'écriture.
fn load_for_write(file: &Path) -> Result<Vec<String>, String> {
    let failed = |e: std::io::Error| {
        tr!(
            fr: "Impossible de lire les dossiers favoris : {e}",
            en: "Cannot read the favorite folders: {e}",
            es: "No se pueden leer las carpetas favoritas: {e}"
        )
    };
    let raw = match std::fs::read(file) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(failed(e)),
    };
    serde_json::from_slice(&raw).or_else(|_| {
        std::fs::rename(file, file.with_extension("json.bak")).map_err(failed)?;
        Ok(Vec::new())
    })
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
    let _writing = WRITING.lock().unwrap();
    let mut dirs = load_for_write(file)?;
    if dirs.iter().any(|dir| same_dir(dir, &key)) {
        return Ok(());
    }
    dirs.push(key);
    save(file, &dirs)
}

/// Retire le favori de rang `index`, joignable ou non, s'il est toujours `path` ; sinon rien :
/// la liste affichée a changé entre-temps (double clic).
pub fn remove(file: &Path, index: usize, path: &str) -> Result<(), String> {
    let _writing = WRITING.lock().unwrap();
    let mut dirs = load_for_write(file)?;
    if dirs.get(index).map(String::as_str) != Some(path) {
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
        remove(&file, 5, &k(&a)).unwrap();
        remove(&file, 0, &k(&a)).unwrap();
        assert_eq!(load(&file), vec![k(&b)]);
        // Second clic d'un double clic : le rang désigne maintenant un autre favori.
        remove(&file, 0, &k(&a)).unwrap();
        assert_eq!(load(&file), vec![k(&b)]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn invalide_mis_de_cote_et_erreur_de_lecture_remontee() {
        let dir = tmp("ecriture");
        let file = dir.join("favorites.json");
        std::fs::write(&file, "{ pas du json").unwrap();
        add(&file, &dir.to_string_lossy()).unwrap();
        assert_eq!(load(&file), vec![k(&dir)]);
        let bak = dir.join("favorites.json.bak");
        assert_eq!(std::fs::read_to_string(&bak).unwrap(), "{ pas du json");
        // Un répertoire à la place du fichier : lecture refusée, rien n'est écrit.
        let illisible = dir.join("illisible.json");
        std::fs::create_dir_all(&illisible).unwrap();
        assert!(add(&illisible, &dir.to_string_lossy()).is_err());
        assert!(remove(&illisible, 0, &k(&dir)).is_err());
        assert!(illisible.is_dir());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ajouts_simultanes_tous_gardes() {
        let dir = tmp("simultanes");
        let file = dir.join("favorites.json");
        let dirs: Vec<PathBuf> = (0..8).map(|i| dir.join(i.to_string())).collect();
        for d in &dirs {
            std::fs::create_dir_all(d).unwrap();
        }
        std::thread::scope(|s| {
            for d in &dirs {
                s.spawn(|| add(&file, &d.to_string_lossy()).unwrap());
            }
        });
        assert_eq!(load(&file).len(), dirs.len());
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
        remove(&file, 0, &load(&file)[0]).unwrap();
        assert_eq!(load(&file), vec![k(&reste)]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
