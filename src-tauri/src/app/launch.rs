//! Rendre la main au terminal : en release, le binaire se relance détaché puis sort.

use std::fs::{self, File, OpenOptions};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// Au-delà, le journal est renommé en `.log.1`.
const MAX_LOG_BYTES: u64 = 5 * 1024 * 1024;

/// Un build debug ne se détache jamais (`tauri dev` doit garder le processus).
pub fn should_detach(release: bool, foreground: bool) -> bool {
    release && !foreground
}

/// `$XDG_CACHE_HOME/typocraft/typocraft.log`, sinon sous `~/.cache`.
/// Un `XDG_CACHE_HOME` vide ou relatif est ignoré.
pub fn log_path(cache_home: Option<PathBuf>, home: Option<PathBuf>) -> Option<PathBuf> {
    cache_home
        .filter(|p| p.is_absolute())
        .or_else(|| home.map(|h| h.join(".cache")))
        .map(|c| c.join("typocraft").join("typocraft.log"))
}

fn open_log(path: &Path) -> Option<File> {
    fs::create_dir_all(path.parent()?).ok()?;
    if fs::metadata(path).is_ok_and(|m| m.len() > MAX_LOG_BYTES) {
        let _ = fs::rename(path, path.with_extension("log.1"));
    }
    OpenOptions::new().create(true).append(true).open(path).ok()
}

fn log_stdio(log: Option<&File>) -> Stdio {
    log.and_then(|f| f.try_clone().ok()).map_or_else(Stdio::null, Stdio::from)
}

/// `true` : une copie détachée est lancée, l'appelant doit sortir.
/// Si le lancement échoue, on reste au premier plan.
pub fn detach_if_needed() -> bool {
    let foreground = std::env::var_os("TYPOCRAFT_FOREGROUND").is_some_and(|v| v == "1");
    if !should_detach(!cfg!(debug_assertions), foreground) {
        return false;
    }
    let log = log_path(
        std::env::var_os("XDG_CACHE_HOME").map(PathBuf::from),
        std::env::var_os("HOME").map(PathBuf::from),
    )
    .and_then(|p| open_log(&p));
    let spawned = std::env::current_exe().and_then(|exe| {
        Command::new(exe)
            .args(std::env::args_os().skip(1))
            .env("TYPOCRAFT_FOREGROUND", "1")
            .stdin(Stdio::null())
            .stdout(log_stdio(log.as_ref()))
            .stderr(log_stdio(log.as_ref()))
            // Son propre process group : les signaux du terminal ne l'atteignent pas.
            .process_group(0)
            .spawn()
    });
    if let Err(e) = &spawned {
        eprintln!("Détachement impossible, lancement au premier plan : {e}");
    }
    spawned.is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detaches_only_in_release_without_foreground() {
        assert!(!should_detach(false, false));
        assert!(!should_detach(false, true));
        assert!(should_detach(true, false));
        assert!(!should_detach(true, true));
    }

    #[test]
    fn log_path_prefers_xdg_cache_home() {
        let home = Some(PathBuf::from("/home/u"));
        let fallback = Some(PathBuf::from("/home/u/.cache/typocraft/typocraft.log"));
        assert_eq!(
            log_path(Some(PathBuf::from("/xdg")), home.clone()),
            Some(PathBuf::from("/xdg/typocraft/typocraft.log"))
        );
        assert_eq!(log_path(None, home.clone()), fallback);
        assert_eq!(log_path(Some(PathBuf::new()), home), fallback);
        assert_eq!(log_path(None, None), None);
    }
}
