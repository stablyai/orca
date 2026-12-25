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

it('folds final sigma only on request, without folding punctuation or changing offsets', () => {
  const foldFinalSigma = true
  expect(findTextMatchRanges('😀ΛΟΓΟΣ', 'λογος', { foldFinalSigma })).toEqual([
    { start: 2, end: 7 }
  ])
  expect(findTextMatchRanges('😀λογος', 'ΛΟΓΟΣ', { foldFinalSigma })).toEqual([
    { start: 2, end: 7 }
  ])
  expect(findTextMatchRanges('ΛΟΓΟΣ', 'λογος', { foldFinalSigma, matchCase: true })).toEqual([])
  expect(findTextMatchRanges('“ΛΟΓΟΣ”', '"λογος"', { foldFinalSigma })).toEqual([])
  expect(findTextMatchRanges('ΛΟΓΟΣ', 'λογος')).toEqual([])
})
