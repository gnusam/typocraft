# Test mermaid

## flowchart-2e9705ee9f

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#264653", "primaryTextColor": "#ffffff", "primaryBorderColor": "#2A9D8F", "lineColor": "#2A9D8F", "clusterBkg": "#EEF7F6", "clusterBorder": "#2A9D8F", "edgeLabelBackground": "#ffffff", "fontFamily": "system-ui, sans-serif"}, "themeCSS": ".edgeLabel, .edgeLabel p { color: #264653 !important; background: #ffffff !important; }"}}%%
flowchart TB
    subgraph ATELIER["Atelier de la médiathèque"]
        POSTE["Borne de retour<br/>lecteur de puces"]
        TRI["Robot de tri<br/>trois bacs<br/>convoyeur"]
    end
    subgraph CATALOGUE["Catalogue"]
        FICHE["Fiche ouvrage<br/>base des prêts"]
    end
    subgraph SALLES["Rayonnages"]
        ACCUEIL["Accueil<br/>réservations"]
        AUTRES["Autres cas<br/>à vérifier"]
        subgraph ETAGES["Étages"]
            ROMANS["romans<br/>rez-de-chaussée"]
            REVUES["revues<br/>premier étage"]
        end
    end
    POSTE --> TRI
    TRI --> FICHE
    FICHE --> ACCUEIL
    TRI -.-> AUTRES
    ACCUEIL --> ROMANS
    ACCUEIL --> REVUES
    classDef core fill:#264653,stroke:#2A9D8F,color:#ffffff,stroke-width:2px;
    classDef edge fill:#E9C46A,stroke:#264653,color:#264653,stroke-width:1px;
    class POSTE,TRI,FICHE,AUTRES,ROMANS,REVUES core;
    class ACCUEIL edge;
```

## sequenceDiagram-49fe1ff4b3

```mermaid
sequenceDiagram
    participant L as Lecteur
    participant B as Borne
    participant C as Catalogue

    Note over L: Retour de deux ouvrages (borne 3)
    L->>L: Pose les livres sur le plateau
    L->>L: Vérifie la liste affichée

    L->>B: Confirmation du retour
    B->>C: Enregistrer le retour
    C->>C: Contrôler la date (retard, pénalité)
    C->>C: Mettre à jour la fiche
    C->>C: Chercher une réservation en attente

    C->>B: Résultat (tous les ouvrages)
    B-->>L: Ticket de retour
    L->>L: Range le ticket
```

## stateDiagram-v2-3cea776f99

```mermaid
stateDiagram-v2
    Disponible --> Reserve: Réservation (< 3 jours)
    Reserve --> Prete: Retrait au comptoir (< 7 jours)
    Prete --> EnRetard: Échéance dépassée
    EnRetard --> Disponible: Ouvrage rendu, solde réglé
    Disponible --> Disponible: Inventaire sans changement
    Reserve --> Disponible: Réservation annulée
    EnRetard --> Prete: Prolongation accordée
```

## flowchart-50bcf1c17d

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#264653", "primaryTextColor": "#ffffff", "primaryBorderColor": "#2A9D8F", "lineColor": "#2A9D8F", "clusterBkg": "#EEF7F6", "clusterBorder": "#2A9D8F", "edgeLabelBackground": "#ffffff", "fontFamily": "system-ui, sans-serif"}}}%%
flowchart TB
  subgraph NUIT["Serre, chaque nuit"]
    A["relevé des capteurs<br/>22:00-23:00"] --> B["calcul d'arrosage<br/>sol + météo"]
    B --> C{"sol trop<br/>sec ?"}
    C --> E["arrosage 05:00"]
  end
  subgraph FILET["Contrôle du matin"]
    F["bilan des cuves<br/>06:00"] --> G["tableau<br/>niveau d'eau"]
    G --> H["résumé hebdomadaire<br/>lundi 07:00"]
    F --> M["alerte si cuve<br/>sous 10 %"]
  end
  classDef core fill:#264653,stroke:#2A9D8F,color:#ffffff,stroke-width:2px;
  classDef edge fill:#E9C46A,stroke:#264653,color:#264653,stroke-width:1px;
  class A,B,F,G core
  class C,E,H,M edge
```

## erDiagram-f4c2219e5e

```mermaid
erDiagram
    ouvrages {
        bigint id PK
        string titre
        string auteur
        int annee
        float epaisseur_cm
        int exemplaires_max
        boolean empruntable
        boolean en_vitrine
        datetime ajoute_le
        json mots_cles
    }
    prets {
        bigint id PK
        bigint ouvrage_id FK
        bigint lecteur_id FK
        datetime debut
        datetime echeance
        int prolongations
        string etat
        text remarque
    }
    exemplaires {
        bigint id PK
        bigint ouvrage_id FK
        string rayon
        float usure
    }
    ouvrages ||--o{ prets : prets
    ouvrages ||--o{ exemplaires : exemplaires
    lecteurs ||--o{ prets : emprunte
```
