import { describe, expect, it } from 'vitest'
import { MAX_DICTATION_TERMS } from './dictation-dictionary'
import { dictationImportKey, previewDictationImport } from './dictation-import'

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
      invalid: 0,
      overCapacity: 0
    })
  })

  it('parses quoted CSV commas and drops existing and in-file duplicates without case sensitivity', () => {
    expect(
      previewDictationImport('"mis,spelling","Correct, Spelling"\nOrca\nORCA', [{ term: 'orca' }])
    ).toEqual({
      terms: [{ term: 'Correct, Spelling', heardAs: 'mis,spelling' }],
      duplicates: 2,
      invalid: 0,
      overCapacity: 0
    })
  })

  it('counts a bare word as a duplicate when its spelling is already stored with an alias', () => {
    expect(previewDictationImport('Orca', [{ term: 'Orca', heardAs: 'or ca' }])).toEqual({
      terms: [],
      duplicates: 1,
      invalid: 0,
      overCapacity: 0
    })
  })

  it('replaces a bare word with a later correction to the same spelling in another case', () => {
    expect(previewDictationImport('KUBERNETES\ncooper netties → Kubernetes')).toEqual({
      terms: [{ term: 'Kubernetes', heardAs: 'cooper netties' }],
      duplicates: 1,
      invalid: 0,
      overCapacity: 0
    })
  })

  it('reads an arrow inside a quoted CSV field as part of the field', () => {
    expect(previewDictationImport('"a → b","C"\n"Acme, Inc."').terms).toEqual([
      { term: 'C', heardAs: 'a → b' },
      { term: 'Acme, Inc.' }
    ])
    expect(previewDictationImport('"a\nx → y","C"').terms).toEqual([
      { term: 'C', heardAs: 'a x → y' }
    ])
    // A quoted word beside a real arrow is still a copied page, where commas belong to the entry.
    expect(previewDictationImport('"acmy" → Acme, Inc.\nJane Doe, Ltd.').terms).toEqual([
      { term: 'Acme, Inc.', heardAs: '"acmy"' },
      { term: 'Jane Doe, Ltd.' }
    ])
  })

  it('reports invalid overly long terms and ignores empty fields', () => {
    const result = previewDictationImport(`${'x'.repeat(101)}\n\n,;\t`)
    expect(result.terms).toEqual([])
    expect(result.invalid).toBe(1)
  })

  it('reports terms over the dictionary limit apart from invalid ones', () => {
    const full = Array.from({ length: MAX_DICTATION_TERMS - 1 }, (_, index) => ({
      term: `stored${index}`
    }))
    expect(previewDictationImport(`First\nSecond\n${'x'.repeat(101)}`, full)).toEqual({
      terms: [{ term: 'First' }],
      duplicates: 0,
      invalid: 1,
      overCapacity: 1
    })
  })

  it('reads text copied from the Wispr Flow dictionary page', () => {
    const copied = [
      'Dictionary',
      'Teach the app the words you use.',
      `Add names here, so they are spelled right everywhere${' and always'.repeat(6)}.`,
      '',
      'Kubernetes',
      '',
      '✨',
      'Acme Robotics, Inc.',
      '',
      'cooper netties → Kubernetes',
      '',
      'acmy s r o → Acme, s.r.o.',
      '',
      'Acme Foods and Sons Ltd.',
      '',
      'Northwind Trading Company a.s.',
      '',
      'Wow!',
      '.NET',
      'https://example.com/docs',
      'hello@example.com',
      'Jane Doe, head of research',
      'Ready to see what is next?'
    ].join('\n')
    expect(previewDictationImport(copied)).toEqual({
      terms: [
        { term: 'Dictionary' },
        { term: 'Kubernetes', heardAs: 'cooper netties' },
        { term: 'Acme Robotics, Inc.' },
        { term: 'Acme, s.r.o.', heardAs: 'acmy s r o' },
        { term: 'Acme Foods and Sons Ltd.' },
        { term: 'Northwind Trading Company a.s.' },
        { term: 'Wow!' },
        { term: '.NET' },
        { term: 'https://example.com/docs' },
        { term: 'hello@example.com' },
        { term: 'Jane Doe, head of research' }
      ],
      duplicates: 1,
      invalid: 4,
      overCapacity: 0
    })
  })

  it.each([
    ['cells copied from a spreadsheet', 'kubernetis\tKubernetes\nterra form\t Terraform'],
    ['a semicolon CSV', 'kubernetis;Kubernetes\n"terra form";"Terraform"']
  ])('reads two columns as corrections in %s', (_name, text) => {
    expect(previewDictationImport(text).terms).toEqual([
      { term: 'Kubernetes', heardAs: 'kubernetis' },
      { term: 'Terraform', heardAs: 'terra form' }
    ])
  })

  it('counts an arrow with one side missing as invalid', () => {
    expect(previewDictationImport('foo → \nbar →\n → baz\nterra form → Terraform')).toEqual({
      terms: [{ term: 'Terraform', heardAs: 'terra form' }],
      duplicates: 0,
      invalid: 3,
      overCapacity: 0
    })
    expect(previewDictationImport('foo →\nfoo→')).toMatchObject({ terms: [], invalid: 2 })
  })

  // The preview runs on every keystroke; matching this run of spaces with a backtracking regex hangs the test.
  it('rejects a word with a very long run of spaces without hanging', () => {
    expect(previewDictationImport(`A${' '.repeat(400_000)}B`)).toMatchObject({
      terms: [],
      invalid: 1
    })
  })

  it('gives the place of a removed entry to the next one over the limit', () => {
    const full = Array.from({ length: MAX_DICTATION_TERMS - 1 }, (_, index) => ({
      term: `stored${index}`
    }))
    const removed = new Set([dictationImportKey({ term: 'First' })])
    expect(previewDictationImport('First\nSecond\nThird', full, removed)).toEqual({
      terms: [{ term: 'Second' }],
      duplicates: 0,
      invalid: 0,
      overCapacity: 1
    })
  })

  it.each([
    ['both words of a spaced comma list', 'Orca, Expo', ['Orca', 'Expo']],
    ['a quote inside a word', '6" bolt\nOrca', ['6" bolt', 'Orca']],
    ['an unclosed quote', '"Orca\nExpo', ['"Orca', 'Expo']],
    ['text after a closing quote', '"Big" Orca\nExpo', ['"Big" Orca', 'Expo']],
    ['an escaped quote in a CSV field', '"6"" bolt"; Orca', ['6" bolt', 'Orca']]
  ])('keeps %s', (_name, text, expected) => {
    expect(previewDictationImport(text).terms.map((entry) => entry.term)).toEqual(expected)
  })
})
