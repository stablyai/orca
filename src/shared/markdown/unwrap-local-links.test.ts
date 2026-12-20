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

  it('unwraps image embeds and <file://...> autolinks', () => {
    expect(unwrapLocalLinks('![Revenue chart](/Users/x/chart.png)')).toBe('Revenue chart')
    expect(unwrapLocalLinks('![](file:///Users/x/chart.png)')).toBe('chart.png')
    expect(unwrapLocalLinks('![/Users/x/chart.png](/Users/x/chart.png)')).toBe('chart.png')
    expect(unwrapLocalLinks('File: <file:///Users/x/report.pdf>')).toBe('File: report.pdf')
    expect(unwrapLocalLinks('Line: <file:///Users/x/my%20file%20(1).txt#L12>')).toBe(
      'Line: my file (1).txt'
    )
  })

  it('handles balanced and escaped parentheses in local paths', () => {
    expect(unwrapLocalLinks('See [notes](/Users/x/dir/(old)/notes.txt).')).toBe('See notes.')
    expect(unwrapLocalLinks('See [](file:///Users/x/report\\(1\\).pdf).')).toBe(
      'See report(1).pdf.'
    )
  })

  it('keeps http, https, and mailto links and web images untouched', () => {
    const md = [
      'Docs: [API](https://example.com/Function_(mathematics))',
      'Plain: [Site](http://example.com/home)',
      'Mail: [Support](mailto:ada@example.com)',
      'Image: ![Logo](https://example.com/logo.png)',
      'Auto: <https://example.com/status>'
    ].join('\n')
    expect(unwrapLocalLinks(md)).toBe(md)
  })

  it('keeps angle-bracket web links in the plain destination form', () => {
    expect(
      unwrapLocalLinks(
        '[Docs](<https://example.com/a(b)>) [Mail](<mailto:ada@example.com>) ![Logo](<https://example.com/logo.png>)'
      )
    ).toBe(
      '[Docs](https://example.com/a(b)) [Mail](mailto:ada@example.com) ![Logo](https://example.com/logo.png)'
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

  it('falls back to bare parsing for malformed angle destinations so local paths still unwrap', () => {
    expect(unwrapLocalLinks('[a](</Users/x/a>b.pdf)')).toBe('a')
  })

  it('unwraps angle-bracket local paths with optional titles without leaking host paths', () => {
    expect(
      unwrapLocalLinks('Open [Quarterly Report](</Users/x/My Documents/report.pdf> "Q4 Report").')
    ).toBe('Open Quarterly Report.')
    expect(
      unwrapLocalLinks("Path [](<file:///Users/x/report.pdf> 'My \\'Title\\'').")
    ).toBe('Path report.pdf.')
    expect(unwrapLocalLinks('Draft [notes](</Users/x/notes.md> (v \\) 1) ).')).toBe(
      'Draft notes.'
    )
    expect(unwrapLocalLinks('Spaces [doc](</Users/x/report.pdf>   ).')).toBe('Spaces doc.')
    expect(unwrapLocalLinks('[Docs](<https://example.com/a b> "My Docs")')).toBe(
      '[Docs](<https://example.com/a b>)'
    )
    expect(unwrapLocalLinks('![Chart](</Users/x/My Charts/chart (1.png> "Q4")')).toBe('Chart')
    expect(unwrapLocalLinks('[Bad](</Users/x/a.pdf>"no-space")')).toBe('Bad')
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

  it('unwraps links with long runs of slashes, backticks, query marks and nested brackets', () => {
    const slashes = `[x](/a${'/'.repeat(130_000)}b)`
    const trailingSlashes = `[](/a${'/'.repeat(130_000)})`
    const fileAuto = `<file://${'/'.repeat(130_000)}b>`
    const backticks = `[a${'`'.repeat(130_000)}x](/b)`
    const leadingBackticks = `[${'`'.repeat(130_000)}x](/b)`
    const queries = `[](/a${'?'.repeat(130_000)}b)`
    const nested = `${'['.repeat(40_000)}](/private/report%20draft.pdf)${'](/b)'.repeat(39_999)}`
    const unclosedAngle = `${'[a](<'.repeat(40_000)}[ok](</private/report.pdf>)`

    expect(unwrapLocalLinks(slashes)).toBe('x')
    expect(unwrapLocalLinks(trailingSlashes)).toBe('a')
    expect(unwrapLocalLinks(fileAuto)).toBe('b')
    expect(unwrapLocalLinks(backticks)).toBe(`a${'`'.repeat(130_000)}x`)
    expect(unwrapLocalLinks(leadingBackticks)).toBe(`${'`'.repeat(130_000)}x`)
    expect(unwrapLocalLinks(queries)).toBe('a')
    const unwrapped = unwrapLocalLinks(nested)
    expect(unwrapped).toContain('report draft.pdf')
    expect(unwrapped).not.toContain('/private/')
    expect(unwrapLocalLinks(unclosedAngle)).toBe(`${'[a](<'.repeat(40_000)}ok`)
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
