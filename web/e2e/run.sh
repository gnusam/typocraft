#!/bin/sh
# Tests de bout en bout de l'édition et des lignes vides : l'application compilée tourne sur un écran X virtuel
# (Xvfb + i3, comme sur le poste) et reçoit de vraies frappes par xdotool. Une passe par DPI.
#
#   docker compose up e2e                (compile puis lance ce script)
#   web/e2e/run.sh                       (dans le container dev, binaire déjà compilé)
#
# Le container partage le réseau de l'hôte, donc ses sockets X abstraites : l'écran est pris
# sur un numéro qu'aucun serveur X de l'hôte n'annonce, puis reconnu à sa taille avant toute
# frappe. Sans cette vérification, xdotool pourrait viser l'écran réel de l'utilisateur.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
export E2E_BIN="${E2E_BIN:-$here/../../src-tauri/target/debug/typocraft}"
# En release l'app se détache : le test tuerait le lanceur et garderait la même instance d'un cas à l'autre.
export TYPOCRAFT_FOREGROUND=1
[ -x "$E2E_BIN" ] || { echo "binaire absent : $E2E_BIN" >&2; exit 2; }
# Taille inhabituelle : c'est elle qui prouve qu'on parle à notre Xvfb.
size=1600x1000

free_display() {
  n=$1
  while [ $n -lt 300 ]; do
    if [ ! -e /tmp/.X$n-lock ] && ! grep -q "/tmp/.X11-unix/X$n\$" /proc/net/unix; then
      echo $n
      return
    fi
    n=$((n + 1))
  done
  echo "aucun numéro d'écran libre" >&2
  exit 2
}

status=0
# Un numéro neuf à chaque passe : un client de la passe précédente ne retombe pas sur l'écran.
next=87
for dpi in ${E2E_DPI:-84 144}; do
  work=$(mktemp -d)
  n=$(free_display $next)
  next=$((n + 1))
  # -noreset : sans lui, Xvfb se réinitialise quand son dernier client part (xdpyinfo, xrdb),
  # efface les ressources posées et peut couper i3 en plein démarrage.
  Xvfb :$n -screen 0 ${size}x24 -dpi "$dpi" -nolisten tcp -noreset >"$work/xvfb.log" 2>&1 &
  xvfb=$!
  export DISPLAY=:$n
  ok=0
  for _ in $(seq 50); do
    if kill -0 $xvfb 2>/dev/null && xdpyinfo 2>/dev/null | grep -q "dimensions: *$size pixels"; then
      ok=1
      break
    fi
    sleep 0.1
  done
  if [ $ok -ne 1 ]; then
    echo "Xvfb :$n n'a pas démarré ou ce n'est pas le nôtre" >&2
    cat "$work/xvfb.log" >&2
    kill $xvfb 2>/dev/null || true
    exit 2
  fi
  # Comme sur le poste : GTK, donc la webview, prend son échelle (dpi / 96) dans Xft.dpi.
  echo "Xft.dpi: $dpi" | xrdb -merge
  mkdir -p "$work/home" "$work/run"
  chmod 700 "$work/run"
  printf '# i3 config file (v4)\nfont pango:DejaVu Sans 8\n' >"$work/i3.conf"
  echo "== DPI $dpi, écran :$n"
  # i3 met plusieurs secondes au premier lancement (fontconfig remplit son cache dans le HOME
  # neuf). Prêt quand la racine désigne sa fenêtre : « window id », car le message d'absence de
  # l'atome (« no such atom on any window ») contient aussi « window ».
  HOME="$work/home" XDG_RUNTIME_DIR="$work/run" XDG_CACHE_HOME="$work/home/.cache" \
    i3 -c "$work/i3.conf" >"$work/i3.log" 2>&1 &
  i3pid=$!
  for _ in $(seq 300); do
    xprop -root _NET_SUPPORTING_WM_CHECK 2>/dev/null | grep -q 'window id' && break
    kill -0 $i3pid 2>/dev/null || break
    sleep 0.1
  done
  if ! xprop -root _NET_SUPPORTING_WM_CHECK 2>/dev/null | grep -q 'window id'; then
    echo "i3 ne démarre pas, traces dans $work" >&2
    ps -eo pid,stat,etime,args | grep "[i]3 -c" >&2 || true
    status=1
  else
    # E2E_SCRIPTS=lignes-vides : ce seul script, pour itérer.
    for script in ${E2E_SCRIPTS:-edition lignes-vides}; do
      if ! HOME="$work/home" XDG_RUNTIME_DIR="$work/run" XDG_CONFIG_HOME="$work/home/.config" \
        XDG_DATA_HOME="$work/home/.local/share" XDG_CACHE_HOME="$work/home/.cache" NO_AT_BRIDGE=1 \
        E2E_DPI="$dpi" E2E_WORK="$work" dbus-run-session -- node "$here/$script.mjs"; then
        status=1
        echo "échec de $script à $dpi dpi, traces dans $work" >&2
      fi
    done
  fi
  kill $i3pid $xvfb 2>/dev/null || true
  wait $i3pid $xvfb 2>/dev/null || true
done
exit $status
