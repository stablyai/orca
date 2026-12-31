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
    expect(unwrapLocalLinks('Folder [/Users/x/C#/a.cs](/Users/x/C#/a.cs).')).toBe('Folder a.cs.')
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

  it('keeps target line and column numbers when shortening matching path labels', () => {
    expect(unwrapLocalLinks('[/Users/ada/a.ts](/Users/ada/a.ts:42)')).toBe('a.ts:42')
    expect(unwrapLocalLinks('[/Users/ada/a.ts](/Users/ada/a.ts:42:7)')).toBe('a.ts:42:7')
    expect(unwrapLocalLinks('[/Users/ada/a.ts:42](/Users/ada/a.ts:42)')).toBe('a.ts:42')
    expect(unwrapLocalLinks('[C:\\src\\a.ts](C:\\src\\a.ts:42)')).toBe('a.ts:42')
    expect(unwrapLocalLinks('[C:\\src\\a.ts](file:///c:/src/a.ts:42:7)')).toBe('a.ts:42:7')
    expect(unwrapLocalLinks('[Read the source](/Users/ada/a.ts:42)')).toBe('Read the source')
  })

  it('unwraps links whose label holds paired brackets, such as a [slug] route', () => {
    expect(
      unwrapLocalLinks(
        'See [app/blog/[slug]/page.tsx](/Users/ada/site/app/blog/[slug]/page.tsx:42) and [app/[[...sign-in]]/page.tsx](/Users/ada/site/app/[[...sign-in]]/page.tsx).'
      )
    ).toBe('See app/blog/[slug]/page.tsx and app/[[...sign-in]]/page.tsx.')
    expect(unwrapLocalLinks('Open [draft [report](/Users/ada/report.md).')).toBe(
      'Open [draft report.'
    )
  })

  it('unwraps Windows file:// URIs whose label repeats the drive path without leaking host paths', () => {
    expect(
      unwrapLocalLinks('Win [C:\\Users\\ada\\notes.txt](file:///C:/Users/ada/notes.txt).')
    ).toBe('Win notes.txt.')
    expect(
      unwrapLocalLinks('Case [C:\\Users\\ada\\notes.txt](file:///c%3A/Users/ada/notes.txt#L12).')
    ).toBe('Case notes.txt.')
    expect(
      unwrapLocalLinks(
        'Host [C:/Users/ada/My Docs/notes.txt](file://localhost/C:/Users/ada/My%20Docs/notes.txt).'
      )
    ).toBe('Host notes.txt.')
    expect(
      unwrapLocalLinks('Code [`C:\\Users\\ada\\notes.txt`](file:///C:/Users/ada/notes.txt).')
    ).toBe('Code notes.txt.')
    expect(unwrapLocalLinks('Label [Quarterly Notes](file:///C:/Users/ada/notes.txt).')).toBe(
      'Label Quarterly Notes.'
    )
  })

  it('keeps Windows route groups inside the destination without leaking the path', () => {
    const page = String.raw`C:\repo\app\(auth)\login\page.tsx`
    expect(unwrapLocalLinks(`Open [login](${page}) at [${page}](${page}).`)).toBe(
      'Open login at page.tsx.'
    )
    // An escaped `\(1\)` in a file name is still Markdown, even after a route group.
    expect(unwrapLocalLinks(String.raw`[](C:\repo\(auth)/a\(1\).png)`)).toBe('a(1).png')
  })

  it('unwraps bare local paths with spaces to a label or file name', () => {
    expect(unwrapLocalLinks('Open [Report](/Users/ann/My Docs/report.pdf).')).toBe('Open Report.')
    expect(unwrapLocalLinks('![](/Users/ann/项目 资料/图表 (1).png)')).toBe('图表 (1).png')
    expect(unwrapLocalLinks('[](C:\\Users\\Ann Lee\\notes.txt)')).toBe('notes.txt')
    const draft = String.raw`C:\Users\Ann Lee\(draft).pdf`
    expect(unwrapLocalLinks(`[](${draft})`)).toBe('(draft).pdf')
    expect(unwrapLocalLinks(`[${draft}](${draft})`)).toBe('(draft).pdf')
    expect(unwrapLocalLinks("[](/docs/John's report.pdf)")).toBe("John's report.pdf")
    expect(unwrapLocalLinks('See [folder](C:\\Users\\Ann Lee\\).')).toBe('See folder.')
  })

  it('preserves web links, titles and inline code alongside spaced paths', () => {
    const keep = [
      '[web](https://example.com/my docs/report.pdf)',
      '[title](/docs/a.pdf "Read me")',
      "[x](/docs/source 'see fig.png) for detail')",
      '`[code](/docs/my file.pdf)`',
      '[mixed](/docs/my `file`.pdf)'
    ].join(' ')
    expect(unwrapLocalLinks(`${keep} [local](/docs/my file.pdf)`)).toBe(`${keep} local`)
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

  it('hides the host path around a copyable image without losing phone or tracking data', () => {
    expect(
      unwrapLocalLinks(
        '[![alt](https://example.com/i.png)](/Users/x/full.png) [Call](tel:+1.212.555.0100) [price](10.50) [tracking](001234)',
        'literal'
      )
    ).toBe(
      '![alt](https://example.com/i.png) [Call](tel:+1.212.555.0100) [price](10.50) [tracking](001234)'
    )
  })

  it('removes the local destination around a literal tracking link', () => {
    expect(
      unwrapLocalLinks('[ref [tracking](001234)](/Users/alice/private/report.pdf)', 'literal')
    ).toBe('ref [tracking](001234)')
  })

  it('masks local autolinks inside preserved labels but leaves inline code alone', () => {
    expect(
      unwrapLocalLinks(
        '[ref <file:///Users/alice/private/r.pdf> <sandbox:/mnt/data/p.pdf> `<file:///example>`](001234)',
        'literal'
      )
    ).toBe('[ref r.pdf p.pdf `<file:///example>`](001234)')
  })

  it('masks bare local URI labels without dropping a copyable ID or web label', () => {
    const web = '[https://example.com](https://example.com)'
    expect(
      unwrapLocalLinks(
        `[file:///Users/alice/private/r.pdf](001234) [sandbox:/tmp/p.pdf](10.50) ${web}`,
        'literal'
      )
    ).toBe(`[r.pdf](001234) [p.pdf](10.50) ${web}`)
  })

  it.each([5, 32])('does not reveal outer destinations after %i nested links', (depth) => {
    const nested = `${'[a '.repeat(depth)}b${'](/Users/alice/private/r.pdf)'.repeat(depth)}`
    const kept = '[code](0123) [docs](https://example.com)'
    expect(unwrapLocalLinks(`${nested} ${kept}`, 'literal')).toBe(`${'a '.repeat(depth)}b ${kept}`)
  })

  it.each(['</private/path (1).pdf>', '/private/My Docs/report.pdf'])(
    'still masks %s when nested input exhausts the scan budget',
    (path) => {
      const outer = `${'[ref '.repeat(400)}order${`](${path})`.repeat(400)}`
      const copy = '[tracking](001234) `[literal](/tmp/example)`'
      const result = unwrapLocalLinks(`${outer} ${copy}`, 'literal')
      expect(result).not.toContain('/private/')
      const remaining = result.split('order')[0]!.split('[').length - 1
      expect(remaining).toBeGreaterThan(0)
      expect(result).toBe(
        `${'[ref '.repeat(remaining)}${'ref '.repeat(400 - remaining)}order${']'.repeat(remaining)} ${copy}`
      )
    }
  )

  it('masks relative file URI labels but keeps the literal ID and adjacent code', () => {
    expect(
      unwrapLocalLinks('[file:private/r.pdf](001234) [File:dir%2Fx.pdf#L2 `ID`](42)', 'literal')
    ).toBe('[r.pdf](001234) [x.pdf `ID`](42)')
  })

  it('masks a local label even when the destination is a web link', () => {
    const target = 'https://example.com/path?ref=42'
    const nested = `${'[ref '.repeat(400)}order${'](/tmp/x)'.repeat(400)}`
    const msg = `[file:private/r.pdf](${target}) [sandbox:/tmp/a.pdf](mailto:a@example.com)`
    expect(unwrapLocalLinks(msg, 'literal')).toBe(
      `[r.pdf](${target}) [a.pdf](mailto:a@example.com)`
    )
    const deep = unwrapLocalLinks(`[file:private/r.pdf ${nested}](${target})`, 'literal')
    expect(deep.startsWith('[r.pdf ')).toBe(true)
    expect(deep.endsWith(`](${target})`)).toBe(true)
  })

  it('masks single-slash and relative file autolinks in literal labels outside code', () => {
    const msg =
      '[<file:/Users/alice/r.pdf> <file:private/x.pdf> `<file:keep/y>`](https://example.com)'
    expect(unwrapLocalLinks(msg, 'literal')).toBe(
      '[r.pdf x.pdf `<file:keep/y>`](https://example.com)'
    )
    expect(unwrapLocalLinks(msg)).toBe(msg)
  })

  it('preserves ordinary File labels for web links and literal numbers', () => {
    const text = '[File: Report](https://example.com) [File: Invoice](001234)'
    expect(unwrapLocalLinks(text, 'literal')).toBe(text)
  })

  it('keeps adjacent inline code and tracking IDs when shortening a local URI', () => {
    expect(
      unwrapLocalLinks(
        '[file:///tmp/r.pdf#L2 `A042`](001234) [file:///tmp/r.pdf?raw=1 [tracking](001234)](999)',
        'literal'
      )
    ).toBe('[r.pdf `A042`](001234) [r.pdf [tracking](001234)](999)')
  })

  it('handles balanced brackets in local link labels and filenames', () => {
    expect(
      unwrapLocalLinks('[ref [Q1]](/private/r.pdf) [file:///private/r[1].pdf](001234)', 'literal')
    ).toBe('ref [Q1] [r[1].pdf](001234)')
  })

  it('masks an outer URI label as well as the nested destinations after the budget', () => {
    const nest = `${'[ref '.repeat(400)}order${'](/tmp/x)'.repeat(400)}`
    const label = `[file:///Users/alice/private/r.pdf ${nest}](001234)`
    const result = unwrapLocalLinks(label, 'literal')
    expect(result.startsWith('[r.pdf ')).toBe(true)
    expect(result).not.toContain('/tmp/')
    expect(result).toContain('order')
    expect(result.endsWith('](001234)')).toBe(true)
  })

  it('masks spaced file: and sandbox:/ URI labels without leaving directory segments', () => {
    const nest = `${'[ref '.repeat(400)}order${'](/tmp/x)'.repeat(400)}`
    expect(
      unwrapLocalLinks(
        '[file:///Users/alice/My Documents/report.pdf](001234) [sandbox:/Users/alice/My Docs/a.pdf](https://example.com)',
        'literal'
      )
    ).toBe('[report.pdf](001234) [a.pdf](https://example.com)')
    expect(
      unwrapLocalLinks(
        '[file:///Users/alice/My Documents/my report.pdf#L2 `ID`](001234)',
        'literal'
      )
    ).toBe('[my report.pdf `ID`](001234)')
    const nested = unwrapLocalLinks(
      `[file:///Users/alice/My Documents/report.pdf ${nest}](001234)`,
      'literal'
    )
    expect(nested).not.toContain('My Documents')
    expect(nested.startsWith('[report.pdf ')).toBe(true)
    expect(nested.endsWith('](001234)')).toBe(true)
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
    expect(unwrapLocalLinks('\\``[stay](/Users/x/a.pdf)` and [out](/Users/x/b.pdf)')).toBe(
      '\\``[stay](/Users/x/a.pdf)` and out'
    )
    expect(unwrapLocalLinks('\\```[stay](/Users/x/a.pdf)`` and [out](/Users/x/b.pdf)')).toBe(
      '\\```[stay](/Users/x/a.pdf)`` and out'
    )
  })

  it('unwraps sandbox:/ links and autolinks without leaking host paths', () => {
    expect(
      unwrapLocalLinks(
        'See [/Users/alice/secret/report.pdf](sandbox:/Users/alice/secret/report.pdf) and [`/Users/alice/secret/report.pdf`](sandbox:/Users/alice/secret/report.pdf).'
      )
    ).toBe('See report.pdf and report.pdf.')
    expect(
      unwrapLocalLinks(
        'Win [C:\\Users\\alice\\secret\\a.ts](sandbox:/C:/Users/alice/secret/a.ts) and [/src/C#/Program.cs](sandbox:/src/C#/Program.cs).'
      )
    ).toBe('Win a.ts and Program.cs.')
    expect(
      unwrapLocalLinks('Open [Quarterly Report](sandbox:/Users/alice/secret/report.pdf).')
    ).toBe('Open Quarterly Report.')
    expect(unwrapLocalLinks('Autolink <sandbox:/Users/alice/secret/report.pdf>.')).toBe(
      'Autolink report.pdf.'
    )
    expect(
      unwrapLocalLinks(
        'See [/Users/alice/secret/a.pdf](sandbox:///Users/alice/secret/a.pdf) and <sandbox:///C:/secret/b.ts>.'
      )
    ).toBe('See a.pdf and b.ts.')
    expect(unwrapLocalLinks('Keep <sandbox://remote/file.pdf> untouched.')).toBe(
      'Keep <sandbox://remote/file.pdf> untouched.'
    )
  })
})
