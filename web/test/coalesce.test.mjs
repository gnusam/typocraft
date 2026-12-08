// coalesce.ts : un seul parcours de la bibliothèque à la fois, relancé au plus une fois.
//
// Lancement : npm test (Node >= 22.6), sans dépendance.

import assert from 'node:assert/strict'
import { coalesce } from '../src/coalesce.ts'

/** Passage qui attend qu'on le libère ; garde trace de chaque passage et de `stale()` à la fin. */
function harness() {
  const passes = []
  let release = null
  let fail = false
  const refresh = coalesce(async (stale) => {
    const pass = { stale: null }
    passes.push(pass)
    await new Promise((resolve) => (release = resolve))
    if (fail) throw new Error('échec du passage')
    pass.stale = stale()
  })
  const next = async () => {
    release()
    await new Promise((resolve) => setImmediate(resolve))
  }
  return { refresh, passes, next, failNext: () => (fail = true) }
}

// Trois demandes pendant un passage : une seule relance, et toutes attendent sa fin.
{
  const h = harness()
  const first = h.refresh()
  const during = [h.refresh(), h.refresh(), h.refresh()]
  assert.equal(h.passes.length, 1)
  for (const p of during) assert.equal(p, first)
  let settled = false
  void first.then(() => (settled = true))
  await h.next()
  assert.equal(h.passes.length, 2, 'une relance, une seule')
  assert.equal(h.passes[0].stale, true, 'le passage doublé est périmé')
  assert.equal(settled, false, 'les appelants attendent la relance')
  await h.next()
  await first
  assert.equal(h.passes.length, 2)
  assert.equal(h.passes[1].stale, false)
}

// Demande pendant la relance : une relance de plus, toujours une seule à la fois.
{
  const h = harness()
  const first = h.refresh()
  h.refresh()
  await h.next()
  h.refresh()
  h.refresh()
  await h.next()
  assert.equal(h.passes.length, 3)
  await h.next()
  await first
  assert.equal(h.passes.length, 3)
}

// Après la fin, une demande démarre un nouveau passage ; sans demande, aucune relance.
{
  const h = harness()
  const a = h.refresh()
  await h.next()
  await a
  assert.equal(h.passes.length, 1)
  assert.equal(h.passes[0].stale, false)
  const b = h.refresh()
  assert.notEqual(b, a)
  assert.equal(h.passes.length, 2)
  await h.next()
  await b
}

// Un passage qui échoue rend la promesse rejetée et ne bloque pas le suivant.
{
  const h = harness()
  h.failNext()
  const a = assert.rejects(h.refresh(), /échec du passage/)
  await h.next()
  await a
  const b = assert.rejects(h.refresh())
  assert.equal(h.passes.length, 2)
  await h.next()
  await b
}

console.log('coalesce: ok')
