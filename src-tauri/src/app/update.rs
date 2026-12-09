//! Mise à jour automatique sous Linux : fonctions pures du contrôle (manifeste,
//! choix de la version, adresses admises, signature), sans réseau ni runtime Tauri.
//!
//! Le manifeste `latest.json` est celui du plugin Tauri, lu aussi par Windows. Sa
//! `version` n'est couverte par aucune signature : seule la signature minisign du
//! binaire, qui porte la version dans son commentaire de confiance, décide qu'il
//! s'installe.

use std::collections::HashMap;
use std::fmt;

use base64::Engine;
use minisign_verify::{PublicKey, Signature};
use semver::Version;
use serde::Deserialize;

/// Entrée du binaire Linux nu dans `platforms` (le plugin Tauri ne la lit jamais).
pub const PLATFORM_KEY: &str = "linux-x86_64-bin";

/// Refus du contrôle. L'affichage sert le journal, derrière `typocraft: mise à jour :`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UpdateError {
    /// Champ absent ou vide de `tauri.conf.json`.
    Config(&'static str),
    Manifest(String),
    /// Adresse ni HTTPS, ni HTTP vers la boucle locale quand celle-ci est admise.
    Url(String),
    PublicKey(String),
    Signature(String),
    /// Signature qui ne correspond pas aux octets ou à la clé.
    Invalid(String),
    /// Commentaire de confiance sans `version:`.
    UnsignedVersion,
    VersionMismatch {
        signed: String,
        expected: String,
    },
}

impl fmt::Display for UpdateError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Config(field) => write!(f, "{field} absent de tauri.conf.json"), // i18n: diagnostic
            Self::Manifest(e) => write!(f, "manifeste illisible : {e}"), // i18n: diagnostic
            Self::Url(url) => write!(f, "adresse refusée : {url}"),      // i18n: diagnostic
            Self::PublicKey(e) => write!(f, "clé publique illisible : {e}"), // i18n: diagnostic
            Self::Signature(e) => write!(f, "signature illisible : {e}"), // i18n: diagnostic
            Self::Invalid(e) => write!(f, "signature invalide : {e}"),   // i18n: diagnostic
            Self::UnsignedVersion => write!(f, "signature sans version"), // i18n: diagnostic
            Self::VersionMismatch { signed, expected } => {
                write!(f, "version signée {signed}, {expected} annoncée") // i18n: diagnostic
            }
        }
    }
}

impl std::error::Error for UpdateError {}

/// Clé publique et adresse du manifeste, tirées de `plugins.updater` dans
/// `tauri.conf.json`, seule source pour les deux plateformes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdaterConfig {
    /// Fichier `.pub` minisign encodé en base64, comme l'attend le plugin.
    pub pubkey: String,
    /// Première entrée de `endpoints`.
    pub endpoint: String,
}

impl UpdaterConfig {
    pub fn from_config(config: &tauri::Config) -> Result<Self, UpdateError> {
        let updater = config
            .plugins
            .0
            .get("updater")
            .ok_or(UpdateError::Config("plugins.updater"))?;
        let text = |value: Option<&serde_json::Value>, field| {
            value
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .ok_or(UpdateError::Config(field))
        };
        Ok(Self {
            pubkey: text(updater.get("pubkey"), "plugins.updater.pubkey")?,
            endpoint: text(
                updater.get("endpoints").and_then(|e| e.get(0)),
                "plugins.updater.endpoints",
            )?,
        })
    }
}

/// Manifeste `latest.json`, au format du plugin Tauri.
#[derive(Debug, Clone, Deserialize)]
pub struct Manifest {
    pub version: String,
    pub notes: Option<String>,
    pub pub_date: Option<String>,
    pub platforms: HashMap<String, Platform>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Platform {
    pub url: String,
    /// Contenu du `.sig` : une ligne base64 qui encode une signature minisign complète.
    pub signature: String,
}

impl Manifest {
    pub fn parse(bytes: &[u8]) -> Result<Self, UpdateError> {
        serde_json::from_slice(bytes).map_err(|e| UpdateError::Manifest(e.to_string()))
    }
}

/// Mise à jour retenue par `pick`, encore à télécharger et à vérifier.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Candidate {
    pub version: Version,
    pub url: String,
    pub signature: String,
}

/// Version d'un manifeste ou d'une signature, `v` initial toléré.
fn parse_version(text: &str) -> Option<Version> {
    Version::parse(text.strip_prefix('v').unwrap_or(text)).ok()
}

/// Entrée `key` du manifeste, si sa version dépasse strictement la version
/// courante et celle déjà préparée pour le prochain démarrage : une version
/// préparée n'est jamais retéléchargée. Version illisible : rien.
pub fn pick(
    manifest: &Manifest,
    key: &str,
    current: &Version,
    staged: Option<&Version>,
) -> Option<Candidate> {
    let version = parse_version(&manifest.version)?;
    let floor = staged.map_or(current, |s| s.max(current));
    if version <= *floor {
        return None;
    }
    let platform = manifest.platforms.get(key)?;
    Some(Candidate {
        version,
        url: platform.url.clone(),
        signature: platform.signature.clone(),
    })
}

/// Adresse admise pour le manifeste ou le binaire : HTTPS, ou HTTP vers
/// `127.0.0.1` et `localhost` quand `allow_loopback_http` (`TYPOCRAFT_UPDATE_URL`).
pub fn check_url(url: &str, allow_loopback_http: bool) -> Result<(), UpdateError> {
    let refused = || UpdateError::Url(url.to_owned());
    let parsed = reqwest::Url::parse(url).map_err(|_| refused())?;
    let loopback = matches!(parsed.host_str(), Some("127.0.0.1" | "localhost"));
    match parsed.scheme() {
        "https" if parsed.host_str().is_some() => Ok(()),
        "http" if allow_loopback_http && loopback => Ok(()),
        _ => Err(refused()),
    }
}

/// Base64 vers texte, comme `base64_to_string` du plugin.
fn decode_base64(text: &str) -> Result<String, String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(text)
        .map_err(|e| e.to_string())?;
    String::from_utf8(bytes).map_err(|e| e.to_string())
}

/// Vérifie `bytes` contre `signature` (contenu d'un `.sig`) et `pubkey`, décodées
/// comme le fait `tauri-plugin-updater`, puis exige que la version signée soit
/// `expected` : sans cette liaison, un manifeste falsifié pourrait annoncer 9.9.9
/// avec un ancien binaire correctement signé.
pub fn verify(
    bytes: &[u8],
    signature: &str,
    pubkey: &str,
    expected: &Version,
) -> Result<(), UpdateError> {
    let public_key = decode_base64(pubkey)
        .and_then(|text| PublicKey::decode(&text).map_err(|e| e.to_string()))
        .map_err(UpdateError::PublicKey)?;
    let signature = decode_base64(signature)
        .and_then(|text| Signature::decode(&text).map_err(|e| e.to_string()))
        .map_err(UpdateError::Signature)?;
    public_key
        .verify(bytes, &signature, true)
        .map_err(|e| UpdateError::Invalid(e.to_string()))?;
    // Le commentaire de confiance n'est sûr qu'ici : `verify` vient de contrôler
    // la signature globale qui le couvre.
    let signed = signature
        .trusted_comment()
        .split('\t')
        .find_map(|field| field.strip_prefix("version:"))
        .ok_or(UpdateError::UnsignedVersion)?;
    if parse_version(signed).as_ref() != Some(expected) {
        return Err(UpdateError::VersionMismatch {
            signed: signed.to_owned(),
            expected: expected.to_string(),
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const PUBKEY: &str = include_str!("../../tests/fixtures/update/test.key.pub");
    const PAYLOAD: &[u8] = include_bytes!("../../tests/fixtures/update/payload.bin");
    const SIG: &str = include_str!("../../tests/fixtures/update/payload.bin.sig");
    const SIG_NO_VERSION: &str =
        include_str!("../../tests/fixtures/update/payload-no-version.bin.sig");
    const SIG_OTHER_KEY: &str =
        include_str!("../../tests/fixtures/update/payload-other-key.bin.sig");

    fn v(text: &str) -> Version {
        Version::parse(text).unwrap()
    }

    fn manifest(version: &str) -> Manifest {
        let json = format!(
            r#"{{"version":"{version}","platforms":{{"linux-x86_64-bin":{{"url":"https://example.org/bin","signature":"c2ln"}}}}}}"#
        );
        Manifest::parse(json.as_bytes()).unwrap()
    }

    #[test]
    fn signature_valide_acceptee() {
        assert_eq!(verify(PAYLOAD, SIG, PUBKEY, &v("1.2.3")), Ok(()));
    }

    #[test]
    fn octet_modifie_refuse() {
        let mut bytes = PAYLOAD.to_vec();
        bytes[0] ^= 1;
        let err = verify(&bytes, SIG, PUBKEY, &v("1.2.3")).unwrap_err();
        assert!(matches!(err, UpdateError::Invalid(_)), "{err:?}");
    }

    #[test]
    fn signature_d_une_autre_cle_refusee() {
        let err = verify(PAYLOAD, SIG_OTHER_KEY, PUBKEY, &v("1.2.3")).unwrap_err();
        assert!(matches!(err, UpdateError::Invalid(_)), "{err:?}");
    }

    #[test]
    fn signature_sans_version_refusee() {
        assert_eq!(
            verify(PAYLOAD, SIG_NO_VERSION, PUBKEY, &v("1.2.3")),
            Err(UpdateError::UnsignedVersion)
        );
    }

    #[test]
    fn version_signee_differente_refusee() {
        assert_eq!(
            verify(PAYLOAD, SIG, PUBKEY, &v("1.2.4")),
            Err(UpdateError::VersionMismatch {
                signed: "1.2.3".into(),
                expected: "1.2.4".into(),
            })
        );
    }

    #[test]
    fn signature_ou_cle_illisible_refusee() {
        let err = verify(PAYLOAD, "pas du base64", PUBKEY, &v("1.2.3")).unwrap_err();
        assert!(matches!(err, UpdateError::Signature(_)), "{err:?}");
        let err = verify(PAYLOAD, SIG, "c2ln", &v("1.2.3")).unwrap_err();
        assert!(matches!(err, UpdateError::PublicKey(_)), "{err:?}");
    }

    #[test]
    fn pick_selon_la_version() {
        let current = v("0.3.0");
        assert_eq!(pick(&manifest("0.3.0"), PLATFORM_KEY, &current, None), None);
        assert_eq!(pick(&manifest("0.2.9"), PLATFORM_KEY, &current, None), None);
        assert_eq!(
            pick(&manifest("n'importe"), PLATFORM_KEY, &current, None),
            None
        );
        let expected = Some(Candidate {
            version: v("0.3.1"),
            url: "https://example.org/bin".into(),
            signature: "c2ln".into(),
        });
        assert_eq!(
            pick(&manifest("0.3.1"), PLATFORM_KEY, &current, None),
            expected
        );
        assert_eq!(
            pick(&manifest("v0.3.1"), PLATFORM_KEY, &current, None),
            expected
        );
    }

    #[test]
    fn pick_au_dela_de_la_version_preparee() {
        let (current, staged) = (v("0.3.0"), v("0.3.2"));
        assert_eq!(
            pick(&manifest("0.3.1"), PLATFORM_KEY, &current, Some(&staged)),
            None
        );
        assert_eq!(
            pick(&manifest("0.3.2"), PLATFORM_KEY, &current, Some(&staged)),
            None
        );
        let picked = pick(&manifest("0.3.3"), PLATFORM_KEY, &current, Some(&staged));
        assert_eq!(picked.map(|c| c.version), Some(v("0.3.3")));
        // Une version préparée plus ancienne que la courante ne baisse pas le seuil.
        let old = v("0.2.0");
        assert_eq!(
            pick(&manifest("0.2.5"), PLATFORM_KEY, &current, Some(&old)),
            None
        );
    }

    #[test]
    fn pick_sans_l_entree() {
        assert_eq!(
            pick(&manifest("0.3.1"), "windows-x86_64", &v("0.3.0"), None),
            None
        );
    }

    #[test]
    fn manifeste_au_format_du_plan() {
        let json = r#"{
          "version": "0.3.0",
          "notes": "Typocraft 0.3.0",
          "pub_date": "2026-12-10T07:00:00Z",
          "platforms": {
            "linux-x86_64-bin": { "signature": "a", "url": "https://github.com/gnusam/typocraft/releases/download/v0.3.0/typocraft-linux-x86_64" },
            "windows-x86_64": { "signature": "b", "url": "https://github.com/gnusam/typocraft/releases/download/v0.3.0/typocraft-windows-x86_64-setup.exe" }
          }
        }"#;
        let m = Manifest::parse(json.as_bytes()).unwrap();
        assert_eq!(m.pub_date.as_deref(), Some("2026-12-10T07:00:00Z"));
        assert_eq!(m.platforms[PLATFORM_KEY].signature, "a");
        assert_eq!(m.platforms.len(), 2);
        assert!(matches!(
            Manifest::parse(b"{}"),
            Err(UpdateError::Manifest(_))
        ));
    }

    #[test]
    fn adresses_admises() {
        let ok = |url, loopback| check_url(url, loopback).is_ok();
        assert!(ok(
            "https://github.com/gnusam/typocraft/releases/latest/download/latest.json",
            false
        ));
        assert!(!ok("http://127.0.0.1:8000/latest.json", false));
        assert!(!ok("http://localhost/latest.json", false));
        assert!(ok("http://127.0.0.1:8000/latest.json", true));
        assert!(ok("http://localhost/latest.json", true));
        assert!(!ok("http://example.org/latest.json", true));
        assert!(!ok("http://localhost@example.org/latest.json", true));
        assert!(!ok("http://127.0.0.1.example.org/latest.json", true));
        assert!(!ok("file:///tmp/latest.json", true));
        assert!(!ok("pas une adresse", true));
    }

    #[test]
    fn configuration_du_depot() {
        let mut config: tauri::Config =
            serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        let updater = UpdaterConfig::from_config(&config).unwrap();
        assert_eq!(
            updater.endpoint,
            "https://github.com/gnusam/typocraft/releases/latest/download/latest.json"
        );
        PublicKey::decode(&decode_base64(&updater.pubkey).unwrap()).unwrap();
        config.plugins.0.remove("updater");
        assert_eq!(
            UpdaterConfig::from_config(&config),
            Err(UpdateError::Config("plugins.updater"))
        );
    }
}
