import { describe, expect, it } from 'vitest'
import { previewDictationImport } from './dictation-import'

describe('previewDictationImport', () => {
  it('accepts lines, comma, semicolon, tab and Wispr CSV corrections', () => {
    expect(previewDictationImport('Orca\nWispr,Whisper Flow\nOne;Two\tThree')).toEqual({
      terms: [
        { term: 'Orca' },
        { term: 'Whisper Flow', heardAs: 'Wispr' },
        { term: 'One' },
        { term: 'Two' },
        { term: 'Three' }
      ],
      duplicates: 0,
      invalid: 0
    })
  })

  it('parses quoted CSV commas and drops existing and in-file duplicates without case sensitivity', () => {
    expect(
      previewDictationImport('"mis,spelling","Correct, Spelling"\nOrca\nORCA', [{ term: 'orca' }])
    ).toEqual({
      terms: [{ term: 'Correct, Spelling', heardAs: 'mis,spelling' }],
      duplicates: 2,
      invalid: 0
    })
  })

  it('reports invalid overly long terms and ignores empty fields', () => {
    const result = previewDictationImport(`${'x'.repeat(101)}\n\n,;\t`)
    expect(result.terms).toEqual([])
    expect(result.invalid).toBe(1)
  })
})
