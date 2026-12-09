#!/usr/bin/env bash
# Construit la release et installe la commande typocraft pour l'utilisateur courant.
#
#   scripts/install-linux.sh              build release (docker compose) puis installation
#   scripts/install-linux.sh --no-build   installation du binaire déjà construit
#   scripts/install-linux.sh --release [vX.Y.Z]
#                                         installation sans compiler, depuis la dernière release
#                                         (ou la release vX.Y.Z), signature vérifiée par minisign
#
# Rien n'est écrit hors de ~/.local, et l'application par défaut des .md ne change pas.
set -euo pipefail

cd "$(dirname "$(readlink -f "$0")")/.."

usage() { echo "Usage : $0 [--no-build | --release [vX.Y.Z]]" >&2; exit 2; }

nobuild=0
release=0
tag=
while (( $# )); do
  case "$1" in
    --no-build) nobuild=1 ;;
    --release)
      release=1
      if [[ ${2-} && ${2-} != -* ]]; then
        [[ $2 =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || usage
        tag=$2
        shift
      fi ;;
    *) usage ;;
  esac
  shift
done
(( release && nobuild )) && usage
build=1
(( release || nobuild )) && build=0

bin="$HOME/.local/bin/typocraft"
apps="$HOME/.local/share/applications"
icon="$HOME/.local/share/icons/hicolor/128x128/apps/typocraft.png"
types=(text/markdown text/x-markdown)

src="src-tauri/target/release/typocraft"

if (( build )); then
  docker compose up --exit-code-from release release
fi

if (( release )); then
  # minisign d'abord : rien n'est téléchargé sans lui.
  if ! command -v minisign >/dev/null; then
    echo "minisign est requis pour vérifier la signature : sudo pacman -S minisign ou sudo apt install minisign" >&2
    exit 1
  fi

  asset=typocraft-linux-x86_64
  if [[ -n $tag ]]; then
    base="https://github.com/gnusam/typocraft/releases/download/$tag"
  else
    base="https://github.com/gnusam/typocraft/releases/latest/download"
  fi

  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  curl -fL --proto '=https' -o "$tmp/$asset" "$base/$asset"
  curl -fL --proto '=https' -o "$tmp/$asset.sig" "$base/$asset.sig"

  # Clé publique de l'application (tauri.conf.json) et .sig sont en base64 : minisign lit leur décodage.
  pub=$(sed -n 's/.*"pubkey": *"\([^"]*\)".*/\1/p' src-tauri/tauri.conf.json)
  if [[ -z $pub ]]; then
    echo "Clé publique introuvable dans src-tauri/tauri.conf.json" >&2
    exit 1
  fi
  printf '%s' "$pub" | base64 -d > "$tmp/updater.pub"
  base64 -d < "$tmp/$asset.sig" > "$tmp/$asset.minisig"
  if ! minisign -V -p "$tmp/updater.pub" -x "$tmp/$asset.minisig" -m "$tmp/$asset"; then
    echo "Signature invalide : rien n'est installé." >&2
    exit 1
  fi

  # Le commentaire de confiance est couvert par la signature : la version qu'il porte ne se falsifie pas.
  trusted=$(sed -n 's/^trusted comment: //p' "$tmp/$asset.minisig")
  re='(^|[[:space:]])version:([0-9]+\.[0-9]+\.[0-9]+)([[:space:]]|$)'
  if [[ ! $trusted =~ $re ]]; then
    echo "Le commentaire de confiance ne porte pas de version : rien n'est installé." >&2
    exit 1
  fi
  signed=${BASH_REMATCH[2]}
  if [[ -n $tag && $signed != "${tag#v}" ]]; then
    echo "Version signée $signed, release demandée $tag : rien n'est installé." >&2
    exit 1
  fi
  echo "Version signée : $signed"
  src="$tmp/$asset"
fi

# Relevé avant l'installation : déclarer des types MIME ne doit pas changer l'application par défaut.
declare -A avant
for t in "${types[@]}"; do avant[$t]=$(xdg-mime query default "$t"); done

# Copie puis renommage : pas d'erreur « Text file busy » si l'application tourne.
install -Dm755 "$src" "$bin.new"
mv -f "$bin.new" "$bin"
install -Dm644 src-tauri/icons/128x128.png "$icon"

mkdir -p "$apps"
cat > "$apps/typocraft.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Typocraft
Comment=Markdown editor
Comment[fr]=Éditeur Markdown
Comment[es]=Editor de Markdown
Exec=$bin %F
Icon=typocraft
Terminal=false
Categories=Office;TextEditor;
MimeType=text/markdown;text/x-markdown;
StartupWMClass=Typocraft
EOF

if command -v update-desktop-database >/dev/null; then
  update-desktop-database "$apps"
fi

for t in "${types[@]}"; do
  if [[ -n ${avant[$t]} && $(xdg-mime query default "$t") != "${avant[$t]}" ]]; then
    xdg-mime default "${avant[$t]}" "$t"
  fi
done

echo "Binaire : $bin"
echo "Entrée  : $apps/typocraft.desktop"
echo "Icône   : $icon"
for t in "${types[@]}"; do
  defaut=$(xdg-mime query default "$t")
  echo "Défaut $t : ${defaut:-aucun}"
done
