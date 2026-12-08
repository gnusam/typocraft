/**
 * Un seul passage à la fois. Un appel pendant un passage demande une relance, une seule,
 * à la fin ; tous les appelants attendent la même promesse, tenue après cette relance.
 * `stale()` dit au passage en cours qu'une relance suit : son résultat est déjà périmé.
 *
 * Pur, sans DOM ni import : `web/test/coalesce.test.mjs` le teste directement sous Node.
 */
export function coalesce(run: (stale: () => boolean) => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null
  let again = false
  const stale = () => again
  return () => {
    if (running) {
      again = true
      return running
    }
    running = (async () => {
      try {
        do {
          again = false
          await run(stale)
        } while (again)
      } finally {
        running = null
        again = false
      }
    })()
    return running
  }
}
