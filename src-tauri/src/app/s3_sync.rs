//! S3 兼容存储的文件同步（SigV4，直连）。
//!
//! 这是**同步**配置：和 `S3Config`（图片预签名服务）分开。
//! 同步是手动触发的；发生冲突时把远端内容另存为同目录的
//! `<文件名>.s3-remote-时间.md`，绝不静默覆盖本地。
//!
//! 密钥暂时保存在本机 settings.json（后续可迁移到系统钥匙串）。

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::Duration;

use chrono::Utc;
use hmac::{Hmac, Mac};
use reqwest::blocking::Client;
use reqwest::Method;
use quick_xml::events::Event;
use quick_xml::Reader;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::settings::{settings_path, SyncConfig};

#[derive(Serialize, Clone, Debug)]
pub struct SyncResult {
    pub action: String,
    pub message: String,
    pub remote_key: String,
    pub conflict_path: Option<String>,
    /// 本地未改、远端更新时，把远端全文交给前端先落进编辑器，保存后写盘。
    pub remote_text: Option<String>,
}

#[derive(Serialize, Deserialize, Default)]
struct SyncState {
    #[serde(default)]
    files: HashMap<String, String>,
}

fn state_path() -> PathBuf {
    settings_path()
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("sync-state.json")
}

fn load_state() -> SyncState {
    std::fs::read_to_string(state_path())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_state(state: &SyncState) -> Result<(), String> {
    let text = serde_json::to_string_pretty(state).map_err(|e| e.to_string())?;
    if let Some(dir) = state_path().parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    super::atomic::atomic_write(&state_path(), text.as_bytes())
}

fn uri_encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.as_bytes() {
        match *b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn canonical_query(query: &[(&str, &str)]) -> String {
    let mut pairs: Vec<(String, String)> = query
        .iter()
        .map(|(k, v)| (uri_encode(k), uri_encode(v)))
        .collect();
    pairs.sort();
    pairs
        .into_iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("&")
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(bytes);
    format!("{:x}", h.finalize())
}

fn hmac(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC key");
    mac.update(data);
    mac.finalize().into_bytes().to_vec()
}

struct S3Client {
    endpoint: reqwest::Url,
    bucket: String,
    region: String,
    access_key: String,
    secret_key: String,
    http: Client,
}

impl S3Client {
    fn new(cfg: &SyncConfig) -> Result<Self, String> {
        if cfg.endpoint.trim().is_empty() {
            return Err("请填写 S3 地址".to_string());
        }
        let endpoint = reqwest::Url::parse(cfg.endpoint.trim())
            .map_err(|e| format!("S3 地址不合法：{e}"))?;
        if endpoint.scheme() != "https" && endpoint.scheme() != "http" {
            return Err("S3 地址必须是 http(s)".to_string());
        }
        if cfg.bucket.trim().is_empty() {
            return Err("请填写 bucket".to_string());
        }
        if cfg.region.trim().is_empty() {
            return Err("请填写 region".to_string());
        }
        let mut secret = cfg.secret_key.clone();
        if secret.is_empty() {
            if let Ok(Some(s)) = super::secrets::get_secret() {
                secret = s;
            }
        }
        if cfg.access_key.trim().is_empty() || secret.is_empty() {
            return Err("请填写 Access Key / Secret Key".to_string());
        }
        let http = Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self {
            endpoint,
            bucket: cfg.bucket.trim().to_string(),
            region: cfg.region.trim().to_string(),
            access_key: cfg.access_key.trim().to_string(),
            secret_key: secret,
            http,
        })
    }

    fn object_url(&self, key: &str) -> Result<reqwest::Url, String> {
        let mut url = self.endpoint.clone();
        let base = url.path().trim_end_matches('/').to_string();
        // 交给 Url 按路径规则编码：保留 `/` 和 `.`，空格等会变成 %20。
        let path = format!("{base}/{}/{}", self.bucket, key);
        url.set_path(&path);
        Ok(url)
    }

    fn bucket_url(&self) -> Result<reqwest::Url, String> {
        let mut url = self.endpoint.clone();
        let base = url.path().trim_end_matches('/').to_string();
        url.set_path(&format!("{base}/{}", self.bucket));
        Ok(url)
    }

    fn request(
        &self,
        method: Method,
        mut url: reqwest::Url,
        query: &[(&str, &str)],
        body: Vec<u8>,
    ) -> Result<reqwest::blocking::Response, String> {
        if !query.is_empty() {
            url.query_pairs_mut().clear().extend_pairs(query.iter().copied());
        }
        let now = Utc::now();
        let amz_date = now.format("%Y%m%dT%H%M%SZ").to_string();
        let date = now.format("%Y%m%d").to_string();
        let payload_hash = sha256_hex(&body);
        let host = match url.port() {
            Some(p) => format!("{}:{}", url.host_str().unwrap_or(""), p),
            None => url.host_str().unwrap_or("").to_string(),
        };
        let canonical_headers = format!(
            "host:{host}\nx-amz-content-sha256:{payload_hash}\nx-amz-date:{amz_date}\n"
        );
        let signed_headers = "host;x-amz-content-sha256;x-amz-date";
        let canonical_request = format!(
            "{}\n{}\n{}\n{}\n{}\n{}",
            method.as_str(),
            url.path(),
            canonical_query(query),
            canonical_headers,
            signed_headers,
            payload_hash
        );
        let scope = format!("{date}/{}/s3/aws4_request", self.region);
        let string_to_sign = format!(
            "AWS4-HMAC-SHA256\n{}\n{}\n{}",
            amz_date,
            scope,
            sha256_hex(canonical_request.as_bytes())
        );
        let k_date = hmac(format!("AWS4{}", self.secret_key).as_bytes(), date.as_bytes());
        let k_region = hmac(&k_date, self.region.as_bytes());
        let k_service = hmac(&k_region, b"s3");
        let k_signing = hmac(&k_service, b"aws4_request");
        let signature = hmac(&k_signing, string_to_sign.as_bytes())
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>();
        let authorization = format!(
            "AWS4-HMAC-SHA256 Credential={}/{scope}, SignedHeaders={signed_headers}, Signature={signature}",
            self.access_key
        );
        let mut req = self
            .http
            .request(method, url)
            .header("x-amz-content-sha256", payload_hash)
            .header("x-amz-date", amz_date)
            .header("authorization", authorization);
        if !body.is_empty() {
            req = req
                .header("content-type", "text/markdown; charset=utf-8")
                .body(body);
        }
        req.send().map_err(|e| format!("S3 请求失败：{e}"))
    }

    fn test(&self) -> Result<String, String> {
        let url = self.bucket_url()?;
        let res = self.request(Method::HEAD, url, &[], Vec::new())?;
        if res.status().is_success() {
            Ok(format!("S3 连接正常 · {} / {}", self.endpoint.host_str().unwrap_or(""), self.bucket))
        } else {
            Err(format!(
                "S3 返回 HTTP {}（检查地址、bucket、region、Access Key 和策略）",
                res.status().as_u16()
            ))
        }
    }

    fn get(&self, key: &str) -> Result<Option<Vec<u8>>, String> {
        let url = self.object_url(key)?;
        let res = self.request(Method::GET, url, &[], Vec::new())?;
        if res.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        if !res.status().is_success() {
            return Err(format!("读取远端失败：HTTP {}", res.status().as_u16()));
        }
        Ok(Some(res.bytes().map_err(|e| e.to_string())?.to_vec()))
    }

    fn put(&self, key: &str, body: &[u8]) -> Result<(), String> {
        let url = self.object_url(key)?;
        let res = self.request(Method::PUT, url, &[], body.to_vec())?;
        if !res.status().is_success() {
            return Err(format!("上传远端失败：HTTP {}", res.status().as_u16()));
        }
        Ok(())
    }


    fn list_keys(&self, prefix: &str) -> Result<Vec<String>, String> {
        let url = self.bucket_url()?;
        let query = [
            ("list-type", "2"),
            ("prefix", prefix),
            ("max-keys", "1000"),
        ];
        let res = self.request(Method::GET, url, &query, Vec::new())?;
        if !res.status().is_success() {
            return Err(format!(
                "列取远端失败：HTTP {}（需要 ListBucket 权限）",
                res.status().as_u16()
            ));
        }
        let text = res.text().map_err(|e| e.to_string())?;
        let mut reader = Reader::from_str(&text);
        let mut buf = Vec::new();
        let mut in_key = false;
        let mut keys = Vec::new();
        loop {
            match reader.read_event_into(&mut buf) {
                Ok(Event::Start(e)) if e.name().as_ref() == b"Key" => in_key = true,
                Ok(Event::Text(e)) if in_key => {
                    keys.push(String::from_utf8_lossy(e.as_ref()).to_string())
                }
                Ok(Event::End(e)) if e.name().as_ref() == b"Key" => in_key = false,
                Ok(Event::Eof) => break,
                Err(e) => return Err(format!("解析远端列表失败：{e}")),
                _ => {}
            }
            buf.clear();
        }
        Ok(keys)
    }
}

fn relative_key(cfg: &SyncConfig, path: &str) -> Result<String, String> {
    let root = Path::new(cfg.root.trim())
        .canonicalize()
        .map_err(|e| format!("同步根目录不可用：{e}"))?;
    let file = Path::new(path)
        .canonicalize()
        .map_err(|e| format!("文件路径不可用：{e}"))?;
    let rel = file
        .strip_prefix(&root)
        .map_err(|_| "当前文件不在同步根目录下".to_string())?;
    let rel = rel
        .components()
        .map(|c| c.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/");
    let prefix = cfg.prefix.trim().trim_matches('/');
    Ok(if prefix.is_empty() {
        rel
    } else {
        format!("{prefix}/{rel}")
    })
}

/// 同步一个文件；冲突时只写 conflict 副本，不覆盖本地。
pub fn sync_file(cfg: &SyncConfig, path: &str, local: &[u8]) -> Result<SyncResult, String> {
    if !cfg.enabled {
        return Err("S3 同步未启用".to_string());
    }
    let client = S3Client::new(cfg)?;
    let key = relative_key(cfg, path)?;
    let local_hash = sha256_hex(local);
    let remote = client.get(&key)?;
    let mut state = load_state();
    let path_key = Path::new(path)
        .canonicalize()
        .unwrap_or_else(|_| PathBuf::from(path))
        .to_string_lossy()
        .to_string();

    let Some(remote) = remote else {
        client.put(&key, local)?;
        state.files.insert(path_key, local_hash);
        save_state(&state)?;
        return Ok(SyncResult {
            action: "uploaded".to_string(),
            message: "远端没有这个文件，已上传".to_string(),
            remote_key: key,
            conflict_path: None,
            remote_text: None,
        });
    };
    let remote_hash = sha256_hex(&remote);
    if remote_hash == local_hash {
        state.files.insert(path_key, local_hash);
        save_state(&state)?;
        return Ok(SyncResult {
            action: "in_sync".to_string(),
            message: "本地与远端一致".to_string(),
            remote_key: key,
            conflict_path: None,
            remote_text: None,
        });
    }

    let last = state.files.get(&path_key).cloned();
    if last.as_deref() == Some(remote_hash.as_str()) {
        client.put(&key, local)?;
        state.files.insert(path_key, local_hash);
        save_state(&state)?;
        return Ok(SyncResult {
            action: "uploaded".to_string(),
            message: "本地较新，已上传".to_string(),
            remote_key: key,
            conflict_path: None,
            remote_text: None,
        });
    }

    // 本地没变、远端变了：把远端内容交给前端落进编辑器，保存后写盘。
    if last.as_deref() == Some(local_hash.as_str()) {
        if let Ok(text) = String::from_utf8(remote.clone()) {
            return Ok(SyncResult {
                action: "downloaded".to_string(),
                message: "远端有新版本，已取回并写盘".to_string(),
                remote_key: key,
                conflict_path: None,
                remote_text: Some(text),
            });
        }
    }

    // 本地没变、远端变了，或者双方都变了：先把远端落成 conflict 副本。
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let path_obj = Path::new(path);
    let stem = path_obj
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "document".to_string());
    let conflict = path_obj.with_file_name(format!("{stem}.s3-remote-{stamp}.md"));
    super::atomic::atomic_write(&conflict, &remote)?;
    let conflict_str = conflict.to_string_lossy().to_string();
    let action = "conflict";
    Ok(SyncResult {
        action: action.to_string(),
        message: "本地和远端都改过，已另存为 conflict 副本；本地未覆盖".to_string(),
        remote_key: key,
        conflict_path: Some(conflict_str),
        remote_text: None,
    })
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct SyncRootResult {
    pub uploaded: usize,
    pub downloaded: usize,
    pub conflicts: usize,
    pub in_sync: usize,
    pub skipped: usize,
    pub errors: Vec<String>,
    pub conflict_paths: Vec<String>,
}

fn collect_local_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        if path.is_dir() {
            if name.starts_with('.') || name == "node_modules" || name == "target" {
                continue;
            }
            collect_local_files(&path, out);
        } else if syncable(&path) && !name.contains(".s3-remote-") {
            out.push(path);
        }
    }
}

fn syncable(path: &Path) -> bool {
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    matches!(
        ext.as_str(),
        "md" | "markdown" | "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "pdf"
    )
}

fn conflict_copy(path: &Path, bytes: &[u8], stamp: &str) -> Result<String, String> {
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "document".to_string());
    let conflict = path.with_file_name(format!("{stem}.s3-remote-{stamp}.md"));
    super::atomic::atomic_write(&conflict, bytes)?;
    Ok(conflict.to_string_lossy().to_string())
}

/// 同步整个本地根目录（保守策略：不删除任何远端/本地文件）。
pub fn sync_root(cfg: &SyncConfig, open_paths: &[String]) -> Result<SyncRootResult, String> {
    if !cfg.enabled {
        return Err("S3 同步未启用".to_string());
    }
    let client = S3Client::new(cfg)?;
    let root = Path::new(cfg.root.trim())
        .canonicalize()
        .map_err(|e| format!("同步根目录不可用：{e}"))?;
    let open: HashSet<String> = open_paths
        .iter()
        .filter_map(|p| Path::new(p).canonicalize().ok())
        .map(|p| p.to_string_lossy().to_string())
        .collect();
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
    let prefix = cfg.prefix.trim().trim_matches('/');
    let mut local_files = Vec::new();
    collect_local_files(&root, &mut local_files);
    let mut result = SyncRootResult::default();
    let mut known = HashSet::new();

    for path in &local_files {
        let path_str = path.to_string_lossy().to_string();
        known.insert(path_str.clone());
        let Ok(bytes) = std::fs::read(path) else {
            result.errors.push(format!("{}：读取失败", path.display()));
            continue;
        };
        match sync_file(cfg, &path_str, &bytes) {
            Ok(r) => match r.action.as_str() {
                "uploaded" => result.uploaded += 1,
                "in_sync" => result.in_sync += 1,
                "downloaded" => {
                    if open.contains(&path_str) {
                        if let Some(text) = r.remote_text {
                            match conflict_copy(path, text.as_bytes(), &stamp) {
                                Ok(p) => {
                                    result.conflicts += 1;
                                    result.conflict_paths.push(p);
                                }
                                Err(e) => result.errors.push(e),
                            }
                        }
                    } else if let Some(text) = r.remote_text {
                        match super::atomic::atomic_write(path, text.as_bytes()) {
                            Ok(()) => result.downloaded += 1,
                            Err(e) => result.errors.push(format!("{}：{e}", path.display())),
                        }
                    }
                }
                "conflict" => {
                    result.conflicts += 1;
                    if let Some(p) = r.conflict_path {
                        result.conflict_paths.push(p);
                    }
                }
                _ => result.in_sync += 1,
            },
            Err(e) => result.errors.push(format!("{}：{e}", path.display())),
        }
    }

    // 远端有、本地没有的文件：下载；不删除本地缺失的远端对象。
    match client.list_keys(prefix) {
        Ok(keys) => {
            for key in keys {
                let rel = if prefix.is_empty() {
                    key.as_str()
                } else {
                    let Some(rest) = key.strip_prefix(&format!("{prefix}/")) else {
                        continue;
                    };
                    rest
                };
                if rel.is_empty() || rel.ends_with('/') || known.contains(rel) {
                    continue;
                }
                if rel.contains("..") {
                    continue;
                }
                let local = root.join(rel);
                if local.exists() || !syncable(&local) {
                    continue;
                }
                let Ok(remote) = client.get(&key) else {
                    result.errors.push(format!("{key}：下载失败"));
                    continue;
                };
                let Some(remote) = remote else {
                    continue;
                };
                if open.contains(&local.to_string_lossy().to_string()) {
                    match conflict_copy(&local, &remote, &stamp) {
                        Ok(p) => {
                            result.conflicts += 1;
                            result.conflict_paths.push(p);
                        }
                        Err(e) => result.errors.push(e),
                    }
                    continue;
                }
                if let Some(dir) = local.parent() {
                    let _ = std::fs::create_dir_all(dir);
                }
                match super::atomic::atomic_write(&local, &remote) {
                    Ok(()) => result.downloaded += 1,
                    Err(e) => result.errors.push(format!("{}：{e}", local.display())),
                }
            }
        }
        Err(e) => result.errors.push(e),
    }
    result.skipped = result.errors.len();
    Ok(result)
}

pub fn test_connection(cfg: &SyncConfig) -> Result<String, String> {
    S3Client::new(cfg)?.test()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg() -> SyncConfig {
        SyncConfig {
            enabled: true,
            endpoint: "https://s3.example.com".to_string(),
            bucket: "notes".to_string(),
            region: "us-east-1".to_string(),
            access_key: "AK".to_string(),
            secret_key: "SK".to_string(),
            ..SyncConfig::default()
        }
    }

    #[test]
    fn object_url_keeps_path_style_and_encodes_space() {
        let c = S3Client::new(&cfg()).unwrap();
        let u = c.object_url("folder/a b.md").unwrap();
        assert_eq!(u.path(), "/notes/folder/a%20b.md");
        assert_eq!(u.host_str(), Some("s3.example.com"));
    }
}
