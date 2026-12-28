import { describe, expect, it } from 'vitest'
import { declaredSkillMetadata, summarizeSkillMarkdown } from './skill-metadata'

function skillDescription(quotedDescription: string): string | null {
  return summarizeSkillMarkdown(
    ['---', 'name: quote-build', `description: ${quotedDescription}`, '---', ''].join('\n')
  ).description
}

describe('skill frontmatter', () => {
  it('reads the escapes inside a double-quoted description', () => {
    expect(skillDescription('"Say \\"build the quote,\\" or pass C:\\\\jobs."')).toBe(
      'Say "build the quote," or pass C:\\jobs.'
    )
  })

  it('reads the \\x, \\u and \\t escapes PyYAML writes for non-ASCII text', () => {
    expect(skillDescription('"R\\xE9sum\\xE9 helper \\u2014 tabs\\there \\U0001F600"')).toBe(
      'Résumé helper — tabs\there 😀'
    )
  })

  it('folds a description wrapped onto indented lines and still reads the next key', () => {
    for (const description of [
      'Show a chart inline\n  as an HTML page. Use when\n  a visual helps.',
      '"Show a chart inline\n  as an HTML page. Use when\n  a visual helps."'
    ]) {
      expect(
        summarizeSkillMarkdown(
          ['---', `description: ${description}`, 'name: wrapped', '---'].join('\n')
        )
      ).toEqual({
        name: 'wrapped',
        description: 'Show a chart inline as an HTML page. Use when a visual helps.'
      })
    }
  })

  it('rejects a mismatched quoted key', () => {
    expect(
      declaredSkillMetadata(
        ['---', `"name': misquoted`, 'description: Build docs', '---'].join('\n')
      )
    ).toBeNull()
    expect(
      summarizeSkillMarkdown(
        ['---', `"name': misquoted`, 'description: Build docs', '---'].join('\n')
      )
    ).toEqual({ name: null, description: 'Build docs' })
  })

  it('does not read an indented nested mapping with a quoted key as a top-level description', () => {
    expect(
      declaredSkillMetadata(
        ['---', 'name: nested-mapping', 'description:', '  "detail": text', '---'].join('\n')
      )
    ).toBeNull()
  })

  it('keeps an https URL in a description intact', () => {
    expect(
      declaredSkillMetadata(
        ['---', 'name: url-inline', 'description: Read https://example.com/docs first', '---'].join(
          '\n'
        )
      )
    ).toEqual({ name: 'url-inline', description: 'Read https://example.com/docs first' })
    expect(
      declaredSkillMetadata(
        [
          '---',
          'name: url-next-line',
          'description:',
          '  See https://example.com/docs for details',
          '---'
        ].join('\n')
      )
    ).toEqual({
      name: 'url-next-line',
      description: 'See https://example.com/docs for details'
    })
  })
})
