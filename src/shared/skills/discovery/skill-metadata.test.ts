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

  it('reads the doubled apostrophe inside a single-quoted description', () => {
    expect(skillDescription("'Routes to that format''s skill.'")).toBe(
      "Routes to that format's skill."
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

  it('ends a wrapped plain description at an inline comment but keeps # inside quotes', () => {
    expect(
      summarizeSkillMarkdown(
        [
          '---',
          'description: Show a chart inline',
          '  as an HTML page. # internal note',
          'name: wrapped',
          '---'
        ].join('\n')
      )
    ).toEqual({ name: 'wrapped', description: 'Show a chart inline as an HTML page.' })
    expect(skillDescription('"Show a chart inline\n  for issue #12 # not a comment"')).toBe(
      'Show a chart inline for issue #12 # not a comment'
    )
  })
})
