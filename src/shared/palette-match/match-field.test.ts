import { describe, expect, it } from 'vitest'
import { indexPaletteField, type PaletteFieldProfile } from './indexed-field'
import { matchPaletteField } from './match-field'
import { preparePaletteQuery } from './palette-query'

function matchSingleToken(text: string, query: string, profile: PaletteFieldProfile) {
  const field = indexPaletteField({
    id: 'field',
    profile,
    text,
    role: 'primary',
    destinationEligible: true
  })
  const prepared = preparePaletteQuery(query)
  if (!field || prepared.state !== 'ready') {
    throw new Error(`failed to prepare field "${text}" or query "${query}"`)
  }
  return matchPaletteField(field, prepared.tokens[0])
}

describe('matchPaletteField boundary-substring matching', () => {
  it('prefers a later word-boundary occurrence over an earlier mid-word substring', () => {
    expect(matchSingleToken('reauth-v2/auth-v2', 'auth-v2', 'structured-label')).toEqual({
      quality: 'boundary-substring',
      ranges: [{ start: 10, end: 17 }]
    })
    expect(matchSingleToken('/Users/dev/myapi/api/v1', 'api/', 'path')).toEqual({
      quality: 'boundary-substring',
      ranges: [{ start: 17, end: 21 }]
    })
  })

  it('falls back to literal-substring when no occurrence starts on a word boundary', () => {
    expect(matchSingleToken('foobar-baz', 'bar-baz', 'structured-label')).toEqual({
      quality: 'literal-substring',
      ranges: [{ start: 3, end: 10 }]
    })
  })
})
