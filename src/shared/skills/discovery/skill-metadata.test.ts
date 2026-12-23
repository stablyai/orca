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

  it('keeps unknown, out-of-range and cut-off escapes verbatim', () => {
    expect(skillDescription('"Match \\d+ in C:\\q \\xZZ \\U00110000 tail \\x4"')).toBe(
      'Match \\d+ in C:\\q \\xZZ \\U00110000 tail \\x4'
    )
  })

  it('joins a description PyYAML wrapped with escaped line breaks', () => {
    expect(skillDescription('"R\\xE9\\\n  sum\\xE9 builder, then\\\n  \\ exports"')).toBe(
      'Résumé builder, then exports'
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

  it('keeps a #-leading wrapped line inside an open quoted description', () => {
    expect(skillDescription('"Triages issues like\n  #12 and #34."')).toBe(
      'Triages issues like #12 and #34.'
    )
  })

  it.each([
    {
      scenario: 'an inline comment after first-line plain scalars',
      frontmatter: [
        'name: deploy-helper # internal CI name',
        'description: C# and F# helper # trailing note'
      ],
      expected: { name: 'deploy-helper', description: 'C# and F# helper' }
    },
    {
      scenario: 'an inline comment after closed quoted scalars',
      frontmatter: [
        'name: "deploy-helper" # quoted note',
        "description: 'Routes to that format''s skill.' # v2"
      ],
      expected: { name: 'deploy-helper', description: "Routes to that format's skill." }
    },
    {
      scenario: 'a malformed single-quoted scalar with an unescaped apostrophe',
      frontmatter: ['name: lenient-quotes', "description: 'Don't do this'"],
      expected: { name: 'lenient-quotes', description: "Don't do this" }
    },
    {
      scenario: 'a comment on a block scalar header',
      frontmatter: ['name: block-skill', 'description: >- # folded block', '  Runs checks.'],
      expected: { name: 'block-skill', description: 'Runs checks.' }
    },
    {
      scenario: 'a folded block scalar header with a comment on the line below its key',
      frontmatter: ['name: checks', 'description:', '  >- # note', '   Runs checks.', '   Twice.'],
      expected: { name: 'checks', description: 'Runs checks. Twice.' }
    },
    {
      scenario: 'a folded block scalar header on the line below its key',
      frontmatter: ['name: checks', 'description:', '  >-', '   Runs checks.'],
      expected: { name: 'checks', description: 'Runs checks.' }
    },
    {
      scenario: 'a literal block scalar header with a comment on the line below its key',
      frontmatter: ['name: checks', 'description:', '  | # note', '   Runs checks.'],
      expected: { name: 'checks', description: 'Runs checks.' }
    },
    {
      scenario: 'a literal block scalar header on the line below its key',
      frontmatter: ['name: checks', 'description:', '  |', '   Runs checks.'],
      expected: { name: 'checks', description: 'Runs checks.' }
    },
    {
      scenario: 'a key after a block scalar header on the line below its key',
      frontmatter: ['description:', '  >- # note', '   Runs checks.', 'name: checks'],
      expected: { name: 'checks', description: 'Runs checks.' }
    },
    {
      scenario: 'a one-space block body below a header on the line below its key',
      frontmatter: ['name: checks', 'description:', '  >-', ' Runs checks.'],
      expected: { name: 'checks', description: 'Runs checks.' }
    },
    {
      scenario: 'a one-space block body after a blank line and before the next key',
      frontmatter: ['description: | # note', '', ' Runs checks.', ' Twice.', 'name: checks'],
      expected: { name: 'checks', description: 'Runs checks. Twice.' }
    },
    {
      scenario: 'a block body indent set by an indentation indicator',
      frontmatter: ['name: checks', 'description: >2-', '   Runs checks.', '  Twice.'],
      expected: { name: 'checks', description: 'Runs checks. Twice.' }
    },
    {
      scenario: 'a block body that ends at a less-indented comment line',
      frontmatter: ['description: >-', '   Runs checks.', '  # note', 'name: checks'],
      expected: { name: 'checks', description: 'Runs checks.' }
    },
    {
      scenario: 'an invalid indentation indicator deeper than the body',
      frontmatter: ['name: checks', 'description: >4-', '  Runs checks.'],
      expected: { name: 'checks', description: 'Runs checks.' }
    },
    {
      scenario: 'an invalid block body whose later lines are less indented than the first',
      frontmatter: ['name: checks', 'description: |', '    Runs checks.', '  Twice.'],
      expected: { name: 'checks', description: 'Runs checks. Twice.' }
    },
    {
      scenario: 'a comment-only header before an indented scalar',
      frontmatter: ['name: next-line-scalar', 'description: # maintainer note', '  Runs checks.'],
      expected: { name: 'next-line-scalar', description: 'Runs checks.' }
    },
    {
      scenario: 'comment lines between a comment-only header and its scalar',
      frontmatter: [
        'name: comment-before-scalar',
        'description: # maintainer note',
        '  # additional note',
        '  Runs checks.'
      ],
      expected: { name: 'comment-before-scalar', description: 'Runs checks.' }
    },
    {
      scenario: 'a URL scalar after a comment-only header',
      frontmatter: [
        'name: url-scalar',
        'description: # maintainer note',
        '  https://example.com/docs'
      ],
      expected: { name: 'url-scalar', description: 'https://example.com/docs' }
    },
    {
      scenario: 'a list after a comment-only header as a non-scalar description',
      frontmatter: ['name: list-value', 'description: # maintainer note', '  - item'],
      expected: null
    },
    {
      scenario: 'a list separated from its key by a blank line as a non-scalar description',
      frontmatter: ['name: list-after-blank', 'description:', '', '  - item'],
      expected: null
    },
    {
      scenario: 'a list after comment lines as a non-scalar description',
      frontmatter: ['name: list-after-comments', 'description: # c', '  # more', '  - item'],
      expected: null
    },
    {
      scenario: 'a next-line scalar that starts with a dash as a scalar',
      frontmatter: ['name: cli-flags', 'description:', '  --strict mode validates', '  schemas.'],
      expected: { name: 'cli-flags', description: '--strict mode validates schemas.' }
    },
    {
      scenario: 'a bare dash list entry as a non-scalar description',
      frontmatter: ['name: bare-dash', 'description:', '  -', '    item'],
      expected: null
    },
    {
      scenario: 'a comment-only header with no scalar',
      frontmatter: ['name: comment-only', 'description: # TODO'],
      expected: null
    },
    {
      scenario: 'a manual-only flag, case-insensitively',
      frontmatter: ['name: manual-flag', 'description: D', 'disable-model-invocation: TRUE'],
      expected: { name: 'manual-flag', description: 'D', manualOnly: true }
    }
  ])('reads $scenario', ({ frontmatter, expected }) => {
    expect(declaredSkillMetadata(['---', ...frontmatter, '---'].join('\n'))).toEqual(expected)
  })
})

describe('skill body fallback outside code fences', () => {
  it('skips backtick code blocks when extracting fallback name and description', () => {
    const markdown = [
      '```bash',
      '# Run staging deploy',
      'pnpm deploy:staging',
      '```',
      '',
      '# Deploy Helper',
      '',
      'Deploys the current branch to staging after running smoke tests.'
    ].join('\n')

    expect(summarizeSkillMarkdown(markdown)).toEqual({
      name: 'Deploy Helper',
      description: 'Deploys the current branch to staging after running smoke tests.'
    })
  })

  it('skips tilde code blocks when extracting fallback description', () => {
    const markdown = [
      '# Lint Check',
      '',
      '~~~sh',
      'pnpm lint',
      '~~~',
      '',
      'Runs the repository linter and reports formatting issues.'
    ].join('\n')

    expect(summarizeSkillMarkdown(markdown)).toEqual({
      name: 'Lint Check',
      description: 'Runs the repository linter and reports formatting issues.'
    })
  })

  it('returns null when the body only contains an unclosed code fence', () => {
    const markdown = ['```bash', '# Not a heading', 'pnpm test'].join('\n')

    expect(summarizeSkillMarkdown(markdown)).toEqual({
      name: null,
      description: null
    })
  })

  it('keeps the heading but no description when an unclosed fence follows it', () => {
    const markdown = ['# Release Notes', '', '```bash', 'Not a description.'].join('\n')

    expect(summarizeSkillMarkdown(markdown)).toEqual({
      name: 'Release Notes',
      description: null
    })
  })

  it('ends the fallback description at a list-nested fence indented four or more spaces', () => {
    const markdown = ['1. Run:', '    ```bash', '    pnpm x', '    ```', '', 'More.'].join('\n')

    expect(summarizeSkillMarkdown(markdown).description).toBe('1. Run:')
  })

  it('splits lone CR line endings when extracting the fallback heading', () => {
    expect(summarizeSkillMarkdown('# Title\rBody')).toEqual({ name: 'Title', description: 'Body' })
  })
})
