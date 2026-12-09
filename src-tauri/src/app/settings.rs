//! 应用级设置的持久化：读写磁盘上的 `settings.json`。
//!
//! 读不到 / 读坏了都不许崩——一律回退默认值（老版本的配置文件缺字段也能读）。

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use super::atomic::{atomic_write, mkdir_error};
use super::i18n::Lang;
use super::secrets;
use crate::tr;

use serde::Serialize;
use tauri::ipc::{IpcResponse, InvokeResponseBody};

/// 应用级设置。
///
/// Default **手写**（见下面的 impl）：派生 Default 会造出空主题（非法值）。
#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct Settings {
    /// "light" | "dark" | "auto"
    #[serde(default)]
    pub theme: String,
    /// 正文字号（px），0 表示用默认
    #[serde(default)]
    pub font_size: f32,
    /// 图片存放子目录（相对文档目录），空 = 默认 `<文档名>.assets`
    #[serde(default)]
    pub image_folder: String,
    /// 自动保存间隔（秒），0 = 关闭
    #[serde(default)]
    pub autosave_secs: u32,
    /// S3 预签名服务配置（**本地绝不存 AWS 密钥**，只存服务端点与桶名）
    #[serde(default)]
    pub s3: S3Config,
    /// 本地版本历史 / S3 同步配置
    #[serde(default)]
    pub sync: SyncConfig,
    /// 每个文件保留的历史版本数（1..=1000）
    #[serde(default)]
    pub history_limit: u32,
    /// 历史版本保留天数；0 = 不限
    #[serde(default)]
    pub history_days: u32,
    /// 最近打开的文件（最多 20 条，新的在前）
    #[serde(default)]
    pub recent: Vec<String>,
    /// 笔记库目录。空 = 还没选。标签和星标不写进这个目录里的文件。
    #[serde(default)]
    pub notes_root: String,
    /// Langue de l'interface : "fr", "en", "es", ou "" pour suivre le système.
    #[serde(default)]
    pub language: String,
    /// Mise à jour automatique (Linux : binaire installé ; relu à chaque contrôle).
    #[serde(default = "default_auto_update")]
    pub auto_update: bool,
}

/// Vrai pour un `settings.json` existant qui n'a pas encore le champ.
fn default_auto_update() -> bool {
    true
}

/// Default 手写而不是 derive：主题的合法值只有 light/dark/auto，
/// `String::default()` 给的是空串，派生 Default 会造出一个非法主题。
impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: "light".to_string(),
            font_size: 0.0,
            image_folder: String::new(),
            autosave_secs: 0,
            s3: S3Config::default(),
            sync: SyncConfig::default(),
            history_limit: 100,
            history_days: 90,
            recent: Vec::new(),
            notes_root: String::new(),
            language: String::new(),
            auto_update: default_auto_update(),
        }
    }
}

/// S3 配置：只指向一个"预签名服务"，应用自己不发签名请求。
#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, Default)]
pub struct S3Config {
    /// 预签名服务地址，如 "https://api.example.com/presign"
    #[serde(default)]
    pub endpoint: String,
    #[serde(default)]
    pub bucket: String,
    #[serde(default)]
    pub region: String,
    /// 上传后公开访问 URL 的前缀，如 "https://cdn.example.com"
    #[serde(default)]
    pub public_base: String,
}

/// 直接连 S3 兼容存储的同步配置。
///
/// 图片上传走的是"预签名服务"，这里则是同步用的 S3 API 凭证；
/// 两套配置互不复用，避免把图片上传服务误当文件同步后端。
#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, Default)]
pub struct SyncConfig {
    #[serde(default)]
    pub enabled: bool,
    /// 保存成功后自动同步当前文件
    #[serde(default)]
    pub auto: bool,
    /// S3 API 地址，如 https://s3.us-east-1.amazonaws.com 或 MinIO 地址
    #[serde(default)]
    pub endpoint: String,
    #[serde(default)]
    pub bucket: String,
    #[serde(default)]
    pub region: String,
    /// 远端对象前缀，空 = 根
    #[serde(default)]
    pub prefix: String,
    /// 本地同步根目录；只允许这个目录下的文件同步
    #[serde(default)]
    pub root: String,
    #[serde(default)]
    pub access_key: String,
    #[serde(default)]
    pub secret_key: String,
    /// 是否已有密钥（可能已在系统钥匙串里，前端只看到这个标记）
    #[serde(default)]
    pub has_secret: bool,
}

/// Profil d'instance (`TYPOCRAFT_PROFILE`), qui isole une instance de test de
/// l'instance installée. Lu une seule fois ; `dev` d'office en debug.
pub fn profile() -> Option<&'static str> {
    static PROFILE: OnceLock<Option<String>> = OnceLock::new();
    PROFILE
        .get_or_init(|| {
            let raw = std::env::var_os("TYPOCRAFT_PROFILE").map(|v| v.to_string_lossy().into_owned());
            if let Some(v) = raw.as_deref().filter(|v| !is_valid_profile(v)) {
                eprintln!("TYPOCRAFT_PROFILE ignoré, attendu [a-z0-9-]{{1,32}} : {v:?}");
            }
            resolve_profile(raw.as_deref(), cfg!(debug_assertions))
        })
        .as_deref()
}

fn is_valid_profile(name: &str) -> bool {
    (1..=32).contains(&name.len())
        && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// Valeur absente ou invalide : le profil par défaut du build.
fn resolve_profile(raw: Option<&str>, debug: bool) -> Option<String> {
    raw.filter(|v| is_valid_profile(v))
        .or(debug.then_some("dev"))
        .map(str::to_string)
}

fn config_dir_name(profile: Option<&str>) -> String {
    let base = if cfg!(windows) { "MarkEditor" } else { "markeditor" };
    match profile {
        Some(p) => format!("{base}-{p}"),
        None => base.to_string(),
    }
}

/// 设置文件的存放位置（Windows: %APPDATA%/MarkEditor/settings.json；
/// 其他平台用 $HOME/.config/markeditor/settings.json）。
pub fn settings_path() -> PathBuf {
    let dir = config_dir_name(profile());
    let base = if cfg!(windows) {
        std::env::var_os("APPDATA").map(PathBuf::from)
    } else {
        std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config"))
    };
    match base {
        Some(base) => base.join(dir).join("settings.json"),
        None => PathBuf::from(dir).join("settings.json"),
    }
}

/// 读设置；文件不存在 / 读失败 / JSON 损坏 → 返回**默认值**（不能崩）。
pub fn load_settings() -> Settings {
    let mut s = load_settings_from(&settings_path());
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    {
        // 老版本把 secret 写在文件里：读到时迁移到系统钥匙串。
        if !s.sync.secret_key.is_empty() {
            let secret = s.sync.secret_key.clone();
            if secrets::set_secret(&secret).is_ok() {
                s.sync.secret_key.clear();
            }
        }
        if let Ok(Some(_)) = secrets::get_secret() {
            s.sync.secret_key.clear();
            s.sync.has_secret = true;
        } else {
            s.sync.has_secret = !s.sync.secret_key.is_empty();
        }
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        s.sync.has_secret = !s.sync.secret_key.is_empty();
    }
    s
}

/// 读设置（指定路径版，测试和"读另一个文件"用）。
pub(crate) fn load_settings_from(path: &Path) -> Settings {
    let mut s = match std::fs::read_to_string(path) {
        Ok(text) => from_json::<Settings>(&text).unwrap_or_default(),
        Err(_) => Settings::default(),
    };
    s.sanitize();
    s
}

/// Réglage `language` seul, pour la résolution de la langue. Sans passer par
/// `load_settings` : un message traduit pendant cette lecture (JSON illisible)
/// rappellerait `lang()` en cours d'initialisation.
pub(crate) fn stored_language() -> String {
    std::fs::read_to_string(settings_path())
        .ok()
        .and_then(|text| InvokeResponseBody::Json(text).deserialize::<Settings>().ok())
        .map(|s| s.language)
        .unwrap_or_default()
}

/// 写设置（原子写：先写临时文件再改名，避免写一半断电损坏文件）。
pub fn save_settings(s: &Settings) -> Result<(), String> {
    let mut clean = s.clone();
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    {
        let mut stored = false;
        if !s.sync.secret_key.is_empty() {
            if secrets::set_secret(&s.sync.secret_key).is_ok() {
                stored = true;
            }
        }
        if stored || secrets::has_secret() {
            clean.sync.secret_key.clear();
            clean.sync.has_secret = true;
        } else {
            clean.sync.has_secret = !clean.sync.secret_key.is_empty();
        }
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        clean.sync.has_secret = !clean.sync.secret_key.is_empty();
    }
    save_settings_to(&settings_path(), &clean)
}

/// 写设置（指定路径版，测试用）。
pub(crate) fn save_settings_to(path: &Path, s: &Settings) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        if !dir.as_os_str().is_empty() {
            std::fs::create_dir_all(dir).map_err(|e| mkdir_error(dir, e))?;
        }
    }
    let json = to_json(s)?;
    atomic_write(path, json.as_bytes())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

impl Settings {
    /// 清洗读到的值：非法主题回退 light，字号超出 12..=48 回退 0，
    /// 自动保存上限 3600 秒，最近文件最多 20 条。
    fn sanitize(&mut self) {
        if !matches!(self.theme.as_str(), "light" | "dark" | "auto") {
            self.theme = "light".to_string();
        }
        if !(12.0..=48.0).contains(&self.font_size) {
            self.font_size = 0.0;
        }
        if self.autosave_secs > 3600 {
            self.autosave_secs = 3600;
        }
        self.sync.endpoint = self.sync.endpoint.trim().to_string();
        self.sync.bucket = self.sync.bucket.trim().to_string();
        self.sync.region = self.sync.region.trim().to_string();
        self.sync.prefix = self.sync.prefix.trim().trim_matches('/').to_string();
        self.sync.root = self.sync.root.trim().to_string();
        self.sync.access_key = self.sync.access_key.trim().to_string();
        if self.history_limit == 0 || self.history_limit > 1000 {
            self.history_limit = 100;
        }
        if self.history_days > 3650 {
            self.history_days = 3650;
        }
        self.recent.truncate(20);
        if Lang::from_code(&self.language).is_none() {
            self.language.clear();
        }
    }
}

/// JSON 序列化走 `tauri::ipc` 的公开 API：serde_json 只是 tauri 的传递依赖，
/// 本 crate 没直接依赖它，而 Cargo.toml 不在本模块的改动范围内。
fn to_json<T: Serialize>(v: &T) -> Result<String, String> {
    match v.body() {
        Ok(InvokeResponseBody::Json(text)) => Ok(text),
        Ok(InvokeResponseBody::Raw(_)) => Err(tr!(
            fr: "Échec de la sérialisation des réglages",
            en: "Could not serialize the settings",
            es: "Error al serializar los ajustes"
        )),
        Err(e) => Err(tr!(
            fr: "Échec de la sérialisation des réglages : {e}",
            en: "Could not serialize the settings: {e}",
            es: "Error al serializar los ajustes: {e}"
        )),
    }
}

/// JSON 反序列化同理，走 `InvokeResponseBody::deserialize`。
fn from_json<T: serde::de::DeserializeOwned>(text: &str) -> Result<T, String> {
    InvokeResponseBody::Json(text.to_string())
        .deserialize::<T>()
        .map_err(|e| {
            tr!(
                fr: "Échec de la lecture des réglages : {e}",
                en: "Could not read the settings: {e}",
                es: "Error al leer los ajustes: {e}"
            )
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 测试专用路径（**不碰**用户真实的 %APPDATA% 目录）。
    fn tmp_settings_path(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("md_editor_settings_{name}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("settings.json")
    }

    #[test]
    fn 存取往返一致() {
        let p = tmp_settings_path("roundtrip");
        let mut s = Settings::default();
        s.theme = "dark".to_string();
        s.font_size = 16.0;
        s.image_folder = "img".to_string();
        s.autosave_secs = 30;
        s.s3.endpoint = "https://api.example.com/presign".to_string();
        s.s3.bucket = "b".to_string();
        s.s3.region = "cn-east-1".to_string();
        s.s3.public_base = "https://cdn.example.com".to_string();
        s.recent = vec!["a.md".to_string(), "b.md".to_string()];

        save_settings_to(&p, &s).unwrap();
        let back = load_settings_from(&p);

        assert_eq!(back.theme, s.theme);
        assert_eq!(back.font_size, s.font_size);
        assert_eq!(back.image_folder, s.image_folder);
        assert_eq!(back.autosave_secs, s.autosave_secs);
        assert_eq!(back.s3.endpoint, s.s3.endpoint);
        assert_eq!(back.s3.bucket, s.s3.bucket);
        assert_eq!(back.s3.region, s.s3.region);
        assert_eq!(back.s3.public_base, s.s3.public_base);
        assert_eq!(back.recent, s.recent);

        let _ = std::fs::remove_dir_all(p.parent().unwrap());
    }

    #[test]
    fn 缺字段的老配置文件能读() {
        let p = tmp_settings_path("partial");
        std::fs::write(&p, r#"{"theme":"dark"}"#).unwrap();

        let s = load_settings_from(&p);
        assert_eq!(s.theme, "dark");
        // 其余字段取默认值
        assert_eq!(s.font_size, 0.0);
        assert_eq!(s.image_folder, "");
        assert_eq!(s.autosave_secs, 0);
        assert_eq!(s.s3.endpoint, "");
        assert!(s.recent.is_empty());

        let _ = std::fs::remove_dir_all(p.parent().unwrap());
    }

    #[test]
    fn 损坏的json回退默认值不崩() {
        let p = tmp_settings_path("broken");
        std::fs::write(&p, "{not json").unwrap();

        let s = load_settings_from(&p);
        assert_eq!(s.theme, "light");
        assert_eq!(s.font_size, 0.0);
        assert!(s.recent.is_empty());

        let _ = std::fs::remove_dir_all(p.parent().unwrap());
    }

    #[test]
    fn 文件不存在回退默认值不崩() {
        let p = tmp_settings_path("missing");
        let s = load_settings_from(&p);
        assert_eq!(s.theme, "light");
        assert_eq!(s.font_size, 0.0);
    }

    #[test]
    fn 越界的值被清洗() {
        let p = tmp_settings_path("sanitize");
        std::fs::write(&p, r#"{"theme":"rainbow","font_size":999,"autosave_secs":99999}"#).unwrap();

        let s = load_settings_from(&p);
        assert_eq!(s.theme, "light");
        assert_eq!(s.font_size, 0.0);
        assert_eq!(s.autosave_secs, 3600);

        let _ = std::fs::remove_dir_all(p.parent().unwrap());
    }

    #[test]
    fn 最近文件超过20条会被截断() {
        let p = tmp_settings_path("recent");
        let many: Vec<String> = (0..30).map(|i| format!("f{i}.md")).collect();
        let mut s = Settings::default();
        s.recent = many;
        save_settings_to(&p, &s).unwrap();

        let back = load_settings_from(&p);
        assert_eq!(back.recent.len(), 20);
        assert_eq!(back.recent[0], "f0.md");

        let _ = std::fs::remove_dir_all(p.parent().unwrap());
    }

    #[test]
    fn 设置文件路径以settings_json结尾() {
        assert!(settings_path().ends_with("settings.json"));
    }

    #[test]
    fn langue_absente_ou_inconnue_vaut_automatique() {
        let p = tmp_settings_path("language");
        for json in [r#"{"theme":"dark"}"#, r#"{"language":"de"}"#, r#"{"language":"FR"}"#] {
            std::fs::write(&p, json).unwrap();
            let s = load_settings_from(&p);
            assert_eq!(s.language, "", "{json}");
            save_settings_to(&p, &s).unwrap();
            assert!(std::fs::read_to_string(&p).unwrap().contains(r#""language":"""#));
        }
        for code in ["fr", "en", "es"] {
            std::fs::write(&p, format!(r#"{{"language":"{code}"}}"#)).unwrap();
            assert_eq!(load_settings_from(&p).language, code);
        }

        let _ = std::fs::remove_dir_all(p.parent().unwrap());
    }

    #[test]
    fn mise_a_jour_automatique_vraie_par_defaut() {
        let p = tmp_settings_path("auto_update");
        // Champ absent d'un settings.json existant.
        std::fs::write(&p, r#"{"theme":"dark"}"#).unwrap();
        assert!(load_settings_from(&p).auto_update);
        // JSON illisible.
        std::fs::write(&p, "{not json").unwrap();
        assert!(load_settings_from(&p).auto_update);
        // Fichier absent.
        std::fs::remove_file(&p).unwrap();
        assert!(load_settings_from(&p).auto_update);
        assert!(Settings::default().auto_update);

        // Faux conservé à l'aller-retour.
        let mut s = Settings::default();
        s.auto_update = false;
        save_settings_to(&p, &s).unwrap();
        assert!(!load_settings_from(&p).auto_update);

        let _ = std::fs::remove_dir_all(p.parent().unwrap());
    }

    #[test]
    fn dossier_de_reglages_selon_le_profil() {
        let base = if cfg!(windows) { "MarkEditor" } else { "markeditor" };
        assert_eq!(config_dir_name(None), base);
        assert_eq!(config_dir_name(Some("dev")), format!("{base}-dev"));
    }

    #[test]
    fn profil_invalide_ignore() {
        let long = "a".repeat(33);
        for bad in ["", "Dev", "a b", "../x", "a.b", "é", long.as_str()] {
            assert_eq!(resolve_profile(Some(bad), false), None, "{bad:?}");
            // En debug, une faute de frappe ne doit pas retomber sur les vrais réglages.
            assert_eq!(resolve_profile(Some(bad), true).as_deref(), Some("dev"), "{bad:?}");
        }
    }

    #[test]
    fn profil_par_defaut_selon_le_build() {
        assert_eq!(resolve_profile(None, false), None);
        assert_eq!(resolve_profile(None, true).as_deref(), Some("dev"));
        assert_eq!(resolve_profile(Some("test-2"), false).as_deref(), Some("test-2"));
        assert_eq!(resolve_profile(Some("a"), true).as_deref(), Some("a"));
    }
}
