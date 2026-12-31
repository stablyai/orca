import { describe, expect, it } from 'vitest'
import { summarizeSkillMarkdown } from './skill-metadata'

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
})
