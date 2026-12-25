import { describe, expect, it } from 'vitest'
import { unwrapLocalLinks } from './unwrap-local-links'

describe('unwrapLocalLinks', () => {
  it('unwraps file://, absolute, relative, and Windows links to label or file name without host paths', () => {
    expect(unwrapLocalLinks('See [report.pdf](/Users/x/report.pdf).')).toBe('See report.pdf.')
    expect(unwrapLocalLinks('Open [Quarterly Report](/Users/x/report.pdf).')).toBe(
      'Open Quarterly Report.'
    )
    expect(unwrapLocalLinks('Check [a.ts](src/a.ts) and [src/a.ts](src/a.ts).')).toBe(
      'Check a.ts and a.ts.'
    )
    expect(unwrapLocalLinks('Path [/Users/x/report.pdf](/Users/x/report.pdf).')).toBe(
      'Path report.pdf.'
    )
    expect(unwrapLocalLinks('Uri [file:///Users/x/report.pdf](file:///Users/x/report.pdf).')).toBe(
      'Uri report.pdf.'
    )
    expect(unwrapLocalLinks('Empty [](file:///Users/x/my%20report.pdf).')).toBe(
      'Empty my report.pdf.'
    )
    expect(unwrapLocalLinks('Win [C:\\Users\\ada\\notes.txt](C:\\Users\\ada\\notes.txt).')).toBe(
      'Win notes.txt.'
    )
    expect(unwrapLocalLinks('Code label [`report.pdf`](/Users/x/report.pdf).')).toBe(
      'Code label `report.pdf`.'
    )
    expect(unwrapLocalLinks('Code path [`/Users/x/report.pdf`](/Users/x/report.pdf).')).toBe(
      'Code path report.pdf.'
    )
  })

  it('unwraps local links and images with CommonMark titles, keeping web titles and malformed links intact', () => {
    expect(unwrapLocalLinks('See [report](/Users/x/report.pdf "Q3 Report").')).toBe('See report.')
    expect(unwrapLocalLinks("See [report](/Users/x/report.pdf 'Q3 Report').")).toBe('See report.')
    expect(unwrapLocalLinks('See [report](/Users/x/report.pdf (Q3 Report)).')).toBe('See report.')
    expect(unwrapLocalLinks('Open [Q3](</Users/x/My Documents/report.pdf> "Final").')).toBe(
      'Open Q3.'
    )
    expect(unwrapLocalLinks('![Chart](/Users/x/chart.png "Revenue")')).toBe('Chart')
    expect(unwrapLocalLinks('See [a"b](/Users/x/report.pdf "say \\"hi\\" (v1)").')).toBe('See a"b.')
    const web =
      '[Docs](https://example.com "Docs") and [A](<https://example.com/a b> \'A\') and ![L](https://example.com/l.png (Logo))'
    expect(unwrapLocalLinks(web)).toBe(web)
    expect(unwrapLocalLinks('Malformed [a](/Users/x/report.pdf "unclosed) stays.')).toBe(
      'Malformed [a](/Users/x/report.pdf "unclosed) stays.'
    )
    expect(unwrapLocalLinks('Plain [a](https://example.com) then "quoted") stays.')).toBe(
      'Plain [a](https://example.com) then "quoted") stays.'
    )
  })

  it('unwraps angle-bracket local paths with spaces or unbalanced parentheses without leaking host paths', () => {
    expect(unwrapLocalLinks('Open [Quarterly Report](</Users/x/My Documents/report.pdf>).')).toBe(
      'Open Quarterly Report.'
    )
    expect(
      unwrapLocalLinks(
        'Path [/Users/x/My Documents/report.pdf](</Users/x/My Documents/report.pdf>).'
      )
    ).toBe('Path report.pdf.')
    expect(unwrapLocalLinks('Empty [](<file:///Users/x/My Documents/report.pdf>).')).toBe(
      'Empty report.pdf.'
    )
    expect(
      unwrapLocalLinks(
        'Win [C:\\Users\\Alice Smith\\notes.txt](<C:\\Users\\Alice Smith\\notes.txt>).'
      )
    ).toBe('Win notes.txt.')
    expect(unwrapLocalLinks('![Chart](</Users/x/My Charts/chart (1.png>)')).toBe('Chart')
    expect(
      unwrapLocalLinks('Draft [notes](</Users/x/spec (draft.md>) and [ok](</Users/x/a)b.md>).')
    ).toBe('Draft notes and ok.')
    expect(
      unwrapLocalLinks(
        '[Docs](<https://example.com/my page>) [Paren](<https://example.com/a(b>) ![Img](<https://example.com/a b.png>)'
      )
    ).toBe(
      '[Docs](<https://example.com/my page>) [Paren](<https://example.com/a(b>) ![Img](<https://example.com/a b.png>)'
    )
  })

  it('unwraps nested image-in-link syntax in a single pass without leaking paths', () => {
    expect(unwrapLocalLinks('[![alt](/Users/x/i.png)](/Users/x/full.png)')).toBe('alt')
    expect(unwrapLocalLinks('[![/Users/x/i.png](/Users/x/i.png)](/Users/x/full.png)')).toBe('i.png')
    expect(unwrapLocalLinks('[![alt](/Users/x/i.png)](https://example.com)')).toBe(
      '[alt](https://example.com)'
    )
    expect(unwrapLocalLinks('[![alt](https://example.com/i.png)](/Users/x/full.png)')).toBe(
      '![alt](https://example.com/i.png)'
    )
    expect(unwrapLocalLinks('[![alt](https://example.com/i.png)](https://example.com)')).toBe(
      '[![alt](https://example.com/i.png)](https://example.com)'
    )
  })

  it('keeps links inside fenced code blocks and inline code spans untouched', () => {
    const md = [
      'Inline `[report.pdf](/Users/x/report.pdf)` and ``<file:///Users/x/a.txt>``.',
      'Outside [report.pdf](/Users/x/report.pdf) and <file:///Users/x/b.txt>.',
      '```md',
      '[inside-fence.pdf](/Users/x/inside-fence.pdf)',
      '<file:///Users/x/fence.txt>',
      '```',
      '~~~txt',
      '![img](file:///Users/x/tilde.png)',
      '~~~',
      'After [a.ts](src/a.ts).'
    ].join('\n')
    expect(unwrapLocalLinks(md)).toBe(
      [
        'Inline `[report.pdf](/Users/x/report.pdf)` and ``<file:///Users/x/a.txt>``.',
        'Outside report.pdf and b.txt.',
        '```md',
        '[inside-fence.pdf](/Users/x/inside-fence.pdf)',
        '<file:///Users/x/fence.txt>',
        '```',
        '~~~txt',
        '![img](file:///Users/x/tilde.png)',
        '~~~',
        'After a.ts.'
      ].join('\n')
    )
    // Escaped backticks do not open a code span, while `foo\` still closes one; angle destinations strip `<>`.
    expect(unwrapLocalLinks('Literal \\` then [report](/Users/x/report.pdf) then \\`')).toBe(
      'Literal \\` then report then \\`'
    )
    expect(unwrapLocalLinks('`[stay](/Users/x/a.pdf)\\` and [](</Users/x/report.pdf>)')).toBe(
      '`[stay](/Users/x/a.pdf)\\` and report.pdf'
    )
  })
})
