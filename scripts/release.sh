#!/usr/bin/env bash
# Change de version, commite et pose le tag, ou vérifie que les cinq fichiers sont d'accord.
#
#   scripts/release.sh X.Y.Z               met à jour, contrôle, commite « chore(release): vX.Y.Z », tag annoté vX.Y.Z
#   scripts/release.sh --no-commit X.Y.Z   met à jour les cinq fichiers, sans commit ni tag
#   scripts/release.sh --check [vX.Y.Z]    vérifie l'accord des cinq fichiers (et du tag donné), pour la CI
#
# Rien n'est poussé : les deux commandes de push sont affichées. Bash, sed et grep seulement.
set -euo pipefail

cd "$(dirname "$(readlink -f "$0")")/.."

usage() { echo "Usage : $0 [--no-commit] X.Y.Z | $0 --check [vX.Y.Z]" >&2; exit 2; }
fail() { echo "release.sh : $*" >&2; exit 1; }

# Les cinq fichiers qui portent la version, et le repérage de la ligne à lire ou à remplacer.
files=(package.json package-lock.json src-tauri/Cargo.toml src-tauri/Cargo.lock src-tauri/tauri.conf.json)

# Numéros de ligne de chaque valeur, dans l'ordre : package.json, package-lock.json (racine puis
# packages[""]), Cargo.toml, Cargo.lock, tauri.conf.json.
locate() {
  local n
  n=$(grep -n -m1 '"version"' package.json | cut -d: -f1); echo "package.json $n"
  grep -n -m2 '"version"' package-lock.json | cut -d: -f1 | sed 's/^/package-lock.json /'
  n=$(sed -n '/^\[package\]/,/^\[/{/^version = /{=;q}}' src-tauri/Cargo.toml); echo "src-tauri/Cargo.toml $n"
  n=$(grep -n -m1 '^name = "typocraft"$' src-tauri/Cargo.lock | cut -d: -f1); echo "src-tauri/Cargo.lock $((n + 1))"
  n=$(grep -n -m1 '"version"' src-tauri/tauri.conf.json | cut -d: -f1); echo "src-tauri/tauri.conf.json $n"
}

# Version portée par la ligne : la première chaîne qui commence par un chiffre.
read_versions() {
  local f n
  while read -r f n; do
    sed -n "${n}s/.*\"\([0-9][^\"]*\)\".*/${f//\//\\/} \1/p" "$f"
  done < <(locate)
}

# Les cinq valeurs sont-elles d'accord ? Sinon, liste et échec.
check_agree() {
  local list
  list=$(read_versions)
  if [ "$(wc -l <<<"$list")" -ne 6 ] || [ "$(cut -d' ' -f2 <<<"$list" | sort -u | wc -l)" -ne 1 ]; then
    echo "release.sh : les fichiers ne portent pas la même version :" >&2
    sed 's/^/  /' <<<"$list" >&2
    exit 1
  fi
  cut -d' ' -f2 <<<"$list" | head -n1
}

case "${1-}" in
  --check)
    [ $# -le 2 ] || usage
    version=$(check_agree)
    if [ -n "${2-}" ] && [ "$2" != "v$version" ]; then
      fail "le tag $2 ne correspond pas à la version des fichiers (v$version)"
    fi
    echo "version $version : cinq fichiers d'accord${2:+, tag $2 conforme}"
    exit 0
    ;;
  --no-commit) commit=0; shift ;;
  *) commit=1 ;;
esac

[ $# -eq 1 ] || usage
new=$1
[[ $new =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "version « $new » hors du format MAJ.MIN.PATCH"

if (( commit )); then
  [ -z "$(git status --porcelain --untracked-files=no)" ] || fail "arbre modifié : committer ou annuler d'abord"
  git var GIT_AUTHOR_IDENT >/dev/null || fail "identité git introuvable (user.name, user.email ou GIT_AUTHOR_*)"
  git var GIT_COMMITTER_IDENT >/dev/null || fail "identité git introuvable (user.name, user.email ou GIT_COMMITTER_*)"
fi

current=$(check_agree)
[ "$new" != "$current" ] && [ "$(printf '%s\n%s\n' "$current" "$new" | sort -V | tail -n1)" = "$new" ] \
  || fail "la version $new n'est pas supérieure à l'actuelle ($current)"
if git rev-parse -q --verify "refs/tags/v$new" >/dev/null; then fail "le tag v$new existe déjà"; fi

while read -r f n; do
  sed -i "${n}s/\"[0-9][^\"]*\"/\"$new\"/" "$f"
done < <(locate)
[ "$(check_agree)" = "$new" ] || fail "mise à jour incomplète"

if (( ! commit )); then
  echo "version $new écrite dans les cinq fichiers, sans commit ni tag"
  exit 0
fi

git add -- "${files[@]}"
git commit -q -m "chore(release): v$new"
git tag -a "v$new" -m "Typocraft $new"
echo "commit et tag v$new créés. Publication :"
echo "  git push origin HEAD:typocraft"
echo "  git push origin v$new"
