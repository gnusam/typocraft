#!/usr/bin/env bash
# Construit la release et installe la commande typocraft pour l'utilisateur courant.
#
#   scripts/install-linux.sh              build release (docker compose) puis installation
#   scripts/install-linux.sh --no-build   installation du binaire déjà construit
#
# Rien n'est écrit hors de ~/.local, et l'application par défaut des .md ne change pas.
set -euo pipefail

cd "$(dirname "$(readlink -f "$0")")/.."

build=1
case "${1-}" in
  "") ;;
  --no-build) build=0 ;;
  *) echo "Usage : $0 [--no-build]" >&2; exit 2 ;;
esac

bin="$HOME/.local/bin/typocraft"
apps="$HOME/.local/share/applications"
icon="$HOME/.local/share/icons/hicolor/128x128/apps/typocraft.png"
types=(text/markdown text/x-markdown)

if (( build )); then
  docker compose up --exit-code-from release release
fi

# Relevé avant l'installation : déclarer des types MIME ne doit pas changer l'application par défaut.
declare -A avant
for t in "${types[@]}"; do avant[$t]=$(xdg-mime query default "$t"); done

# Copie puis renommage : pas d'erreur « Text file busy » si l'application tourne.
install -Dm755 src-tauri/target/release/typocraft "$bin.new"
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
