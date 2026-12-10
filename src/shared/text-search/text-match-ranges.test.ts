import { expect, it } from 'vitest'
import { findTextMatchRanges } from './text-match-ranges'

const options = { foldSearchVariants: true }

it('maps folded quotes and sigma back to the original UTF-16 ranges in both directions', () => {
  expect(findTextMatchRanges('İ😀“ΟΣ”', '"ος"', options)).toEqual([{ start: 3, end: 7 }])
  expect(findTextMatchRanges('"οσ"', '‟ος″', options)).toEqual([{ start: 0, end: 4 }])
  expect(findTextMatchRanges("it’s and it's", 'it′s', options)).toEqual([
    { start: 0, end: 4 },
    { start: 9, end: 13 }
  ])
  expect(findTextMatchRanges('Café', 'Cafe\u0301', options)).toEqual([])
  expect(findTextMatchRanges('İİİ needle', 'needle', options)).toEqual([{ start: 4, end: 10 }])
})

it('finds whole-word matches that start inside an earlier non-whole-word hit', () => {
  expect(findTextMatchRanges('bathe the the', 'the the', { wholeWord: true })).toEqual([
    { start: 6, end: 13 }
  ])
  expect(findTextMatchRanges('foo_bar foo_bar foo', 'foo_bar foo', { wholeWord: true })).toEqual([
    { start: 8, end: 19 }
  ])
  expect(findTextMatchRanges('foobar-bar-bar', 'bar-bar', { wholeWord: true })).toEqual([
    { start: 7, end: 14 }
  ])
  expect(
    findTextMatchRanges('bathe the the', 'the the', { matchCase: true, wholeWord: true })
  ).toEqual([{ start: 6, end: 13 }])
})

it('keeps overlapping whole-word matches that are each bounded', () => {
  expect(findTextMatchRanges('a the the the b', 'the the', { wholeWord: true })).toEqual([
    { start: 2, end: 9 },
    { start: 6, end: 13 }
  ])
})
