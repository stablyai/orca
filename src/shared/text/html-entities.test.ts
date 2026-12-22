import { expect, it } from 'vitest'
import { decodeHtmlEntities } from './html-entities'

it('decodes the double-arrow entities as double arrows, not as their single-arrow namesakes', () => {
  expect(decodeHtmlEntities('Home &rArr; Docs &lArr; Back')).toBe('Home ⇒ Docs ⇐ Back')
  expect(decodeHtmlEntities('a &rarr; b &larr; c')).toBe('a → b ← c')
})

it('decodes the case-distinct entities Larr, Rarr, Lt and Gt exactly', () => {
  expect(decodeHtmlEntities('&Larr; &Rarr;')).toBe('↞ ↠')
  expect(decodeHtmlEntities('&Lt; &Gt;')).toBe('≪ ≫')
})

it('keeps unknown case variants literal while decoding valid uppercase aliases', () => {
  expect(decodeHtmlEntities('&Nbsp; &LARR; &Trade; &rArr;')).toBe('&Nbsp; &LARR; &Trade; ⇒')
  expect(decodeHtmlEntities('&AMP; &LT; &GT; &QUOT; &COPY; &REG; &TRADE;')).toBe('& < > " © ® ™')
  expect(decodeHtmlEntities('&amp; &nbsp;')).toBe('& \u00a0')
})
