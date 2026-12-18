<div align="center">

# Typocraft

**Un éditeur Markdown WYSIWYG qui ne touche pas à votre source.**

Écrivez sur la page rendue, gardez de simples fichiers `.md`. Construit avec Tauri 2 et Rust.

[English](README.md) | Français | [Español](README.es.md)

<img src="docs/screenshots/fr.png" alt="Typocraft affiche la bibliothèque de notes, le plan et un document rendu avec un diagramme, un tableau, un encadré, des tâches et une formule">

</div>

## Fonctionnalités

### Écrire

- Éditez directement dans le document rendu, ou passez en mode source.
- L'enregistrement ne reformate pas votre Markdown : les diffs ne montrent que ce que vous avez changé.
- Onglets, plan, rechercher et remplacer, palette de commandes.
- Mise en page épurée ou détaillée, mode concentration, lecture seule, thèmes clair et sombre.

### Afficher

- Tableaux, listes de tâches, notes de bas de page et encadrés `> [!NOTE]` à la manière de GitHub.
- Diagrammes Mermaid, formules KaTeX, blocs de code colorés.
- Seuls les blocs proches de la zone visible sont dans la page, ce qui garde les longs documents légers.

### Protéger vos fichiers

- Les changements faits par d'autres programmes sont rechargés. Si vous avez des modifications non enregistrées, vous choisissez la version qui l'emporte.
- Historique local des versions et corbeille intégrée à l'application.
- Un dossier de fichiers Markdown sert de bibliothèque de notes, avec une arborescence dépliable des sous-dossiers, un filtre fuzzy par nom de fichier, des tags et des favoris.
- Les images collées sont enregistrées dans un dossier `<nom>.assets` à côté du document.
- Synchronisation facultative avec un stockage compatible S3. Un conflit donne une copie séparée, jamais un écrasement silencieux.
- Export en HTML ou PNG.

### Raccourcis

| Touches | Action |
| --- | --- |
| `Ctrl+K` | Palette de commandes |
| `Ctrl+E` | Mode source |
| `Ctrl+Shift+M` | Mise en page épurée ou détaillée |
| `Ctrl+Shift+O` | Plan |
| `Ctrl+B` | Gras |
| `Ctrl+I` | Italique |
| `Ctrl+Shift+X` | Barré |
| `` Ctrl+Shift+` `` | Code en ligne |
| `Ctrl+Shift+K` | Lien |
| `F8` | Mode concentration |

## Installation

Typocraft existe pour Linux et Windows, tous deux en x86_64. Chaque release est publiée sur [GitHub Releases](https://github.com/gnusam/typocraft/releases) avec des binaires signés.

### Linux, depuis une release

Cette méthode installe sous `~/.local` le binaire signé de la dernière release, sans rien compiler.

Il vous faut :

- À l'exécution : `webkit2gtk-4.1`, `gtk3`, `libsoup3`, `glib2`, `cairo`, `gdk-pixbuf2`, `dbus`, `wayland` (noms des paquets Arch).
- Pour les dialogues de fichiers : `xdg-desktop-portal` avec un backend tel que GTK ou KDE.
- Pour le script d'installation : `xdg-utils`, `curl` et `minisign` (`sudo pacman -S minisign` ou `sudo apt install minisign`), qui vérifie la signature avant toute installation.
- `~/.local/bin` dans votre `PATH`.

```bash
git clone https://github.com/gnusam/typocraft.git
cd typocraft
scripts/install-linux.sh --release            # dernière release
scripts/install-linux.sh --release v0.3.0     # ou une version donnée
```

Ouvrez ensuite des fichiers, ou un dossier pour l'utiliser comme bibliothèque de notes :

```bash
typocraft notes.md todo.md
typocraft ~/notes
```

L'installeur ajoute Typocraft à « Ouvrir avec » pour les fichiers Markdown et ne change pas votre application par défaut. Les logs vont dans `~/.cache/typocraft/typocraft.log` ; définissez `TYPOCRAFT_FOREGROUND=1` pour garder l'application attachée au terminal.

### Linux, depuis les sources

Le build tourne dans Docker : il ne faut ni Node.js ni Rust sur votre machine. Les prérequis d'exécution sont ceux ci-dessus, plus Docker avec Compose et Buildx, lancé par un utilisateur d'UID 1000.

```bash
git clone https://github.com/gnusam/typocraft.git
cd typocraft
docker buildx bake --allow=network.host dev   # image de build, une seule fois
scripts/install-linux.sh                      # build release, installé sous ~/.local
```

### Windows

Téléchargez `typocraft-windows-x86_64-setup.exe` depuis la [dernière release](https://github.com/gnusam/typocraft/releases/latest/download/typocraft-windows-x86_64-setup.exe) et lancez-le. L'installeur travaille par utilisateur et ne demande aucun droit d'administrateur.

L'installeur n'est pas signé par un certificat Authenticode : SmartScreen vous avertit au premier lancement. Cliquez sur « Informations complémentaires », puis sur « Exécuter quand même ». Les mises à jour sont signées à part et vérifiées par Typocraft lui-même.

## Mises à jour

Typocraft cherche une nouvelle release 60 secondes après son lancement, puis toutes les 6 heures. Une nouvelle version est téléchargée en silence, sa signature est vérifiée, et une petite notice vous prévient qu'elle est prête. Elle s'ouvre au prochain démarrage : un document ouvert n'est donc jamais interrompu. Sous Windows, la mise à jour s'installe à la fermeture de l'application.

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#333333", "primaryTextColor": "#ffffff", "primaryBorderColor": "#F5A623", "lineColor": "#F5A623", "clusterBkg": "#FFF8EC", "clusterBorder": "#F5A623", "titleColor": "#333333", "background": "#ffffff", "textColor": "#333333", "secondaryColor": "#FFF8EC", "secondaryTextColor": "#333333", "tertiaryColor": "#ffffff", "tertiaryTextColor": "#333333", "edgeLabelBackground": "#ffffff", "labelBackground": "#ffffff", "fontFamily": "system-ui, sans-serif"}, "themeCSS": ".edgeLabel, .edgeLabel p, .edgeLabel span, .edgeLabel div { color: #333333 !important; background: #ffffff !important; } .edgeLabel rect, .edgeLabel foreignObject div { fill: #ffffff !important; background: #ffffff !important; }"}}%%
flowchart TB
    subgraph PU["Publication"]
        TG["Tag<br/>vX.Y.Z"]:::main
        CI["La CI construit<br/>et signe"]:::worker
        RL["Release<br/>GitHub"]:::lead
    end
    subgraph PC["Votre machine"]
        CK["Contrôle au lancement,<br/>puis toutes les 6 h"]:::main
        VF["Signature<br/>vérifiée"]:::worker
        RP["Binaire<br/>remplacé"]:::worker
        RS["Nouvelle version au<br/>prochain démarrage"]:::lead
    end
    TG --> CI --> RL --> CK --> VF --> RP --> RS
    classDef worker fill:#333333,stroke:#F5A623,color:#ffffff,stroke-width:2px;
    classDef lead fill:#F5A623,stroke:#333333,color:#333333,stroke-width:2px;
    classDef main fill:#FFF8EC,stroke:#F5A623,color:#333333,stroke-width:1px;
```

- Les binaires sont signés, et rien n'est écrit sur le disque avant qu'une signature soit valide. Une mise à jour qui échoue laisse la version installée intacte et est retentée au contrôle suivant.
- Sous Linux, seule la copie `~/.local/bin/typocraft` se met à jour. Un build de développement, un binaire lancé depuis un autre endroit ou une copie démarrée avec un profil ne se met jamais à jour.
- Pour désactiver les mises à jour, utilisez la catégorie « Mises à jour » des réglages. La même page affiche la version installée et la version éventuelle qui attend le prochain démarrage.
- Si une version ne démarre plus, réinstallez-en une connue par `scripts/install-linux.sh --release vX.Y.Z` (ou `scripts/install-linux.sh` pour construire depuis les sources). Sous Windows, relancez l'installeur de cette release.

## Développement

Tout passe par Compose, avec la même image de build.

```bash
docker compose up --exit-code-from test test    # types, build web, tests front et Rust
docker compose up --exit-code-from build build  # binaire de debug
docker compose up --exit-code-from e2e e2e      # vraies frappes sur un écran X virtuel
```

## Architecture

La partie Rust détient le document : texte source, index des blocs et historique d'annulation. La webview ne dessine que les blocs à l'écran et renvoie les modifications.

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#333333", "primaryTextColor": "#ffffff", "primaryBorderColor": "#F5A623", "lineColor": "#F5A623", "clusterBkg": "#FFF8EC", "clusterBorder": "#F5A623", "titleColor": "#333333", "textColor": "#333333", "fontFamily": "system-ui, sans-serif"}}}%%
flowchart TB
    subgraph WEB["Webview, TypeScript"]
        direction TB
        V["Défilement<br/>virtuel"]:::box
        I["Saisie et<br/>curseur"]:::box
        P["Panneaux, diagrammes<br/>et formules"]:::box
    end
    IPC["IPC Tauri"]:::bridge
    subgraph CORE["Rust"]
        direction TB
        M["Modèle de document<br/>et rendu"]:::box
        S["Fichiers, historique,<br/>corbeille et notes"]:::box
        X["Export HTML<br/>et synchro S3"]:::box
    end
    WEB <--> IPC
    IPC <--> CORE
    classDef box fill:#333333,stroke:#F5A623,color:#ffffff,stroke-width:2px;
    classDef bridge fill:#F5A623,stroke:#333333,color:#333333,stroke-width:2px;
```

## État du projet

L'interface existe en français, en anglais et en espagnol. Elle suit la langue du système, et passe en anglais pour toute autre langue ; vous pouvez en choisir une dans les réglages, le changement s'applique au prochain démarrage de Typocraft. Linux est la seule plateforme sur laquelle ce fork est utilisé et essayé. Le code macOS et Windows hérité de l'amont est toujours là, mais n'a pas été essayé ici. L'export PDF direct n'existe que dans le code Windows et ne fonctionne pas sous Linux.

## Crédits et licence

Typocraft est un fork de [MarkEditor](https://github.com/laoertongxue/MarkEditor). Licence MIT, voir [LICENSE](LICENSE).
