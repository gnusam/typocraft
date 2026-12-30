//! 打开文件 → 建块索引 → **按需**渲染块。
//!
//! M1 的前提：打开时不能把整篇渲染出来（实测 2.6 MB 全量渲染要 79.6 ms Rust
//! + 523 ms 首次布局），所以这里只做「读文件 + 建块索引」，块 HTML 由前端
//! 按视口范围来取。
//!
//! M2 起这里多了一件事：文档要能被编辑，所以持有的是 `Editor`
//! （源码 + 块索引 + 撤销栈），不是只读的 `Document`。

use std::io::ErrorKind;
use std::path::Path;
use std::time::{Duration, SystemTime};

use serde::Serialize;

use super::atomic::atomic_write;
use crate::doc::blocks::BlockMeta;
use crate::doc::edit::{EditOut, Editor};
use crate::tr;

fn read_error(path: &str, e: std::io::Error) -> String {
    tr!(
        fr: "Échec de la lecture de {path} : {e}",
        en: "Could not read {path}: {e}",
        es: "Error al leer {path}: {e}"
    )
}

fn utf8_error(path: &str) -> String {
    tr!(
        fr: "{path} n’est pas en UTF-8 valide",
        en: "{path} is not valid UTF-8",
        es: "{path} no es UTF-8 válido"
    )
}

fn path_error(detail: impl std::fmt::Display) -> String {
    tr!(
        fr: "Chemin invalide : {detail}",
        en: "Invalid path: {detail}",
        es: "Ruta no válida: {detail}"
    )
}

/// 块类型编码搬到 `doc::blocks::kind` 了，这里转出一下保持调用点不变。
pub use crate::doc::blocks::kind;

/// 打开后的文档概览。
#[derive(Serialize)]
pub struct DocMeta {
    pub path: String,
    pub byte_len: u64,
    pub block_count: u32,
    pub blocks: Vec<BlockMeta>,
}

/// Un fichier modifié depuis moins longtemps est peut-être en cours d'écriture.
const SETTLE: Duration = Duration::from_millis(200);

/// État du fichier sur le disque par rapport au dernier alignement.
#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum DiskState {
    Same,
    Changed,
    Missing,
}

/// 上次和磁盘对齐时的版本。保存前用它判断文件有没有被别人改过。
struct DiskStamp {
    mtime: Option<SystemTime>,
    len: u64,
    fp: u64,
}

/// 已打开的文档：源码 + 块索引 + 撤销栈。
pub struct DocSession {
    pub path: String,
    pub editor: Editor,
    /// `None`：这份文档还没和磁盘上的文件对齐过（新建、还没另存为）。
    stamp: Option<DiskStamp>,
}

impl DocSession {
    pub fn open(path: &str) -> Result<Self, String> {
        let path = canonical_key(path)?;
        let bytes = std::fs::read(&path).map_err(|e| read_error(&path, e))?;
        let text = String::from_utf8(bytes.clone()).map_err(|_| utf8_error(&path))?;
        let mtime = std::fs::metadata(&path).and_then(|m| m.modified()).ok();
        Ok(Self {
            path,
            editor: Editor::new(&text),
            stamp: Some(DiskStamp::from_bytes(&bytes, mtime)),
        })
    }

    /// **新建的空文档**（还没存过盘，路径为空）。
    ///
    /// 存盘走 `save_as`（另存为）——没有路径就没法"原样写回"。
    pub fn empty() -> Self {
        Self {
            path: String::new(),
            editor: Editor::new(""),
            stamp: None,
        }
    }

    /// 文档标题（文件名；没存过盘就是"未命名"）。
    pub fn title(&self) -> String {
        if self.path.is_empty() {
            return tr!(fr: "Sans titre", en: "Untitled", es: "Sin título");
        }
        std::path::Path::new(&self.path)
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| self.path.clone())
    }

    /// 块元数据（前端算高度用）。
    pub fn meta(&self) -> DocMeta {
        DocMeta {
            path: self.path.clone(),
            byte_len: self.editor.doc.len() as u64,
            block_count: self.editor.rows.len() as u32,
            blocks: self.editor.meta_all(),
        }
    }

    /// 渲染 `[from, from + count)` 区间的块。
    pub fn blocks_html(&self, from: usize, count: usize) -> Vec<String> {
        self.editor.blocks_html(from, count)
    }

    /// **原样写回磁盘**（Model B：磁盘上的字节就是内存里这段文本）。
    ///
    /// 不做任何行尾转换、不重排格式 → 没改过的文件写回去后 `git diff` 为空。
    /// 磁盘上的版本和打开时（或上次保存时）对不上，就拒绝覆盖。
    pub fn save(&mut self) -> Result<(), String> {
        if self.path.is_empty() {
            return Err(tr!(
                fr: "Aucun chemin d’enregistrement",
                en: "No path to save to",
                es: "No hay ninguna ruta donde guardar"
            ));
        }
        self.ensure_disk_current()?;
        let bytes = self.editor.doc.text().as_bytes();
        atomic_write(Path::new(&self.path), bytes)?;
        let mtime = std::fs::metadata(&self.path).and_then(|m| m.modified()).ok();
        self.stamp = Some(DiskStamp::from_bytes(bytes, mtime));
        Ok(())
    }

    /// 另存为：写到新路径，并把当前文档的归属路径换过去。
    pub fn save_as(&mut self, path: &str) -> Result<(), String> {
        let path = canonical_key(path)?;
        let bytes = self.editor.doc.text().as_bytes();
        atomic_write(Path::new(&path), bytes)?;
        let mtime = std::fs::metadata(&path).and_then(|m| m.modified()).ok();
        self.path = path;
        self.stamp = Some(DiskStamp::from_bytes(bytes, mtime));
        Ok(())
    }

    /// Le disque a-t-il changé depuis le dernier alignement ? Appelé en boucle : le
    /// contenu n'est relu que si la mtime ou la taille ont bougé.
    pub fn check_disk(&mut self, now: SystemTime) -> DiskState {
        let Some(stamp) = &mut self.stamp else {
            return DiskState::Same;
        };
        // Une erreur autre que l'absence (droits, partage réseau) se revoit au tour suivant.
        let unreadable = |e: std::io::Error| match e.kind() {
            ErrorKind::NotFound => DiskState::Missing,
            _ => DiskState::Same,
        };
        let meta = match std::fs::metadata(&self.path) {
            Ok(meta) => meta,
            Err(e) => return unreadable(e),
        };
        let mtime = meta.modified().ok();
        if stamp.mtime == mtime && stamp.len == meta.len() {
            return DiskState::Same;
        }
        // Une mtime dans le futur (horloge d'un serveur de fichiers) ne compte pas comme récente.
        if mtime.is_some_and(|m| now.duration_since(m).is_ok_and(|age| age < SETTLE)) {
            return DiskState::Same;
        }
        let disk = match std::fs::read(&self.path) {
            Ok(disk) => disk,
            Err(e) => return unreadable(e),
        };
        if stamp.matches(&disk) {
            stamp.mtime = mtime;
            return DiskState::Same;
        }
        DiskState::Changed
    }

    /// Le texte courant est-il celui du dernier alignement avec le disque ?
    pub fn is_clean(&self) -> bool {
        self.stamp
            .as_ref()
            .is_some_and(|s| s.matches(self.editor.doc.text().as_bytes()))
    }

    /// Recharge le fichier en n'appliquant que la partie qui diffère. Sans `force`,
    /// des modifications locales font refuser (`local-changes`). `None` : texte identique.
    pub fn reload(&mut self, force: bool) -> Result<Option<EditOut>, String> {
        let (bytes, mtime) = self.read_disk()?;
        let new = std::str::from_utf8(&bytes).map_err(|_| utf8_error(&self.path))?;
        if !force && !self.is_clean() {
            return Err("local-changes".to_string());
        }
        let old = self.editor.doc.text();
        let out = if old == new {
            None
        } else {
            let (start, old_end, new_end) = diff_span(old, new);
            Some(self.editor.replace_raw(start, old_end, &new[start..new_end]))
        };
        self.stamp = Some(DiskStamp::from_bytes(&bytes, mtime));
        Ok(out)
    }

    /// Prend acte de la version du disque sans toucher au texte : le prochain
    /// enregistrement l'écrasera.
    pub fn keep_local(&mut self) -> Result<(), String> {
        let (bytes, mtime) = self.read_disk()?;
        self.stamp = Some(DiskStamp::from_bytes(&bytes, mtime));
        Ok(())
    }

    /// La mtime est lue avant le contenu : une écriture entre les deux sera revue.
    fn read_disk(&self) -> Result<(Vec<u8>, Option<SystemTime>), String> {
        let mtime = std::fs::metadata(&self.path).and_then(|m| m.modified()).ok();
        let bytes = std::fs::read(&self.path).map_err(|e| read_error(&self.path, e))?;
        Ok((bytes, mtime))
    }

    /// 文件还在，并且内容和上次对齐时一致（只改了修改时间也算一致）。
    fn ensure_disk_current(&self) -> Result<(), String> {
        let path = Path::new(&self.path);
        let Some(stamp) = &self.stamp else {
            return Ok(());
        };
        if !path.exists() {
            return Err(tr!(
                fr: "Le fichier n’existe plus sur le disque, rien n’a été écrasé. Utilisez Enregistrer sous.",
                en: "The file no longer exists on disk, nothing was overwritten. Use Save as.",
                es: "El archivo ya no existe en el disco, no se ha sobrescrito nada. Usar Guardar como."
            ));
        }
        let meta = std::fs::metadata(path).map_err(|e| read_error(&self.path, e))?;
        let mtime = meta.modified().ok();
        if stamp.mtime == mtime && stamp.len == meta.len() {
            return Ok(());
        }
        let disk = std::fs::read(path).map_err(|e| read_error(&self.path, e))?;
        if stamp.matches(&disk) {
            return Ok(());
        }
        // Le préfixe `disk-changed:` est lu par le front : il ne se traduit pas.
        Err(tr!(
            fr: "disk-changed: Le fichier a été modifié par un autre programme, rien n’a été écrasé. Utilisez Enregistrer sous.",
            en: "disk-changed: The file was changed by another program, nothing was overwritten. Use Save as.",
            es: "disk-changed: Otro programa ha modificado el archivo, no se ha sobrescrito nada. Usar Guardar como."
        ))
    }
}

impl DiskStamp {
    fn from_bytes(bytes: &[u8], mtime: Option<SystemTime>) -> Self {
        Self {
            mtime,
            len: bytes.len() as u64,
            fp: fingerprint(bytes),
        }
    }

    /// Même contenu (la mtime ne compte pas).
    fn matches(&self, bytes: &[u8]) -> bool {
        bytes.len() as u64 == self.len && fingerprint(bytes) == self.fp
    }
}

/// Plage qui diffère entre deux textes, hors préfixe et suffixe communs, en octets :
/// `(début, fin dans old, fin dans new)`, toujours sur des frontières de caractères.
fn diff_span(old: &str, new: &str) -> (usize, usize, usize) {
    let (a, b) = (old.as_bytes(), new.as_bytes());
    let mut start = a.iter().zip(b).take_while(|(x, y)| x == y).count();
    while !old.is_char_boundary(start) || !new.is_char_boundary(start) {
        start -= 1;
    }
    let mut tail = a[start..]
        .iter()
        .rev()
        .zip(b[start..].iter().rev())
        .take_while(|(x, y)| x == y)
        .count();
    while !old.is_char_boundary(a.len() - tail) || !new.is_char_boundary(b.len() - tail) {
        tail -= 1;
    }
    (start, a.len() - tail, b.len() - tail)
}

/// 把路径收成稳定的绝对路径，用来判断两个标签是不是同一份文件。
pub fn canonical_key(path: &str) -> Result<String, String> {
    let path = Path::new(path);
    let resolved = if path.exists() {
        std::fs::canonicalize(path).map_err(path_error)?
    } else {
        let name = path
            .file_name()
            .ok_or_else(|| path_error(path.display()))?;
        let parent = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        let parent = std::fs::canonicalize(parent).map_err(path_error)?;
        parent.join(name)
    };
    Ok(strip_verbatim(&resolved))
}

fn strip_verbatim(path: &Path) -> String {
    let s = path.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        return rest.to_string();
    }
    s.into_owned()
}

fn fingerprint(bytes: &[u8]) -> u64 {
    let mut hash = 0xcbf29ce484222325u64;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash ^ (bytes.len() as u64)
}

/// 从命令行参数里挑出真实存在的文件路径。
///
/// Windows/Linux 双击 .md 打开本应用时，路径就在 argv 里（M0.10）。
///
/// Les chemins relatifs se résolvent contre le `cwd` de l'appelant, qui n'est pas
/// celui du processus quand une seconde instance passe la main à la première.
pub fn paths_in_args(args: &[String], cwd: &Path) -> Vec<String> {
    args.iter()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .map(|a| cwd.join(a))
        .filter(|p| p.is_file())
        .map(|p| p.to_string_lossy().into_owned())
        .collect()
}

/// Premier dossier passé en argument : celui de la bibliothèque.
pub fn dir_in_args(args: &[String], cwd: &Path) -> Option<String> {
    args.iter()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .map(|a| cwd.join(a))
        .find(|p| p.is_dir())
        .and_then(|p| canonical_key(&p.to_string_lossy()).ok())
}

/// Dossier de la bibliothèque sans document : le cwd du lancement, sauf s'il n'a rien d'un
/// dossier de travail (racine du système, dossier de l'exécutable, sous `%SystemRoot%`) ;
/// alors le home ; à défaut vide.
pub fn pick_launch_dir(cwd: &Path, exe_dir: Option<&Path>, home: Option<&Path>) -> String {
    let key = |dir: &Path| {
        if dir.is_dir() {
            canonical_key(&dir.to_string_lossy()).ok()
        } else {
            None
        }
    };
    let exe = exe_dir.and_then(key);
    let cwd = key(cwd).filter(|c| {
        let path = Path::new(c);
        // Un raccourci Windows lance souvent dans `System32` ou le dossier d'installation.
        #[cfg(windows)]
        let system = std::env::var_os("SystemRoot")
            .and_then(|s| key(Path::new(&s)))
            .is_some_and(|s| path.starts_with(s));
        #[cfg(not(windows))]
        let system = false;
        path.parent().is_some() && exe.as_ref() != Some(c) && !system
    });
    cwd.or_else(|| home.and_then(key)).unwrap_or_default()
}

/// `pick_launch_dir` avec l'exécutable courant et le home de l'utilisateur.
pub fn launch_dir(cwd: &Path) -> String {
    let exe = std::env::current_exe().ok();
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(std::path::PathBuf::from);
    pick_launch_dir(cwd, exe.as_deref().and_then(Path::parent), home.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 打开后能按需渲染指定区间的块() {
        let p = std::env::temp_dir().join("md_editor_files_test.md");
        std::fs::write(&p, "# 标题\n\n正文 **粗体**\n\n- 项一\n- 项二\n").unwrap();
        let s = DocSession::open(p.to_str().unwrap()).unwrap();
        let meta = s.meta();
        // 三个块，每个后面一个空行 row
        assert_eq!(meta.block_count, 6);
        assert_eq!(meta.blocks[0].kind, kind::H1);
        assert_eq!(meta.blocks[1].kind, kind::BLANK);
        assert_eq!(meta.blocks[2].kind, kind::PARAGRAPH);
        assert_eq!(meta.blocks[4].kind, kind::LIST);
        assert_eq!(meta.blocks[2].lines, 1);
        assert!(meta.blocks[2].chars > 0);
        // 块的全局 UTF-16 起点：段落在 "# 标题\n\n" 之后
        assert_eq!(meta.blocks[0].u16_start, 0);
        assert_eq!(meta.blocks[2].u16_start, "# 标题\n\n".chars().count() as u32);

        // 按需渲染：只取段落
        let htmls = s.blocks_html(2, 1);
        assert_eq!(htmls.len(), 1);
        assert!(htmls[0].contains("data-src="));
        assert!(htmls[0].contains("粗体"));

        // 越界要夹住，不能 panic
        assert_eq!(s.blocks_html(99, 5).len(), 0);
        assert_eq!(s.blocks_html(5, 99).len(), 1);
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn 读不存在的文件报错而不是崩() {
        assert!(DocSession::open("definitely-not-here-12345.md").is_err());
    }

    /// M0.6：保存是**原样写回**——没改过的文件写回去后字节一模一样。
    #[test]
    fn 保存是原样写回() {
        let p = std::env::temp_dir().join("md_editor_save_test.md");
        let orig = "# 标题\r\n\r\n正文 **粗体**\r\n";
        std::fs::write(&p, orig).unwrap();
        let mut s = DocSession::open(p.to_str().unwrap()).unwrap();

        // 没改过 → 写回去字节不变
        s.save().unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), orig.as_bytes(), "未改动却写坏了文件");

        // 改一个字 → 写回去只有那一处变了（行尾仍是 CRLF）
        // 注意：`edit` 收的是**全局 UTF-16** 偏移，不是字节偏移（"标题"是中文，两者不等）。
        let at = orig.find("正文").unwrap();
        let u16 = s.editor.doc.byte_to_utf16(at) as u32;
        s.editor.edit(u16, u16, "新");
        s.save().unwrap();
        let after = std::fs::read_to_string(&p).unwrap();
        assert!(after.starts_with("# 标题\r\n\r\n新正文"), "写回内容不对：{after:?}");
        assert!(after.contains("\r\n"), "行尾风格被改了：{after:?}");

        // 另存为：内容写到新路径，归属路径换过去
        let p2 = std::env::temp_dir().join("md_editor_save_test2.md");
        s.save_as(p2.to_str().unwrap()).unwrap();
        assert_eq!(s.path, canonical_key(p2.to_str().unwrap()).unwrap());
        assert_eq!(std::fs::read_to_string(&p2).unwrap(), after);

        // 别人改过盘 → 拒绝覆盖，磁盘上仍是那份改动
        std::fs::write(&p2, "外部修改\n").unwrap();
        let err = s.save().unwrap_err();
        assert!(err.starts_with("disk-changed: "), "{err}");
        assert_eq!(std::fs::read_to_string(&p2).unwrap(), "外部修改\n");

        let _ = std::fs::remove_file(&p);
        let _ = std::fs::remove_file(&p2);
    }

    /// Fichier temporaire propre au test, et sa session ouverte.
    fn ouvrir(nom: &str, texte: &str) -> (std::path::PathBuf, DocSession) {
        let p = std::env::temp_dir().join(format!("md_editor_reload_{}_{nom}.md", std::process::id()));
        std::fs::write(&p, texte).unwrap();
        let s = DocSession::open(p.to_str().unwrap()).unwrap();
        (p, s)
    }

    /// Assez tard pour que l'écriture qui vient d'avoir lieu ne soit plus « récente ».
    fn plus_tard() -> SystemTime {
        SystemTime::now() + Duration::from_secs(1)
    }

    fn dater(p: &Path, mtime: SystemTime) {
        std::fs::File::options().write(true).open(p).unwrap().set_modified(mtime).unwrap();
    }

    #[test]
    fn ajout_externe_recharge_seulement_la_fin() {
        let avant: String = (1..=10).map(|i| format!("Paragraphe {i} é\n\n")).collect();
        let (p, mut s) = ouvrir("ajout", &avant);
        let apres = format!("{avant}Ajout externe\n");
        std::fs::write(&p, &apres).unwrap();

        assert_eq!(s.check_disk(plus_tard()), DiskState::Changed);
        let out = s.reload(false).unwrap().unwrap();
        assert!(!out.full);
        assert_eq!((out.win_from, out.win_old_len, out.win_new_len), (20, 0, 1));
        assert_eq!(out.html.len(), 1);
        assert_eq!(out.block_count, 22);
        assert_eq!(s.editor.doc.text(), apres);
        assert!(s.is_clean());
        assert_eq!(s.check_disk(plus_tard()), DiskState::Same);

        s.editor.undo().unwrap();
        assert_eq!(s.editor.doc.text(), avant);
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn modification_au_milieu_garde_les_blocs_voisins() {
        let (p, mut s) = ouvrir("milieu", "# Titre\n\nun\n\ndeux é\n\ntrois\n\nquatre\n");
        // `é` et `è` partagent leur premier octet : le diff doit reculer à la frontière
        std::fs::write(&p, "# Titre\n\nun\n\ndeux è\n\nbis\n\ntrois\n\nquatre\n").unwrap();
        let out = s.reload(false).unwrap().unwrap();
        assert_eq!((out.win_from, out.win_old_len, out.win_new_len), (4, 1, 3));
        assert_eq!(s.editor.doc.text(), std::fs::read_to_string(&p).unwrap());
        assert_eq!(s.editor.blocks_html(0, 99).len(), 12);
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn modifications_locales_refusent_le_rechargement_non_force() {
        let (p, mut s) = ouvrir("local", "base\n");
        s.editor.edit(0, 0, "local ");
        std::fs::write(&p, "externe\n").unwrap();
        assert!(!s.is_clean());
        assert_eq!(s.reload(false).unwrap_err(), "local-changes");
        assert_eq!(s.editor.doc.text(), "local base\n");
        assert!(s.reload(true).unwrap().is_some());
        assert_eq!(s.editor.doc.text(), "externe\n");
        assert!(s.is_clean());
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn remplacement_par_renommage_detecte() {
        let (p, mut s) = ouvrir("renommage", "avant\n");
        let tmp = p.with_extension("tmp");
        std::fs::write(&tmp, "après\n").unwrap();
        std::fs::rename(&tmp, &p).unwrap();
        assert_eq!(s.check_disk(plus_tard()), DiskState::Changed);
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn meme_contenu_ou_mtime_seule_ne_changent_rien() {
        let (p, mut s) = ouvrir("identique", "contenu\n");
        std::fs::write(&p, "contenu\n").unwrap();
        assert_eq!(s.check_disk(plus_tard()), DiskState::Same);
        dater(&p, SystemTime::now() - Duration::from_secs(60));
        assert_eq!(s.check_disk(plus_tard()), DiskState::Same);
        assert!(s.reload(false).unwrap().is_none());
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn ecriture_trop_recente_revue_au_tour_suivant() {
        let (p, mut s) = ouvrir("recent", "avant\n");
        std::fs::write(&p, "après, en cours\n").unwrap();
        let now = SystemTime::now();
        dater(&p, now - Duration::from_millis(50));
        assert_eq!(s.check_disk(now), DiskState::Same);
        assert_eq!(s.check_disk(now + Duration::from_secs(1)), DiskState::Changed);
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn passage_de_crlf_a_lf() {
        let (p, mut s) = ouvrir("eol", "un\r\n\r\ndeux\r\n");
        std::fs::write(&p, "un\n\ndeux\n").unwrap();
        s.reload(false).unwrap().unwrap();
        assert_eq!(s.editor.doc.text().as_bytes(), std::fs::read(&p).unwrap());
        s.editor.edit(2, 2, "\n");
        assert!(!s.editor.doc.text().contains('\r'));
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn fichier_supprime_ou_illisible() {
        let (p, mut s) = ouvrir("absent", "texte\n");
        std::fs::write(&p, [0xff, 0xfe]).unwrap();
        assert!(s.reload(true).unwrap_err().contains("UTF-8"));
        assert_eq!(s.editor.doc.text(), "texte\n");
        std::fs::remove_file(&p).unwrap();
        assert_eq!(s.check_disk(plus_tard()), DiskState::Missing);
        assert_eq!(DocSession::empty().check_disk(plus_tard()), DiskState::Same);
    }

    #[test]
    fn garder_le_texte_local_permet_d_enregistrer() {
        let (p, mut s) = ouvrir("garder", "base\n");
        s.editor.edit(0, 0, "local ");
        std::fs::write(&p, "externe\n").unwrap();
        assert!(s.save().is_err());
        s.keep_local().unwrap();
        assert_eq!(s.check_disk(plus_tard()), DiskState::Same);
        assert!(!s.is_clean());
        s.save().unwrap();
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "local base\n");
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn arguments_resolus_contre_le_cwd_de_l_appelant() {
        let root = std::env::temp_dir().join(format!("md_editor_args_{}", std::process::id()));
        let cwd = root.join("appelant");
        std::fs::create_dir_all(cwd.join("dossier")).unwrap();
        let a = cwd.join("argument_a.md");
        let b = root.join("argument_b.md");
        std::fs::write(&a, "a\n").unwrap();
        std::fs::write(&b, "b\n").unwrap();
        // une option et argv[0] restent écartés même s'ils désignent un fichier
        std::fs::write(cwd.join("--foo"), "x\n").unwrap();

        let args: Vec<String> = [
            a.to_str().unwrap(),
            "argument_a.md",
            "../argument_b.md",
            b.to_str().unwrap(),
            "absent.md",
            "dossier",
            "--foo",
        ]
        .map(String::from)
        .to_vec();
        let found = paths_in_args(&args, &cwd);
        let dir = canonical_key(cwd.join("dossier").to_str().unwrap()).unwrap();
        assert_eq!(dir_in_args(&args, &cwd), Some(dir));
        // argv[0] ne compte pas, et sans dossier la bibliothèque suit le document
        assert_eq!(dir_in_args(&args[..5], &cwd), None);

        assert!(found.iter().all(|p| Path::new(p).is_absolute()), "{found:?}");
        let found: Vec<_> = found.iter().map(|p| std::fs::canonicalize(p).unwrap()).collect();
        let a = std::fs::canonicalize(&a).unwrap();
        let b = std::fs::canonicalize(&b).unwrap();
        assert_eq!(found, vec![a, b.clone(), b]);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn launch_dossier_du_cwd_sinon_home() {
        let base = std::env::temp_dir().join(format!("md_editor_launch_{}", std::process::id()));
        let (projet, home, exe) = (base.join("projet"), base.join("home"), base.join("bin"));
        for dir in [&projet, &home, &exe] {
            std::fs::create_dir_all(dir).unwrap();
        }
        let k = |p: &Path| canonical_key(p.to_str().unwrap()).unwrap();
        let pick = |cwd: &Path, home: Option<&Path>| pick_launch_dir(cwd, Some(&exe), home);
        assert_eq!(pick(&projet, Some(&home)), k(&projet));
        // Même dossier par un autre chemin : la comparaison se fait sur les chemins canoniques.
        assert_eq!(pick(&exe.join("..").join("bin"), Some(&home)), k(&home));
        assert_eq!(pick(&exe, Some(&home)), k(&home));
        assert_eq!(pick(Path::new("/"), Some(&home)), k(&home));
        assert_eq!(pick(&base.join("absent"), Some(&home)), k(&home));
        // `current_dir` en échec donne un chemin vide.
        assert_eq!(pick(Path::new(""), Some(&home)), k(&home));
        assert_eq!(pick(Path::new("/"), None), "");
        assert_eq!(pick(Path::new("/"), Some(&base.join("absent"))), "");
        assert_eq!(pick_launch_dir(&exe, None, None), k(&exe));
        let _ = std::fs::remove_dir_all(&base);
    }
}
