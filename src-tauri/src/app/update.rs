//! Mise à jour automatique sous Linux : fonctions pures du contrôle (manifeste,
//! choix de la version, adresses admises, signature), puis téléchargement et
//! remplacement atomique du binaire installé, sans runtime Tauri.
//!
//! Le manifeste `latest.json` est celui du plugin Tauri, lu aussi par Windows. Sa
//! `version` n'est couverte par aucune signature : seule la signature minisign du
//! binaire, qui porte la version dans son commentaire de confiance, décide qu'il
//! s'installe.

use std::collections::HashMap;
use std::fmt;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use base64::Engine;
use minisign_verify::{PublicKey, Signature};
use reqwest::blocking::Client;
use reqwest::redirect::Policy;
use reqwest::StatusCode;
use semver::Version;
use serde::{Deserialize, Serialize};

use super::atomic::atomic_write_mode;

/// Entrée du binaire Linux nu dans `platforms` (le plugin Tauri ne la lit jamais).
pub const PLATFORM_KEY: &str = "linux-x86_64-bin";

/// Délai total d'un téléchargement, en-têtes et corps compris.
pub const TIMEOUT: Duration = Duration::from_secs(600);
/// Taille maximale du binaire téléchargé.
pub const MAX_BINARY: u64 = 256 << 20;
/// Taille maximale du manifeste.
pub const MAX_MANIFEST: u64 = 1 << 20;
/// Redirections suivies au plus par requête (GitHub en fait deux :
/// `latest/download` puis le stockage des assets).
pub const MAX_REDIRECTS: usize = 5;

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
    /// Réseau, TLS ou lecture du corps.
    Download(String),
    /// Statut HTTP autre que 200.
    Status(u16),
    /// Corps plus gros que le plafond donné.
    TooLarge(u64),
    TimedOut,
    /// Plus de `MAX_REDIRECTS` redirections.
    Redirects,
    /// Binaire signé qui n'est pas un exécutable ELF x86-64.
    NotElf,
    /// Échec de `atomic_write_mode`, droits du temporaire compris : le binaire
    /// installé n'a pas changé.
    Write(String),
    /// Erreur du plugin `tauri-plugin-updater` (Windows) : contrôle, signature,
    /// téléchargement ou installeur.
    #[cfg(windows)]
    Plugin(String),
}

#[cfg(windows)]
impl From<tauri_plugin_updater::Error> for UpdateError {
    fn from(e: tauri_plugin_updater::Error) -> Self {
        Self::Plugin(e.to_string())
    }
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
            Self::Download(e) => write!(f, "téléchargement interrompu : {e}"), // i18n: diagnostic
            Self::Status(code) => write!(f, "réponse HTTP {code}"), // i18n: diagnostic
            Self::TooLarge(limit) => write!(f, "réponse de plus de {limit} octets"), // i18n: diagnostic
            Self::TimedOut => write!(f, "délai de téléchargement dépassé"), // i18n: diagnostic
            Self::Redirects => write!(f, "plus de {MAX_REDIRECTS} redirections"), // i18n: diagnostic
            Self::NotElf => write!(f, "binaire signé mais pas un exécutable Linux x86-64"), // i18n: diagnostic
            Self::Write(e) => write!(f, "remplacement du binaire : {e}"), // i18n: diagnostic
            #[cfg(windows)]
            Self::Plugin(e) => write!(f, "plugin de mise à jour : {e}"), // i18n: diagnostic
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
    /// HTTP vers la boucle locale admis, pour le manifeste, le binaire et chaque
    /// redirection. Faux dans `tauri.conf.json` ; vrai seulement quand
    /// `TYPOCRAFT_UPDATE_URL` remplace l'endpoint.
    pub loopback_http: bool,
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
            loopback_http: false,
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

/// Binaire à remplacer, si cette copie est éligible (réglage mis à part) : build
/// release, aucun profil, `exe` est `$HOME/.local/bin/typocraft` et ce chemin est un
/// fichier régulier, pas un lien symbolique.
///
/// `exe` est `current_exe()` canonicalisé par l'appelant, ou brut si la
/// canonicalisation échoue : un binaire déjà remplacé pendant qu'il tourne finit par
/// ` (deleted)` et n'est donc jamais égal. Le dossier `$HOME/.local/bin` est
/// canonicalisé ici, car `~/.local` est parfois un lien (dotfiles versionnés) ; seul
/// le dernier composant doit être un vrai fichier.
pub fn install_target(
    exe: &Path,
    home: &Path,
    debug: bool,
    profile: Option<&str>,
) -> Option<PathBuf> {
    if debug || profile.is_some() {
        return None;
    }
    let target = std::fs::canonicalize(home.join(".local/bin"))
        .ok()?
        .join("typocraft");
    let regular = std::fs::symlink_metadata(&target).ok()?.file_type().is_file();
    (regular && exe == target).then_some(target)
}

/// Décision d'une redirection vers `next`, `previous` adresses ayant déjà été
/// demandées (la première comprise) : chaque saut est soumis à `check_url`, et
/// leur nombre est borné.
fn follow_redirect(next: &str, previous: usize, loopback_http: bool) -> Result<(), UpdateError> {
    if previous > MAX_REDIRECTS {
        return Err(UpdateError::Redirects);
    }
    check_url(next, loopback_http)
}

fn client(loopback_http: bool) -> Result<Client, UpdateError> {
    let policy = Policy::custom(move |attempt| {
        match follow_redirect(attempt.url().as_str(), attempt.previous().len(), loopback_http) {
            Ok(()) => attempt.follow(),
            Err(e) => attempt.error(e),
        }
    });
    Client::builder()
        .user_agent(concat!("typocraft/", env!("CARGO_PKG_VERSION")))
        .timeout(TIMEOUT)
        .https_only(!loopback_http)
        .redirect(policy)
        .build()
        .map_err(|e| UpdateError::Download(e.to_string()))
}

/// Erreur `reqwest` vers `UpdateError`, causes comprises pour le journal ; un refus
/// de la politique de redirection ressort tel quel.
fn http_error(e: reqwest::Error) -> UpdateError {
    if e.is_timeout() {
        return UpdateError::TimedOut;
    }
    let mut message = e.to_string();
    let mut source = std::error::Error::source(&e);
    while let Some(inner) = source {
        if let Some(own) = inner.downcast_ref::<UpdateError>() {
            return own.clone();
        }
        message = format!("{message} : {inner}");
        source = inner.source();
    }
    UpdateError::Download(message)
}

/// Corps de `url` en mémoire, `limit` octets au plus : adresse et redirections
/// soumises à `check_url`, statut 200 exigé, `TIMEOUT` au total.
pub fn download(url: &str, limit: u64, loopback_http: bool) -> Result<Vec<u8>, UpdateError> {
    download_within(url, limit, loopback_http, TIMEOUT)
}

fn download_within(
    url: &str,
    limit: u64,
    loopback_http: bool,
    timeout: Duration,
) -> Result<Vec<u8>, UpdateError> {
    check_url(url, loopback_http)?;
    // Le délai de `reqwest` blocking vaut pour chaque lecture : l'échéance totale
    // est tenue ici.
    let deadline = Instant::now() + timeout;
    let response = client(loopback_http)?
        .get(url)
        .timeout(timeout)
        .send()
        .map_err(http_error)?;
    if response.status() != StatusCode::OK {
        return Err(UpdateError::Status(response.status().as_u16()));
    }
    if response.content_length().is_some_and(|len| len > limit) {
        return Err(UpdateError::TooLarge(limit));
    }
    let mut reader = response.take(limit.saturating_add(1));
    let mut body = Vec::new();
    let mut chunk = vec![0; 64 << 10];
    loop {
        if Instant::now() >= deadline {
            return Err(UpdateError::TimedOut);
        }
        match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => body.extend_from_slice(&chunk[..n]),
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(e) if is_timeout(&e) => return Err(UpdateError::TimedOut),
            Err(e) => return Err(UpdateError::Download(e.to_string())),
        }
    }
    if body.len() as u64 > limit {
        return Err(UpdateError::TooLarge(limit));
    }
    Ok(body)
}

/// Lecture du corps arrivée au délai : `reqwest` blocking l'enveloppe dans une
/// `io::Error` de genre `Other`.
fn is_timeout(e: &std::io::Error) -> bool {
    e.kind() == std::io::ErrorKind::TimedOut
        || e
            .get_ref()
            .and_then(|inner| inner.downcast_ref::<reqwest::Error>())
            .is_some_and(reqwest::Error::is_timeout)
}

/// En-tête ELF 64 bits petit-boutiste, machine x86-64. La signature ne dit pas pour
/// quelle plateforme le fichier a été signé : l'installeur Windows de même version
/// porte une signature tout aussi valide.
fn is_elf_x86_64(bytes: &[u8]) -> bool {
    bytes.starts_with(b"\x7fELF\x02\x01") && bytes.get(18..20) == Some(&[0x3E, 0][..])
}

/// Supprime les temporaires `typocraft.<pid>.<n>.tmp` (`typocraft.<pid>.tmp` avant la
/// 0.4.0) qu'une écriture interrompue (arrêt de Typocraft en plein remplacement) a
/// laissés à côté de `target`. Fichiers
/// réguliers seulement, jamais un lien ; au mieux, sans bloquer la mise à jour.
fn remove_stale_temporaries(target: &Path) {
    let (Some(dir), Some(name)) = (target.parent(), target.file_name().and_then(|n| n.to_str()))
    else {
        return;
    };
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let file_name = entry.file_name();
        let pid = file_name
            .to_str()
            .and_then(|n| n.strip_prefix(name))
            .and_then(|n| n.strip_prefix('.'))
            .and_then(|n| n.strip_suffix(".tmp"));
        let stale = pid.is_some_and(|p| {
            p.split('.')
                .all(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
        });
        let path = entry.path();
        if stale && std::fs::symlink_metadata(&path).is_ok_and(|m| m.file_type().is_file()) {
            let _ = std::fs::remove_file(&path);
        }
    }
}

/// Remplace `target` par `bytes` : temporaire `typocraft.<pid>.<n>.tmp` dans le même
/// dossier, mis en 0755 avant d'être écrit, puis `rename`. Le processus en cours
/// garde l'ancien inode. `Err` : l'ancien binaire est intact, sans temporaire ;
/// `Ok` : le nouveau est en place, en 0755.
pub fn replace_binary(bytes: &[u8], target: &Path) -> Result<(), UpdateError> {
    remove_stale_temporaries(target);
    atomic_write_mode(target, bytes, Some(0o755)).map_err(UpdateError::Write)
}

/// Un contrôle complet : manifeste, choix, téléchargement, signature, puis
/// remplacement de `target`. Rend la version installée, ou `None` s'il n'y a rien
/// de plus récent que `current` et `staged`. Rien n'est écrit avant une signature
/// valide.
pub fn check_once(
    cfg: &UpdaterConfig,
    key: &str,
    current: &Version,
    staged: Option<&Version>,
    target: &Path,
) -> Result<Option<Version>, UpdateError> {
    check_with_limit(cfg, key, current, staged, target, MAX_BINARY)
}

fn check_with_limit(
    cfg: &UpdaterConfig,
    key: &str,
    current: &Version,
    staged: Option<&Version>,
    target: &Path,
    limit: u64,
) -> Result<Option<Version>, UpdateError> {
    let manifest = Manifest::parse(&download(&cfg.endpoint, MAX_MANIFEST, cfg.loopback_http)?)?;
    let Some(candidate) = pick(&manifest, key, current, staged) else {
        return Ok(None);
    };
    let bytes = download(&candidate.url, limit, cfg.loopback_http)?;
    verify(&bytes, &candidate.signature, &cfg.pubkey, &candidate.version)?;
    // Un manifeste falsifié peut mettre sous l'entrée Linux l'URL et la signature,
    // authentiques, de l'installeur Windows de même version.
    if !is_elf_x86_64(&bytes) {
        return Err(UpdateError::NotElf);
    }
    replace_binary(&bytes, target)?;
    Ok(Some(candidate.version))
}

/// Délai avant le premier contrôle, sauf `TYPOCRAFT_UPDATE_DELAY`.
pub const FIRST_DELAY: Duration = Duration::from_secs(60);
/// Intervalle entre deux contrôles.
pub const INTERVAL: Duration = Duration::from_secs(6 * 3600);

/// Issue d'un cycle. L'affichage est la ligne de journal, derrière
/// `typocraft: mise à jour :`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Step {
    /// Réglage `auto_update` coupé : rien n'a été demandé au réseau.
    Disabled,
    UpToDate,
    /// Nouvelle version en place, pour le prochain démarrage.
    Staged(Version),
    Failed(UpdateError),
}

impl fmt::Display for Step {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Disabled => write!(f, "désactivée dans les réglages"), // i18n: diagnostic
            Self::UpToDate => write!(f, "à jour"),                       // i18n: diagnostic
            Self::Staged(v) => write!(f, "version {v} préparée pour le prochain démarrage"), // i18n: diagnostic
            Self::Failed(e) => write!(f, "{e}"),
        }
    }
}

/// Ce que la page des réglages affiche (commande `update_status`).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct UpdateStatus {
    pub current: String,
    /// Copie éligible, réglage mis à part.
    pub supported: bool,
    /// Version déjà en place, qui tournera au prochain démarrage.
    pub staged: Option<String>,
}

/// État partagé entre le cycle de contrôle et l'interface.
pub struct UpdateState {
    supported: bool,
    staged: Mutex<Option<String>>,
    /// Windows : l'`Update` du plugin et l'installeur déjà téléchargé et vérifié,
    /// gardés en mémoire jusqu'au `RunEvent::Exit`.
    #[cfg(windows)]
    pending: Mutex<Option<(tauri_plugin_updater::Update, Vec<u8>)>>,
}

impl UpdateState {
    pub fn new(supported: bool) -> Self {
        Self {
            supported,
            staged: Mutex::new(None),
            #[cfg(windows)]
            pending: Mutex::new(None),
        }
    }

    /// Windows, au `RunEvent::Exit` : lance l'installeur de la version préparée, s'il
    /// y en a une. Le plugin vérifie la signature une dernière fois, lance l'installeur
    /// puis termine le processus ; un échec n'empêche pas la sortie et s'écrit dans le
    /// journal.
    #[cfg(windows)]
    pub fn install_staged(&self) {
        let pending = self.pending.lock().unwrap().take();
        let Some((update, bytes)) = pending else {
            return;
        };
        // Le réglage a pu être coupé depuis la préparation : relu juste avant d'installer.
        if !auto_update_enabled() {
            eprintln!("typocraft: mise à jour : réglage coupé, version {} non installée", update.version); // i18n: diagnostic
            return;
        }
        eprintln!("typocraft: mise à jour : installation de la version {} à la fermeture", update.version); // i18n: diagnostic
        if let Err(e) = update.install(&bytes) {
            eprintln!("typocraft: mise à jour : {}", UpdateError::from(e));
        }
    }

    pub fn status(&self) -> UpdateStatus {
        UpdateStatus {
            current: env!("CARGO_PKG_VERSION").to_owned(),
            supported: self.supported,
            staged: self.staged.lock().unwrap().clone(),
        }
    }

    /// Un cycle : sans réseau quand `enabled` est faux, sinon `check` reçoit la
    /// version déjà préparée et son succès devient la nouvelle. Le verrou n'est pas
    /// tenu pendant `check`, qui dure jusqu'à `TIMEOUT` par téléchargement.
    pub fn step(
        &self,
        enabled: bool,
        check: impl FnOnce(Option<&Version>) -> Result<Option<Version>, UpdateError>,
    ) -> Step {
        if !enabled {
            return Step::Disabled;
        }
        let staged = self
            .staged
            .lock()
            .unwrap()
            .as_deref()
            .and_then(|s| Version::parse(s).ok());
        match check(staged.as_ref()) {
            Ok(Some(version)) => {
                *self.staged.lock().unwrap() = Some(version.to_string());
                Step::Staged(version)
            }
            Ok(None) => Step::UpToDate,
            Err(e) => Step::Failed(e),
        }
    }
}

/// Binaire que cette copie remplacerait, si elle est éligible : `install_target` sur
/// `current_exe()` canonicalisé (brut si la canonicalisation échoue, pour qu'un
/// ` (deleted)` reste refusé) et `$HOME` brut. Sous Windows : `nsis_install` sur
/// `current_exe()`. Toujours `None` ailleurs.
pub fn eligible_target() -> Option<PathBuf> {
    #[cfg(target_os = "linux")]
    {
        let exe = std::env::current_exe().ok()?;
        let exe = std::fs::canonicalize(&exe).unwrap_or(exe);
        let home = PathBuf::from(std::env::var_os("HOME")?);
        install_target(&exe, &home, cfg!(debug_assertions), super::settings::profile())
    }
    #[cfg(windows)]
    {
        let exe = std::env::current_exe().ok()?;
        nsis_install(&exe, cfg!(debug_assertions), super::settings::profile())
    }
    #[cfg(not(any(target_os = "linux", windows)))]
    None
}

/// Exécutable que le plugin mettrait à jour sous Windows, si cette copie est
/// éligible (réglage mis à part) : build release, aucun profil, et `uninstall.exe` à
/// côté de `exe`, marque d'une installation par le NSIS de Typocraft.
pub fn nsis_install(exe: &Path, debug: bool, profile: Option<&str>) -> Option<PathBuf> {
    if debug || profile.is_some() {
        return None;
    }
    let marker = exe.parent()?.join("uninstall.exe");
    marker.is_file().then(|| exe.to_path_buf())
}

/// Secondes de `TYPOCRAFT_UPDATE_DELAY`.
fn parse_delay(text: &str) -> Option<Duration> {
    text.trim().parse().ok().map(Duration::from_secs)
}

/// Lance le cycle de contrôle dans un thread à lui, depuis `.setup` : jamais sur le
/// thread principal ni pendant un appel IPC. `target` vient de `eligible_target` ;
/// `None` : une ligne de journal et rien d'autre. Sans effet hors Linux et Windows.
pub fn start(app: &tauri::AppHandle, target: Option<PathBuf>) {
    #[cfg(any(target_os = "linux", windows))]
    {
        let Some(target) = target else {
            eprintln!("typocraft: mise à jour : copie non installée, aucun contrôle");
            return;
        };
        // Windows : le plugin retrouve seul l'installation, seule l'éligibilité compte.
        #[cfg(windows)]
        let _ = target;
        // Windows : l'endpoint est celui du plugin, `TYPOCRAFT_UPDATE_URL` n'y sert pas.
        #[cfg(target_os = "linux")]
        let mut cfg = match UpdaterConfig::from_config(app.config()) {
            Ok(cfg) => cfg,
            Err(e) => {
                eprintln!("typocraft: mise à jour : {e}");
                return;
            }
        };
        #[cfg(target_os = "linux")]
        if let Some(url) = std::env::var("TYPOCRAFT_UPDATE_URL").ok().filter(|u| !u.is_empty()) {
            eprintln!("typocraft: mise à jour : manifeste de test {url}");
            cfg.endpoint = url;
            cfg.loopback_http = true;
        }
        let mut delay = FIRST_DELAY;
        if let Ok(text) = std::env::var("TYPOCRAFT_UPDATE_DELAY") {
            match parse_delay(&text) {
                Some(d) => {
                    eprintln!("typocraft: mise à jour : premier contrôle dans {} s (essai)", d.as_secs());
                    delay = d;
                }
                None => eprintln!("typocraft: mise à jour : TYPOCRAFT_UPDATE_DELAY ignoré : {text:?}"),
            }
        }
        let app = app.clone();
        let spawned = std::thread::Builder::new()
            .name("typocraft-update".into())
            .spawn(move || {
                #[cfg(target_os = "linux")]
                {
                    let current = Version::parse(env!("CARGO_PKG_VERSION")).expect("version de Cargo.toml");
                    run_cycles(&app, delay, |_, staged| {
                        check_once(&cfg, PLATFORM_KEY, &current, staged, &target)
                    });
                }
                #[cfg(windows)]
                run_cycles(&app, delay, check_windows);
            });
        if let Err(e) = spawned {
            eprintln!("typocraft: mise à jour : thread non lancé : {e}");
        }
    }
    #[cfg(not(any(target_os = "linux", windows)))]
    let _ = (app, target);
}

/// Réglage `auto_update`, relu sur le disque (vrai par défaut). `load_settings_from` et non
/// `load_settings` : ce dernier passerait par le trousseau Windows à chaque appel.
#[cfg(any(target_os = "linux", windows))]
fn auto_update_enabled() -> bool {
    super::settings::load_settings_from(&super::settings::settings_path()).auto_update
}

/// Boucle du thread de contrôle : le réglage est relu à chaque cycle, une ligne de
/// journal par cycle, et `update-ready` (la version en texte) après un succès.
/// `check` reçoit la version déjà préparée et rend celle qu'il vient de préparer.
#[cfg(any(target_os = "linux", windows))]
fn run_cycles(
    app: &tauri::AppHandle,
    delay: Duration,
    check: impl Fn(&tauri::AppHandle, Option<&Version>) -> Result<Option<Version>, UpdateError>,
) {
    use tauri::{Emitter, Manager};

    std::thread::sleep(delay);
    loop {
        let state = app.state::<UpdateState>();
        let enabled = auto_update_enabled();
        let step = state.step(enabled, |staged| check(app, staged));
        eprintln!("typocraft: mise à jour : {step}");
        if let Step::Staged(version) = &step {
            let _ = app.emit("update-ready", version.to_string());
        }
        std::thread::sleep(INTERVAL);
    }
}

/// Un contrôle Windows par le plugin : `check`, puis `download` (signature et
/// version signée vérifiées par le plugin, `requireSignedVersion`), octets gardés en
/// mémoire avec l'`Update` jusqu'à `install_staged`. Une version qui ne dépasse pas
/// celle déjà préparée n'est pas retéléchargée. `restart_after_install(false)` : la
/// nouvelle version ne tourne qu'au prochain démarrage.
#[cfg(windows)]
fn check_windows(
    app: &tauri::AppHandle,
    staged: Option<&Version>,
) -> Result<Option<Version>, UpdateError> {
    use tauri::{async_runtime::block_on, Manager};
    use tauri_plugin_updater::UpdaterExt;

    let updater = app
        .updater_builder()
        .restart_after_install(false)
        .timeout(TIMEOUT)
        .build()?;
    let Some(update) = block_on(updater.check())? else {
        return Ok(None);
    };
    let version = parse_version(&update.version).ok_or_else(|| {
        UpdateError::Plugin(format!("version annoncée illisible : {}", update.version)) // i18n: diagnostic
    })?;
    if staged.is_some_and(|s| version <= *s) {
        return Ok(None);
    }
    let bytes = block_on(update.download(|_, _| {}, || {}))?;
    *app.state::<UpdateState>().pending.lock().unwrap() = Some((update, bytes));
    Ok(Some(version))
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
    /// Signé pour 1.2.3 par la clé de test, mais sans en-tête ELF.
    const NOT_ELF: &[u8] = include_bytes!("../../tests/fixtures/update/not-elf.bin");
    const SIG_NOT_ELF: &str = include_str!("../../tests/fixtures/update/not-elf.bin.sig");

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
        assert!(!updater.loopback_http);
        config.plugins.0.remove("updater");
        assert_eq!(
            UpdaterConfig::from_config(&config),
            Err(UpdateError::Config("plugins.updater"))
        );
    }

    #[test]
    fn redirections_admises() {
        let asset = "https://release-assets.githubusercontent.com/github-production-release-asset/1";
        assert_eq!(follow_redirect(asset, 1, false), Ok(()));
        assert_eq!(follow_redirect(asset, MAX_REDIRECTS, false), Ok(()));
        assert_eq!(
            follow_redirect(asset, MAX_REDIRECTS + 1, false),
            Err(UpdateError::Redirects)
        );
        // Retour vers HTTP depuis HTTPS : refusé hors boucle locale.
        assert!(matches!(
            follow_redirect("http://github.com/x", 1, false),
            Err(UpdateError::Url(_))
        ));
        assert!(matches!(
            follow_redirect("http://127.0.0.1:8000/x", 1, false),
            Err(UpdateError::Url(_))
        ));
        assert_eq!(follow_redirect("http://127.0.0.1:8000/x", 1, true), Ok(()));
        assert!(matches!(
            follow_redirect("file:///etc/passwd", 1, true),
            Err(UpdateError::Url(_))
        ));
    }

    #[test]
    fn en_tete_elf_x86_64() {
        assert!(is_elf_x86_64(PAYLOAD));
        assert!(!is_elf_x86_64(NOT_ELF));
        // aarch64, 32 bits, gros-boutiste, tronqué.
        let mut arm = PAYLOAD.to_vec();
        arm[18] = 0xB7;
        assert!(!is_elf_x86_64(&arm));
        let mut elf32 = PAYLOAD.to_vec();
        elf32[4] = 1;
        assert!(!is_elf_x86_64(&elf32));
        let mut big = PAYLOAD.to_vec();
        big[5] = 2;
        assert!(!is_elf_x86_64(&big));
        assert!(!is_elf_x86_64(&PAYLOAD[..19]));
        // La signature de not-elf.bin est valide : seul l'en-tête le refuse.
        assert_eq!(verify(NOT_ELF, SIG_NOT_ELF, PUBKEY, &v("1.2.3")), Ok(()));
    }

    #[test]
    fn cycle_coupe_sans_controle() {
        let state = UpdateState::new(true);
        let step = state.step(false, |_| panic!("aucun contrôle quand le réglage est coupé"));
        assert_eq!(step, Step::Disabled);
        assert_eq!(state.status().staged, None);
    }

    #[test]
    fn cycle_garde_la_version_preparee() {
        let state = UpdateState::new(true);
        assert_eq!(state.step(true, |staged| {
            assert_eq!(staged, None);
            Ok(None)
        }), Step::UpToDate);

        assert_eq!(state.step(true, |_| Ok(Some(v("0.3.1")))), Step::Staged(v("0.3.1")));
        assert_eq!(state.status().staged.as_deref(), Some("0.3.1"));

        // Le contrôle suivant reçoit la version préparée ; une erreur ou un « à jour »
        // ne l'efface pas.
        let step = state.step(true, |staged| {
            assert_eq!(staged, Some(&v("0.3.1")));
            Err(UpdateError::TimedOut)
        });
        assert_eq!(step, Step::Failed(UpdateError::TimedOut));
        assert_eq!(state.step(true, |_| Ok(None)), Step::UpToDate);
        assert_eq!(state.status().staged.as_deref(), Some("0.3.1"));
    }

    #[test]
    fn etat_rend_version_courante_et_support() {
        let status = UpdateState::new(false).status();
        assert_eq!(status.current, env!("CARGO_PKG_VERSION"));
        assert!(!status.supported);
        assert_eq!(status.staged, None);
        let json = serde_json::to_string(&UpdateState::new(true).status()).unwrap();
        assert!(json.contains(r#""supported":true"#) && json.contains(r#""staged":null"#), "{json}");
    }

    #[test]
    fn delai_d_essai_en_secondes() {
        assert_eq!(parse_delay("2"), Some(Duration::from_secs(2)));
        assert_eq!(parse_delay(" 30\n"), Some(Duration::from_secs(30)));
        for bad in ["", "-1", "2.5", "deux"] {
            assert_eq!(parse_delay(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn journal_d_un_cycle() {
        assert_eq!(Step::UpToDate.to_string(), "à jour");
        assert_eq!(
            Step::Staged(v("0.3.1")).to_string(),
            "version 0.3.1 préparée pour le prochain démarrage"
        );
        assert_eq!(Step::Failed(UpdateError::Status(404)).to_string(), "réponse HTTP 404");
    }

    #[test]
    fn eligibilite_windows() {
        let dir = std::env::temp_dir().join(format!("typocraft_update_nsis_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("typocraft.exe");
        std::fs::write(&exe, b"exe").unwrap();
        // Sans `uninstall.exe` : copie portable ou binaire de build.
        assert_eq!(nsis_install(&exe, false, None), None);
        std::fs::write(dir.join("uninstall.exe"), b"nsis").unwrap();
        assert_eq!(nsis_install(&exe, false, None), Some(exe.clone()));
        assert_eq!(nsis_install(&exe, true, None), None);
        assert_eq!(nsis_install(&exe, false, Some("test")), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Réseau sur la boucle locale et disque, avec les fixtures signées pour 1.2.3.
    #[cfg(unix)]
    mod transfer {
        use super::*;
        use std::io::{BufRead, BufReader, Write};
        use std::net::TcpListener;
        use std::os::unix::fs::PermissionsExt;
        use std::sync::{Arc, Mutex};

        /// Serveur HTTP minimal : `route(base, chemin)` rend la réponse brute ;
        /// chaque chemin demandé est noté avant la réponse.
        struct Server {
            base: String,
            hits: Arc<Mutex<Vec<String>>>,
        }

        impl Server {
            fn start(route: impl Fn(&str, &str) -> Vec<u8> + Send + 'static) -> Self {
                Self::start_holding(Duration::ZERO, route)
            }

            /// Garde chaque connexion ouverte `hold` après la réponse : un corps plus
            /// court que son `Content-Length` laisse alors le client en attente.
            fn start_holding(
                hold: Duration,
                route: impl Fn(&str, &str) -> Vec<u8> + Send + 'static,
            ) -> Self {
                let listener = TcpListener::bind("127.0.0.1:0").unwrap();
                let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
                let hits = Arc::new(Mutex::new(Vec::new()));
                let (b, h) = (base.clone(), hits.clone());
                std::thread::spawn(move || {
                    for stream in listener.incoming() {
                        let Ok(stream) = stream else { continue };
                        let mut reader = BufReader::new(&stream);
                        let mut line = String::new();
                        if reader.read_line(&mut line).is_err() {
                            continue;
                        }
                        let path = line.split_whitespace().nth(1).unwrap_or("").to_owned();
                        // En-têtes lus en entier : fermer avec des octets non lus
                        // enverrait un RST au client.
                        loop {
                            let mut header = String::new();
                            match reader.read_line(&mut header) {
                                Ok(n) if n > 0 && header != "\r\n" => {}
                                _ => break,
                            }
                        }
                        h.lock().unwrap().push(path.clone());
                        let _ = (&stream).write_all(&route(&b, &path));
                        std::thread::sleep(hold);
                    }
                });
                Self { base, hits }
            }

            fn hits(&self, path: &str) -> usize {
                self.hits.lock().unwrap().iter().filter(|p| *p == path).count()
            }

            fn config(&self, path: &str) -> UpdaterConfig {
                UpdaterConfig {
                    pubkey: PUBKEY.to_owned(),
                    endpoint: format!("{}{path}", self.base),
                    loopback_http: true,
                }
            }
        }

        fn ok(body: &[u8]) -> Vec<u8> {
            let mut response = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            )
            .into_bytes();
            response.extend_from_slice(body);
            response
        }

        fn found(location: &str) -> Vec<u8> {
            format!("HTTP/1.1 302 Found\r\nLocation: {location}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                .into_bytes()
        }

        fn not_found() -> Vec<u8> {
            b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec()
        }

        fn manifest_json(version: &str, url: &str, signature: &str) -> Vec<u8> {
            format!(
                r#"{{"version":"{version}","platforms":{{"{PLATFORM_KEY}":{{"url":"{url}","signature":"{}"}}}}}}"#,
                signature.trim()
            )
            .into_bytes()
        }

        /// Comme une release GitHub : manifeste et binaire derrière une redirection
        /// `latest/download`, binaire servi par `/assets/bin`.
        fn release(signature: &'static str) -> Server {
            release_of(PAYLOAD, signature)
        }

        fn release_of(payload: &'static [u8], signature: &'static str) -> Server {
            Server::start(move |base, path| match path {
                "/latest/download/latest.json" => found(&format!("{base}/download/v1.2.3/latest.json")),
                "/download/v1.2.3/latest.json" => {
                    ok(&manifest_json("1.2.3", &format!("{base}/download/v1.2.3/bin"), signature))
                }
                "/download/v1.2.3/bin" => found(&format!("{base}/assets/bin")),
                "/assets/bin" => ok(payload),
                _ => not_found(),
            })
        }

        /// Dossier `.local/bin` d'un home temporaire, avec un ancien binaire en 0700.
        fn installed(name: &str) -> (PathBuf, PathBuf) {
            let home = std::env::temp_dir().join(format!("typocraft_update_{name}_{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&home);
            std::fs::create_dir_all(home.join(".local/bin")).unwrap();
            let target = home.join(".local/bin/typocraft");
            std::fs::write(&target, b"ancien").unwrap();
            std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o700)).unwrap();
            (home, target)
        }

        fn temporaries(target: &Path) -> Vec<String> {
            std::fs::read_dir(target.parent().unwrap())
                .unwrap()
                .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
                .filter(|n| n.starts_with("typocraft.") && n.ends_with(".tmp"))
                .collect()
        }

        #[test]
        fn mise_a_jour_faite() {
            let (home, target) = installed("ok");
            let server = release(SIG);
            // Le processus en cours garde son inode : un descripteur ouvert avant
            // le remplacement relit l'ancien contenu.
            let mut running = std::fs::File::open(&target).unwrap();

            let result = check_once(
                &server.config("/latest/download/latest.json"),
                PLATFORM_KEY,
                &v("1.2.2"),
                None,
                &target,
            );

            assert_eq!(result, Ok(Some(v("1.2.3"))));
            assert_eq!(std::fs::read(&target).unwrap(), PAYLOAD);
            let mode = std::fs::metadata(&target).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o755);
            assert_eq!(temporaries(&target), Vec::<String>::new());
            let mut old = Vec::new();
            running.read_to_end(&mut old).unwrap();
            assert_eq!(old, b"ancien");
            assert_eq!(server.hits("/assets/bin"), 1);
            let _ = std::fs::remove_dir_all(&home);
        }

        #[test]
        fn signature_fausse_binaire_intact() {
            let (home, target) = installed("sig");
            let server = release(SIG_OTHER_KEY);
            let err = check_once(
                &server.config("/latest/download/latest.json"),
                PLATFORM_KEY,
                &v("1.2.2"),
                None,
                &target,
            )
            .unwrap_err();
            assert!(matches!(err, UpdateError::Invalid(_)), "{err:?}");
            assert_eq!(server.hits("/assets/bin"), 1);
            assert_eq!(std::fs::read(&target).unwrap(), b"ancien");
            assert_eq!(temporaries(&target), Vec::<String>::new());
            let _ = std::fs::remove_dir_all(&home);
        }

        #[test]
        fn signe_mais_non_elf_binaire_intact() {
            // Fichier et signature authentiques, version comprise, mais pas un
            // exécutable Linux : l'installeur Windows sous l'entrée Linux.
            let (home, target) = installed("pe");
            let server = release_of(NOT_ELF, SIG_NOT_ELF);
            assert_eq!(
                check_once(
                    &server.config("/latest/download/latest.json"),
                    PLATFORM_KEY,
                    &v("1.2.2"),
                    None,
                    &target,
                ),
                Err(UpdateError::NotElf)
            );
            assert_eq!(server.hits("/assets/bin"), 1);
            assert_eq!(std::fs::read(&target).unwrap(), b"ancien");
            assert_eq!(temporaries(&target), Vec::<String>::new());
            let _ = std::fs::remove_dir_all(&home);
        }

        #[test]
        fn temporaires_orphelins_supprimes() {
            let (home, target) = installed("orphans");
            let dir = target.parent().unwrap();
            std::fs::write(dir.join("typocraft.4242.tmp"), b"interrompu").unwrap();
            std::fs::write(dir.join("typocraft.4242.7.tmp"), b"interrompu").unwrap();
            std::fs::write(dir.join("typocraft.notes.tmp"), b"autre").unwrap();
            std::fs::write(dir.join("ailleurs"), b"cible").unwrap();
            std::os::unix::fs::symlink("ailleurs", dir.join("typocraft.4243.tmp")).unwrap();

            replace_binary(PAYLOAD, &target).unwrap();

            assert!(!dir.join("typocraft.4242.tmp").exists());
            assert!(!dir.join("typocraft.4242.7.tmp").exists());
            // Un lien n'est jamais suivi ni supprimé, un nom hors motif reste.
            let link = std::fs::symlink_metadata(dir.join("typocraft.4243.tmp")).unwrap();
            assert!(link.file_type().is_symlink());
            assert_eq!(std::fs::read(dir.join("ailleurs")).unwrap(), b"cible");
            assert!(dir.join("typocraft.notes.tmp").exists());
            assert_eq!(std::fs::read(&target).unwrap(), PAYLOAD);
            let _ = std::fs::remove_dir_all(&home);
        }

        #[test]
        fn delai_depasse() {
            // En-têtes qui n'arrivent pas, puis corps interrompu au milieu.
            let server = Server::start_holding(Duration::from_secs(3), |_, path| match path {
                "/muet" => {
                    std::thread::sleep(Duration::from_secs(3));
                    not_found()
                }
                "/coupe" => b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\nConnection: close\r\n\r\ndix octets".to_vec(),
                _ => not_found(),
            });
            let quick = Duration::from_millis(500);
            assert_eq!(
                download_within(&format!("{}/coupe", server.base), 1024, true, quick),
                Err(UpdateError::TimedOut)
            );
            assert_eq!(
                download_within(&format!("{}/muet", server.base), 1024, true, quick),
                Err(UpdateError::TimedOut)
            );
        }

        #[test]
        fn version_non_superieure_rien_telecharge() {
            let (home, target) = installed("same");
            let server = release(SIG);
            let cfg = server.config("/latest/download/latest.json");
            assert_eq!(check_once(&cfg, PLATFORM_KEY, &v("1.2.3"), None, &target), Ok(None));
            let staged = v("1.2.3");
            assert_eq!(
                check_once(&cfg, PLATFORM_KEY, &v("1.0.0"), Some(&staged), &target),
                Ok(None)
            );
            assert_eq!(server.hits("/download/v1.2.3/latest.json"), 2);
            assert_eq!(server.hits("/download/v1.2.3/bin"), 0);
            assert_eq!(server.hits("/assets/bin"), 0);
            assert_eq!(std::fs::read(&target).unwrap(), b"ancien");
            let _ = std::fs::remove_dir_all(&home);
        }

        #[test]
        fn reponse_trop_grosse_binaire_intact() {
            let (home, target) = installed("big");
            let server = release(SIG);
            let cfg = server.config("/latest/download/latest.json");
            let limit = PAYLOAD.len() as u64 - 1;
            assert_eq!(
                check_with_limit(&cfg, PLATFORM_KEY, &v("1.2.2"), None, &target, limit),
                Err(UpdateError::TooLarge(limit))
            );
            assert_eq!(std::fs::read(&target).unwrap(), b"ancien");
            assert_eq!(temporaries(&target), Vec::<String>::new());
            let _ = std::fs::remove_dir_all(&home);
        }

        #[test]
        fn plafond_tenu_sans_content_length() {
            // Taille annoncée au-delà du plafond : refus sur les seuls en-têtes.
            // Corps sans `Content-Length` : refus à la lecture.
            let server = Server::start(|_, path| match path {
                "/annonce" => format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    MAX_BINARY + 1
                )
                .into_bytes(),
                "/flux" => {
                    let mut response = b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n".to_vec();
                    response.extend_from_slice(&[7; 4096]);
                    response
                }
                _ => not_found(),
            });
            assert_eq!(
                download(&format!("{}/annonce", server.base), MAX_BINARY, true),
                Err(UpdateError::TooLarge(MAX_BINARY))
            );
            assert_eq!(
                download(&format!("{}/flux", server.base), 1024, true),
                Err(UpdateError::TooLarge(1024))
            );
            assert_eq!(
                download(&format!("{}/flux", server.base), 4096, true).map(|b| b.len()),
                Ok(4096)
            );
        }

        #[test]
        fn statut_autre_que_200_refuse() {
            let server = Server::start(|_, _| not_found());
            assert_eq!(
                download(&format!("{}/absent", server.base), 1024, true),
                Err(UpdateError::Status(404))
            );
        }

        #[test]
        fn redirection_hors_boucle_locale_refusee() {
            let server = Server::start(|_, path| match path {
                "/latest.json" => found("http://example.invalid/latest.json"),
                _ => not_found(),
            });
            assert_eq!(
                download(&format!("{}/latest.json", server.base), 1024, true),
                Err(UpdateError::Url("http://example.invalid/latest.json".into()))
            );
            // HTTP vers la boucle locale refusé dès la première adresse sans
            // `loopback_http`.
            assert!(matches!(
                download(&format!("{}/latest.json", server.base), 1024, false),
                Err(UpdateError::Url(_))
            ));
            assert_eq!(server.hits("/latest.json"), 1);
        }

        #[test]
        fn boucle_de_redirections_bornee() {
            let server = Server::start(|base, _| found(&format!("{base}/boucle")));
            assert_eq!(
                download(&format!("{}/boucle", server.base), 1024, true),
                Err(UpdateError::Redirects)
            );
            // La première requête, puis MAX_REDIRECTS redirections suivies.
            assert_eq!(server.hits("/boucle"), MAX_REDIRECTS + 1);
        }

        #[test]
        fn eligibilite_de_la_copie() {
            let (home, target) = installed("target");
            let exe = std::fs::canonicalize(&target).unwrap();
            assert_eq!(install_target(&exe, &home, false, None), Some(exe.clone()));
            assert_eq!(install_target(&exe, &home, true, None), None);
            assert_eq!(install_target(&exe, &home, false, Some("dev")), None);
            let deleted = PathBuf::from(format!("{} (deleted)", exe.display()));
            assert_eq!(install_target(&deleted, &home, false, None), None);
            let other = home.join("typocraft");
            std::fs::write(&other, b"autre").unwrap();
            assert_eq!(install_target(&other, &home, false, None), None);

            // Binaire installé remplacé par un lien : refusé, que l'on compare le
            // lien ou sa cible.
            std::fs::remove_file(&target).unwrap();
            std::os::unix::fs::symlink(&other, &target).unwrap();
            assert_eq!(install_target(&target, &home, false, None), None);
            assert_eq!(install_target(&other, &home, false, None), None);

            // Binaire absent.
            std::fs::remove_file(&target).unwrap();
            assert_eq!(install_target(&exe, &home, false, None), None);
            let _ = std::fs::remove_dir_all(&home);
        }

        #[test]
        fn eligible_quand_local_est_un_lien() {
            // `~/.local -> etc/.local`, comme sur un poste aux dotfiles versionnés :
            // `current_exe()` rend le chemin réel.
            let home = std::env::temp_dir().join(format!("typocraft_update_link_{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&home);
            std::fs::create_dir_all(home.join("etc/.local/bin")).unwrap();
            std::os::unix::fs::symlink("etc/.local", home.join(".local")).unwrap();
            let real = home.join("etc/.local/bin/typocraft");
            std::fs::write(&real, b"ancien").unwrap();
            let exe = std::fs::canonicalize(home.join(".local/bin/typocraft")).unwrap();
            assert_eq!(install_target(&exe, &home, false, None), Some(exe.clone()));
            let _ = std::fs::remove_dir_all(&home);
        }
    }
}
