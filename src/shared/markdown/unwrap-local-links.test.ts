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
  })
})
