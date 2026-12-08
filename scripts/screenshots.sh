#!/bin/sh
# Captures des README : le binaire release ouvre un document fictif sur un écran X virtuel, une passe par langue.
# Sorties : docs/screenshots/{en,fr,es}.png (1360x940). SHOTS_EXTRA=1 ajoute la page de réglages et la palette de
# commandes de chaque langue dans src-tauri/target/screenshots-review/, pour la relecture.
#
#   docker compose --profile screenshots up --exit-code-from screenshots screenshots
set -eu

repo=$(cd "$(dirname "$0")/.." && pwd)
bin=$repo/src-tauri/target/release/typocraft
out=$repo/docs/screenshots
review=$repo/src-tauri/target/screenshots-review
[ -x "$bin" ] || { echo "binaire release absent : $bin" >&2; exit 1; }
mkdir -p "$out" "$review"
w=$(mktemp -d /tmp/screenshots.XXXXXX)

# Réseau de l'hôte : les sockets X de la session sont visibles ici. Numéro libre, puis taille vérifiée avant toute frappe.
n=150; while [ -e "/tmp/.X$n-lock" ] || grep -q "/tmp/.X11-unix/X$n\$" /proc/net/unix; do n=$((n+1)); done
export DISPLAY=":$n"
unset WAYLAND_DISPLAY LANGUAGE LC_ALL LC_MESSAGES
Xvfb "$DISPLAY" -screen 0 1360x940x24 -dpi 96 >"$w/x.log" 2>&1 & x=$!
i=
trap 'kill $i $x 2>/dev/null || true; rm -rf "$w"' EXIT
sleep 1
if ! kill -0 $x 2>/dev/null || ! xdpyinfo 2>/dev/null | grep -q 'dimensions: *1360x940 '; then
  echo "écran $DISPLAY inattendu" >&2; exit 1
fi
printf '# i3 config file (v4)\nfont pango:DejaVu Sans 8\ndefault_border none\n' >"$w/i3.conf"
i3 -c "$w/i3.conf" >"$w/i3.log" 2>&1 & i=$!
sleep 8

# note <fichier> <date> <titre> <première ligne> : une carte de la bibliothèque.
note() {
  printf '# %s\n\n%s\n' "$3" "$4" >"$1"
  touch -d "$2" "$1"
}

for code in en fr es; do
  d=$w/$code
  case $code in
    en)
      dir=$d/Orchard; doc=$dir/orchard-notes.md; t1=orchard; t2=recipes
      mkdir -p "$dir"
      n1=$dir/apple-tart.md; n2=$dir/pruning.md; n3=$dir/market.md
      note "$n1" '2026-09-12 18:05' 'Apple tart' 'Short crust, thin slices and a spoon of cider jelly.'
      note "$n2" '2026-09-03 08:30' 'Winter pruning' 'Open the centre of each tree and remove crossing wood.'
      note "$n3" '2026-08-27 10:15' 'Saturday market' 'Bring the folding table, the crates and some change.'
      ;;
    fr)
      dir=$d/Verger; doc=$dir/carnet-du-verger.md; t1=verger; t2=recettes
      mkdir -p "$dir"
      n1=$dir/tarte-aux-pommes.md; n2=$dir/taille.md; n3=$dir/marche.md
      note "$n1" '2026-09-12 18:05' 'Tarte aux pommes' 'Pâte brisée, tranches fines et une cuillère de gelée de cidre.'
      note "$n2" '2026-09-03 08:30' "Taille d'hiver" 'Ouvrir le centre de chaque arbre et ôter le bois qui se croise.'
      note "$n3" '2026-08-27 10:15' 'Marché du samedi' 'Prendre la table pliante, les caisses et de la monnaie.'
      ;;
    es)
      dir=$d/Huerto; doc=$dir/cuaderno-del-huerto.md; t1=huerto; t2=recetas
      mkdir -p "$dir"
      n1=$dir/tarta-de-manzana.md; n2=$dir/poda.md; n3=$dir/mercado.md
      note "$n1" '2026-09-12 18:05' 'Tarta de manzana' 'Masa quebrada, láminas finas y una cucharada de jalea de sidra.'
      note "$n2" '2026-09-03 08:30' 'Poda de invierno' 'Abrir el centro de cada árbol y quitar las ramas cruzadas.'
      note "$n3" '2026-08-27 10:15' 'Mercado del sábado' 'Llevar la mesa plegable, las cajas y monedas sueltas.'
      ;;
  esac
  cp "$repo/scripts/screenshots/sample.$code.md" "$doc"
  touch -d '2026-09-18 09:42' "$doc"

  # Profil neuf à chaque passe : l'état de départ est déterministe (mise en page détaillée, bibliothèque et plan ouverts,
  # thème clair). Ne pas envoyer Ctrl+Maj+M, qui basculerait en mise en page épurée.
  conf=$d/home/.config/markeditor-readme
  mkdir -p "$conf" "$d/run"; chmod 700 "$d/run"
  printf '{"%s":{"tags":["%s"],"starred":true},"%s":{"tags":["%s"],"starred":false},"%s":{"tags":["%s"],"starred":false}}\n' \
    "$doc" "$t1" "$n1" "$t2" "$n2" "$t1" >"$conf/notes-meta.json"

  HOME=$d/home XDG_RUNTIME_DIR=$d/run XDG_CONFIG_HOME=$d/home/.config XDG_DATA_HOME=$d/home/.local/share \
  XDG_CACHE_HOME=$d/home/.cache NO_AT_BRIDGE=1 LANG=C.UTF-8 \
  TYPOCRAFT_FOREGROUND=1 TYPOCRAFT_PROFILE=readme TYPOCRAFT_LANG=$code \
  BIN=$bin DOC=$doc LOG=$d/app.log OUT=$out/$code.png REVIEW=$review/$code dbus-run-session -- sh -euc '
    "$BIN" "$DOC" >"$LOG" 2>&1 & a=$!
    trap "kill $a 2>/dev/null || true" EXIT
    timeout 60 xdotool search --sync --onlyvisible --name Typocraft >/dev/null || { cat "$LOG" >&2; exit 1; }
    # La fenêtre est là avant son contenu : laisser le temps aux schémas et aux formules.
    sleep 12
    xdotool mousemove 5 935; sleep 1
    import -window root -strip "$OUT"
    if [ "${SHOTS_EXTRA:-}" = 1 ]; then
      # Cliquer dans le premier paragraphe : sans curseur dans le document, Ctrl+K reste sans effet ici.
      xdotool mousemove 1000 232 click 1; sleep 2; xdotool key ctrl+k; sleep 3
      import -window root -strip "$REVIEW-palette.png"
      xdotool key Escape; sleep 1
      xdotool key ctrl+comma; sleep 3
      import -window root -strip "$REVIEW-settings.png"
    fi'
  test -s "$out/$code.png"
  echo "capture $code : $out/$code.png"
done
