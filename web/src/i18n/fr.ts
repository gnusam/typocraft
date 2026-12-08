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
}

export type Messages = typeof fr
