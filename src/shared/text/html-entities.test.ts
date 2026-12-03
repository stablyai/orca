import { expect, it } from 'vitest'
import { decodeHtmlEntities } from './html-entities'

it('decodes the double-arrow entities as double arrows, not as their single-arrow namesakes', () => {
  expect(decodeHtmlEntities('Home &rArr; Docs &lArr; Back')).toBe('Home ⇒ Docs ⇐ Back')
  expect(decodeHtmlEntities('a &rarr; b &larr; c')).toBe('a → b ← c')
})
