import { expect, it } from 'vitest'
import { createDictationDictionary } from './dictation-term-spelling'

it('matches a name across its apostrophe without collapsing contractions', () => {
  const spell = createDictationDictionary([{ term: "Let's Encrypt" }, { term: 'Well' }])
  expect(spell?.("we’ll renew the let's encrypt, let’s encrypt and lets encrypt certs")).toBe(
    "we’ll renew the Let's Encrypt, Let's Encrypt and Let's Encrypt certs"
  )
})
