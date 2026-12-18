# Typocraft : livrer une modification

Une modification n'est terminée que lorsqu'elle est installée sur les postes et vue à l'écran. Pas de question de confirmation entre les étapes : elles s'enchaînent.

1. Coder dans la branche courante, tests ciblés (`docker compose exec -T dev ...`, jamais d'outillage sur le poste).
2. Test de bout en bout du scénario réel de l'utilisateur, relance de l'app comprise : `docker compose exec -T dev sh -c 'cd /app && E2E_DPI=96 web/e2e/reopen.sh'` (réouverture des onglets), `web/e2e/run.sh` (édition). Regarder les captures de `.explore/`.
3. Commit (aucune mention d'IA).
4. Numéro de version : `scripts/release.sh X.Y.Z` (supérieur à celui de la release publiée, sinon l'auto-update remplace le build local par la release). Tag local seulement.
5. Build et installation : `scripts/install-linux.sh` (build release par compose, installe `~/.local/bin/typocraft`).
6. Contrôler le binaire installé, pas le debug : copier `$(readlink -f ~/.local/bin/typocraft)` dans `.explore/` et relancer l'e2e avec `E2E_BIN=/app/.explore/<copie>`.
7. Autre poste : récupérer la branche puis `scripts/install-linux.sh`.
8. Publication GitHub (branche `public`) : seulement à la demande du mainteneur.

Ne jamais écrire « fait » avant l'étape 6, et dire la version installée.
