//! Langue de l'interface (fr, en, es), résolue une seule fois par processus.
//!
//! Le front la reçoit par l'init script de [`plugin`] ; un changement du réglage
//! `language` ne prend effet qu'au démarrage suivant.

use std::sync::OnceLock;

use super::settings;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Lang {
    Fr,
    En,
    Es,
}

impl Lang {
    pub fn code(self) -> &'static str {
        match self {
            Lang::Fr => "fr",
            Lang::En => "en",
            Lang::Es => "es",
        }
    }

    pub fn from_code(code: &str) -> Option<Lang> {
        match code {
            "fr" => Some(Lang::Fr),
            "en" => Some(Lang::En),
            "es" => Some(Lang::Es),
            _ => None,
        }
    }
}

/// Langue du processus. Sous `cfg(test)`, toujours le français, sans rien lire.
pub fn lang() -> Lang {
    if cfg!(test) {
        return Lang::Fr;
    }
    static LANG: OnceLock<Lang> = OnceLock::new();
    *LANG.get_or_init(|| {
        resolve(
            std::env::var("TYPOCRAFT_LANG").ok().as_deref(),
            &settings::stored_language(),
            |name| std::env::var(name).ok(),
        )
    })
}

/// `TYPOCRAFT_LANG`, puis le réglage, puis la locale système, puis l'anglais.
fn resolve(over: Option<&str>, setting: &str, var: impl Fn(&str) -> Option<String>) -> Lang {
    over.and_then(Lang::from_code)
        .or_else(|| Lang::from_code(setting))
        .or_else(|| system_lang(var))
        .unwrap_or(Lang::En)
}

/// Les entrées de `LANGUAGE`, puis la première variable non vide parmi `LC_ALL`,
/// `LC_MESSAGES` et `LANG`. `C` et `POSIX` n'ont pas de préfixe pris en charge.
fn system_lang(var: impl Fn(&str) -> Option<String>) -> Option<Lang> {
    let language = var("LANGUAGE").unwrap_or_default();
    let locale = ["LC_ALL", "LC_MESSAGES", "LANG"]
        .into_iter()
        .find_map(|name| var(name).filter(|v| !v.is_empty()))
        .unwrap_or_default();
    let found = language.split(':').chain([locale.as_str()]).find_map(|candidate| {
        let prefix = candidate.split(['_', '.', '@', '-']).next().unwrap_or_default();
        Lang::from_code(&prefix.to_ascii_lowercase())
    });
    found
}

/// Pose `window.__TYPOCRAFT_LANG__` avant tout script de page, à chaque chargement.
pub fn plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("i18n")
        .js_init_script(format!("window.__TYPOCRAFT_LANG__ = \"{}\"", lang().code()))
        .build()
}

/// Message en trois langues, rendu en `String` par `format!`. Les arguments après
/// `;` servent les `{}` positionnels ; les captures `{nom}` passent telles quelles.
#[macro_export]
macro_rules! tr {
    (fr: $fr:literal, en: $en:literal, es: $es:literal $(,)? $(; $($arg:expr),+ $(,)?)?) => {
        match $crate::app::i18n::lang() {
            $crate::app::i18n::Lang::Fr => format!($fr $($(, $arg)+)?),
            $crate::app::i18n::Lang::En => format!($en $($(, $arg)+)?),
            $crate::app::i18n::Lang::Es => format!($es $($(, $arg)+)?),
        }
    };
}

/// Texte en trois langues pour les tables `const` (menu natif).
#[derive(Clone, Copy, Debug)]
pub struct L {
    pub fr: &'static str,
    pub en: &'static str,
    pub es: &'static str,
}

impl L {
    /// Séparateur : pas de texte.
    pub const NONE: L = L { fr: "", en: "", es: "" };

    pub fn get(&self) -> &'static str {
        match lang() {
            Lang::Fr => self.fr,
            Lang::En => self.en,
            Lang::Es => self.es,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn resolve_env(over: Option<&str>, setting: &str, env: &[(&str, &str)]) -> Lang {
        resolve(over, setting, |name| {
            env.iter().find(|(k, _)| *k == name).map(|(_, v)| v.to_string())
        })
    }

    #[test]
    fn variable_puis_reglage_puis_locale() {
        let env = [("LANG", "es_ES.UTF-8")];
        assert_eq!(resolve_env(Some("fr"), "en", &env), Lang::Fr);
        for bad in ["", "de", "FR", "fr_FR"] {
            assert_eq!(resolve_env(Some(bad), "en", &env), Lang::En, "{bad:?}");
        }
        assert_eq!(resolve_env(None, "fr", &env), Lang::Fr);
        assert_eq!(resolve_env(None, "", &env), Lang::Es);
        assert_eq!(resolve_env(None, "de", &env), Lang::Es);
    }

    #[test]
    fn locale_systeme() {
        let locale = |env: &[(&str, &str)]| resolve_env(None, "", env);
        assert_eq!(locale(&[("LANGUAGE", "de:es_AR:fr"), ("LANG", "fr_FR.UTF-8")]), Lang::Es);
        assert_eq!(locale(&[("LANGUAGE", "de"), ("LANG", "fr_FR.UTF-8")]), Lang::Fr);
        assert_eq!(locale(&[("LANG", "fr_FR.UTF-8")]), Lang::Fr);
        assert_eq!(locale(&[("LANG", "es_ES@euro")]), Lang::Es);
        assert_eq!(locale(&[("LANG", "FR-CA")]), Lang::Fr);
        assert_eq!(locale(&[("LC_ALL", ""), ("LC_MESSAGES", "es_ES"), ("LANG", "fr_FR")]), Lang::Es);
        for none in ["C", "C.UTF-8", "POSIX", "de_DE.UTF-8"] {
            assert_eq!(locale(&[("LC_ALL", none), ("LANG", "fr_FR")]), Lang::En, "{none:?}");
        }
        assert_eq!(locale(&[]), Lang::En);
    }

    #[test]
    fn tr_avec_captures_et_arguments() {
        let path = "a.md";
        assert_eq!(
            crate::tr!(fr: "Fichier {path}", en: "File {path}", es: "Archivo {path}"),
            "Fichier a.md"
        );
        assert_eq!(
            crate::tr!(
                fr: "{path} : erreur {} sur {}",
                en: "{path}: error {} of {}",
                es: "{path}: error {} de {}";
                400 + 4, path.len(),
            ),
            "a.md : erreur 404 sur 4"
        );
    }
}
