# Schéma de contrôle : libellés d'un flowchart

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#24433a", "primaryTextColor": "#ffffff", "primaryBorderColor": "#7bbf6a", "lineColor": "#7bbf6a", "textColor": "#24433a", "edgeLabelBackground": "#ffffff", "fontFamily": "system-ui, sans-serif"}}}%%
flowchart LR
    A["Pépinière / serre<br/>semis et repiquage"]:::soin -->|"plants repiqués"| B["Verger<br/>mise en terre"]:::soin
    B -->|"récolte"| C["Verger<br/>tri des pommes"]:::soin
    C --> D["Pressoir<br/>jus ou cidre ?"]:::soin
    D --> E["Marché du bourg<br/>étal, consignes"]:::soin
    classDef soin fill:#24433a,stroke:#7bbf6a,color:#ffffff,stroke-width:2px;
```

| Tâche | Qui | Pour quand |
| --- | --- | --- |
| Réserver le pressoir communal pour la fin septembre | | |
| Vérifier le calibre `pomme-à-couteau` sur les deux parcelles et le cas des arbres replantés cette année | Zoé | |
| Chiffrer les bouteilles consignées | | |
| Proposer un second emplacement au marché | | |
