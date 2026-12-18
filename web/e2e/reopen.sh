#!/bin/sh
# Copie temporaire de run.sh qui lance reopen.mjs (non versionnée).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
export E2E_BIN="${E2E_BIN:-$here/../../src-tauri/target/debug/typocraft}"
export E2E_OUT="${E2E_OUT:-$here/../../.explore}"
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
  exit 2
}
next=87
for dpi in ${E2E_DPI:-96}; do
  work=$(mktemp -d)
  n=$(free_display $next)
  next=$((n + 1))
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
  [ $ok -eq 1 ] || { kill $xvfb 2>/dev/null; exit 2; }
  echo "Xft.dpi: $dpi" | xrdb -merge
  mkdir -p "$work/home" "$work/run"
  chmod 700 "$work/run"
  printf '# i3 config file (v4)\nfont pango:DejaVu Sans 8\n' >"$work/i3.conf"
  echo "== DPI $dpi, écran :$n"
  HOME="$work/home" XDG_RUNTIME_DIR="$work/run" XDG_CACHE_HOME="$work/home/.cache" \
    i3 -c "$work/i3.conf" >"$work/i3.log" 2>&1 &
  i3pid=$!
  for _ in $(seq 300); do
    xprop -root _NET_SUPPORTING_WM_CHECK 2>/dev/null | grep -q 'window id' && break
    sleep 0.1
  done
  HOME="$work/home" XDG_RUNTIME_DIR="$work/run" XDG_CONFIG_HOME="$work/home/.config" \
    XDG_DATA_HOME="$work/home/.local/share" XDG_CACHE_HOME="$work/home/.cache" NO_AT_BRIDGE=1 \
    E2E_DPI="$dpi" E2E_WORK="$work" dbus-run-session -- node "$here/reopen.mjs" || true
  kill $i3pid $xvfb 2>/dev/null || true
  wait $i3pid $xvfb 2>/dev/null || true
done
