//! 系统钥匙串里的 S3 Secret Key。
//!
//! Windows 用 Credential Manager，macOS 用 Keychain；Linux 不引入
//! Secret Service 系统依赖，退回 settings.json（Unix 0600）。

const SERVICE: &str = "MarkEditor";
const ACCOUNT: &str = "s3-sync-secret";

#[cfg(any(target_os = "windows", target_os = "macos"))]
fn entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, ACCOUNT).map_err(|e| {
        crate::tr!(
            fr: "Impossible d’ouvrir le trousseau système : {e}",
            en: "Cannot open the system keychain: {e}",
            es: "No se puede abrir el llavero del sistema: {e}"
        )
    })
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
pub fn set_secret(secret: &str) -> Result<(), String> {
    entry()?.set_password(secret).map_err(|e| {
        crate::tr!(
            fr: "Échec de l’écriture dans le trousseau système : {e}",
            en: "Could not write to the system keychain: {e}",
            es: "Error al escribir en el llavero del sistema: {e}"
        )
    })
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
pub fn get_secret() -> Result<Option<String>, String> {
    match entry()?.get_password() {
        Ok(s) => Ok(Some(s)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(crate::tr!(
            fr: "Échec de la lecture du trousseau système : {e}",
            en: "Could not read the system keychain: {e}",
            es: "Error al leer el llavero del sistema: {e}"
        )),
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
