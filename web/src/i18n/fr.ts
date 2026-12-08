// Catalogue de référence : ses clés et leurs natures font le type `Messages`.
// Clés plates préfixées par zone, même ordre dans les trois fichiers.
// Module feuille : seulement des `import type`, pour rester lisible par node.

export const fr = {
  // common
  commonSave: 'Enregistrer',
  commonCancel: 'Annuler',
  commonClose: 'Fermer',
  commonOk: 'OK',
  commonDelete: 'Supprimer',
  commonUntitled: 'Sans titre',
  // export
  exportPngFailed: 'Échec de la conversion du canvas en PNG',
  // trash
  trashTitle: 'Corbeille',
  // lib
  libCategories: 'Catégories de notes',
  libAllNotes: 'Toutes les notes',
  libNew: 'Nouveau',
  libEmptyRoot: 'Choisissez un dossier comme bibliothèque de notes. Ses fichiers Markdown seront listés ici, sans que leur contenu soit modifié.',
  libPickRoot: 'Choisir le dossier',
  libAll: 'Toutes',
  libUntagged: 'Sans tag',
  libStarred: 'Favoris',
  libTags: 'Tags',
  libChangeRoot: 'Changer de dossier',
  libNoFile: 'Aucun fichier Markdown dans ce dossier.',
  libNoNote: 'Aucune note dans cette catégorie.',
  libNoPreview: 'Pas d’autre contenu',
  libUnstar: 'Retirer des favoris',
  libStar: 'Ajouter aux favoris',
  libNoteTags: 'Tags de la note',
  libAddTag: 'Ajouter un tag',
  // para
  paraHeading: (level: number) => `Titre ${level}`,
  paraText: 'Corps de texte',
  paraQuote: 'Citation',
  paraBulletList: 'Liste à puces',
  paraOrderedList: 'Liste numérotée',
  paraTaskList: 'Liste de tâches',
  paraCode: 'Bloc de code',
  paraMath: 'Bloc de formule',
  paraCallout: 'Encadré d’alerte',
  paraRule: 'Séparateur',
  paraTable: 'Tableau',
  paraColumn: (n: number) => `Colonne ${n}`,
  // s3
  s3Presigner: 'Service de pré-signature',
  s3UploadUrl: 'URL d’envoi',
  s3PublicBase: 'Préfixe d’URL publique',
  s3InvalidUrl: (label: string) => `${label} : adresse invalide`,
  s3HttpsRequired: (label: string) => `${label} : https obligatoire`,
  s3PayloadLost: 'Contenu à envoyer perdu',
  s3PresignFailed: (status: number) => `Échec de la pré-signature : HTTP ${status}`,
  s3NoUploadUrl: 'Le service de pré-signature n’a pas renvoyé upload_url',
  s3UploadStatus: (status: number) => `Échec de l’envoi : HTTP ${status}`,
  s3UploadFailed: 'Échec de l’envoi',
  s3NeedEndpoint: 'Renseignez d’abord l’URL du service de pré-signature',
  s3NeedBucket: 'Renseignez d’abord le bucket',
  s3NeedRegion: 'Renseignez d’abord la région',
  s3Unreachable: 'Service de pré-signature injoignable (erreur réseau ou restriction CORS)',
  s3Status: (status: number) => `Le service de pré-signature a répondu HTTP ${status}`,
  s3NoJson: 'Le service de pré-signature n’a pas renvoyé de JSON',
  s3TestOk: (host: string) => `Service de pré-signature OK · ${host}`,
  // diag
  diagRenderFailed: (detail: string) => `Échec du rendu du diagramme : ${detail}`,
  // app
  appInputLabel: 'Zone de saisie Markdown',
}

export type Messages = typeof fr
