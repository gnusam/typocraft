//! 同目录写完再替换。先把字节写进临时文件并刷到磁盘，再替换目标。
//! 替换失败时原来的文件还在，不会留下被截断的半份。

use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

use crate::tr;

pub(crate) fn mkdir_error(dir: &Path, e: std::io::Error) -> String {
    tr!(
        fr: "Impossible de créer le dossier {} : {e}",
        en: "Cannot create the folder {}: {e}",
        es: "No se puede crear la carpeta {}: {e}";
        dir.display()
    )
}

pub(crate) fn write_error(path: &Path, e: std::io::Error) -> String {
    tr!(
        fr: "Échec de l’écriture de {} : {e}",
        en: "Could not write {}: {e}",
        es: "Error al escribir {}: {e}";
        path.display()
    )
}

/// 把 `bytes` 写到 `path`。写一半失败时，`path` 要么还是旧内容，要么已经是完整的新内容。
pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    atomic_write_mode(path, bytes, None)
}

/// Comme `atomic_write`. Avec `Some(mode)`, le temporaire reçoit ces droits avant
/// d'être écrit et un échec arrête tout : le `rename` ne publie jamais un fichier
/// aux droits incomplets. Sans effet hors unix.
pub fn atomic_write_mode(path: &Path, bytes: &[u8], mode: Option<u32>) -> Result<(), String> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    std::fs::create_dir_all(parent).map_err(|e| mkdir_error(parent, e))?;

    // Un nom par écriture : deux écritures simultanées du même fichier ne doivent
    // pas partager leur temporaire.
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    let mut tmp_name = path.file_name().unwrap_or_default().to_os_string();
    tmp_name.push(format!(".{}.{seq}.tmp", std::process::id()));
    let tmp = parent.join(&tmp_name);
    let write_tmp = (|| {
        let mut file = std::fs::File::create(&tmp)?;
        // 保留原文件的权限位：临时文件是新建的（默认 0644），rename 之后
        // 原文件的 mode 就没了——`chmod 600` 的笔记保存一次就变成 644。
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if let Some(mode) = mode {
                file.set_permissions(std::fs::Permissions::from_mode(mode))?;
            } else if let Ok(meta) = std::fs::metadata(path) {
                // 设不上就算了（比如 exFAT 这种没有 mode 的文件系统）：内容已经写对了。
                let _ = file.set_permissions(meta.permissions());
            }
        }
        #[cfg(not(unix))]
        let _ = mode;
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok::<(), std::io::Error>(())
    })();
    if let Err(e) = write_tmp {
        let _ = std::fs::remove_file(&tmp);
        return Err(write_error(&tmp, e));
    }
    if let Err(e) = replace_file(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(write_error(path, e));
    }
    Ok(())
}

/// Sous Windows, un fichier qu'un autre remplacement (ou un antivirus) tient se refuse un
/// instant : accès refusé (5) ou violation de partage (32).
fn busy(err: &std::io::Error) -> bool {
    cfg!(windows) && matches!(err.raw_os_error(), Some(5 | 32))
}

fn replace_file(from: &Path, to: &Path) -> std::io::Result<()> {
    // 10 reprises, 275 ms au plus : 5 est aussi un vrai refus de droits, qui doit remonter vite.
    let mut wait = 0;
    loop {
        match replace_once(from, to) {
            Err(err) if wait < 50 && busy(&err) => {
                wait += 5;
                std::thread::sleep(std::time::Duration::from_millis(wait));
            }
            done => return done,
        }
    }
}

fn replace_once(from: &Path, to: &Path) -> std::io::Result<()> {
    match std::fs::rename(from, to) {
        Ok(()) => Ok(()),
        Err(err) => {
            if !to.exists() {
                return Err(err);
            }
            move_replace(from, to)
        }
    }
}

#[cfg(windows)]
fn move_replace(from: &Path, to: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    const MOVEFILE_REPLACE_EXISTING: u32 = 0x1;
    const MOVEFILE_WRITE_THROUGH: u32 = 0x8;
    #[link(name = "kernel32")]
    extern "system" {
        fn MoveFileExW(existing: *const u16, new: *const u16, flags: u32) -> i32;
    }
    fn wide(path: &Path) -> Vec<u16> {
        path.as_os_str().encode_wide().chain(std::iter::once(0)).collect()
    }
    let from_w = wide(from);
    let to_w = wide(to);
    let ok = unsafe {
        MoveFileExW(
            from_w.as_ptr(),
            to_w.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if ok == 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(not(windows))]
fn move_replace(from: &Path, to: &Path) -> std::io::Result<()> {
    // 目标已存在时 Unix 的 rename 会直接替换。走到这里说明第一次 rename 失败了。
    std::fs::rename(from, to)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::path::PathBuf;

    /// 每个测试一个独立临时目录（进程号 + 测试名），跑完删掉。
    fn tmp_dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("md_editor_atomic_{name}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn 原子写保留原文件权限位() {
        let d = tmp_dir("perm");
        let path = d.join("a.md");
        std::fs::write(&path, b"old").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();

        atomic_write(&path, b"new").unwrap();

        assert_eq!(std::fs::read(&path).unwrap(), b"new", "内容没写对");
        let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "保存一次把权限位改了（600 → {:o}）", mode);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn ecritures_simultanees_du_meme_fichier() {
        let d = tmp_dir("concurrent");
        let path = d.join("meta.json");
        let contents: Vec<Vec<u8>> = (1..=8u8).map(|i| vec![b'0' + i; usize::from(i) * 512]).collect();

        std::thread::scope(|s| {
            for bytes in &contents {
                let path = &path;
                s.spawn(move || {
                    for _ in 0..50 {
                        atomic_write(path, bytes).unwrap();
                    }
                });
            }
        });

        assert!(contents.contains(&std::fs::read(&path).unwrap()), "contenu mélangé");
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 1, "temporaire oublié");
        let _ = std::fs::remove_dir_all(&d);
    }
}
