import { describe, expect, it } from 'vitest'
import { createPaletteQueryToken } from './palette-query'
import { indexPaletteField } from './indexed-field'
import { matchPaletteField } from './match-field'

const labelField = indexPaletteField({
  id: 'f1',
  profile: 'structured-label',
  text: 'reauth-v2/auth-v2',
  role: 'primary',
  destinationEligible: true
})!

const pathField = indexPaletteField({
  id: 'f2',
  profile: 'path',
  text: '/Users/dev/myapi/api/v1',
  role: 'primary',
  destinationEligible: true
})!

describe('matchPaletteField boundary-substring scanning', () => {
  it('matches at the later word boundary instead of the first mid-word hit', () => {
    expect(matchPaletteField(labelField, createPaletteQueryToken('auth-v2', 0))).toEqual({
      quality: 'boundary-substring',
      ranges: [{ start: 10, end: 17 }]
    })
  })

  it('keeps the mid-word hit when no boundary occurrence exists', () => {
    expect(matchPaletteField(labelField, createPaletteQueryToken('eauth', 0))).toEqual({
      quality: 'literal-substring',
      ranges: [{ start: 1, end: 6 }]
    })
  })

  it('scans paths the same way', () => {
    expect(matchPaletteField(pathField, createPaletteQueryToken('api/', 0))).toEqual({
      quality: 'boundary-substring',
      ranges: [{ start: 17, end: 21 }]
    })
  })
})
