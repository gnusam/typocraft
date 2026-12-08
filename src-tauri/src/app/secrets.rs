//! 系统钥匙串里的 S3 Secret Key。
//!
//! Windows 用 Credential Manager，macOS 用 Keychain；Linux 不引入
//! Secret Service 系统依赖，退回 settings.json（Unix 0600）。

const SERVICE: &str = "MarkEditor";
const ACCOUNT: &str = "s3-sync-secret";

#[cfg(any(target_os = "windows", target_os = "macos"))]
fn entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, ACCOUNT).map_err(|e| format!("Impossible d’ouvrir le trousseau système : {e}"))
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
pub fn set_secret(secret: &str) -> Result<(), String> {
    entry()?
        .set_password(secret)
        .map_err(|e| format!("Échec de l’écriture dans le trousseau système : {e}"))
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
pub fn get_secret() -> Result<Option<String>, String> {
    match entry()?.get_password() {
        Ok(s) => Ok(Some(s)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("Échec de la lecture du trousseau système : {e}")),
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub fn set_secret(_secret: &str) -> Result<(), String> {
    Ok(())
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub fn get_secret() -> Result<Option<String>, String> {
    Ok(None)
}

pub fn has_secret() -> bool {
    matches!(get_secret(), Ok(Some(s)) if !s.is_empty())
}
