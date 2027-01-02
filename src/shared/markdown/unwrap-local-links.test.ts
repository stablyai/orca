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

  it('shortens absolute path labels with line numbers even when the target uses a fragment', () => {
    const reply = [
      '[/demo/a.ts:42](/demo/a.ts#L42)',
      '[C:\\src\\a.ts:42:7](file:///c:/src/a.ts)',
      '[/demo/a.ts:8:3](/demo/a.ts:8)',
      '[/demo/a.ts:8:3](/demo/a.ts:9)',
      '[/demo/a.ts:8:3](/demo/a.ts:8:5)',
      '[/demo/a.ts:8-12](/demo/a.ts:8)',
      '[/demo/a.ts:42#parseConfig](/demo/a.ts)',
      '[/other/a.ts:42](/demo/a.ts)',
      '[D:/src/a.ts:42](C:/src/a.ts)',
      '[Read more](/demo/a.ts)',
      '[docs](https://example.com/a.ts#L42)'
    ].join(' ')
    expect(unwrapLocalLinks(reply)).toBe(
      'a.ts:42 a.ts:42:7 a.ts:8:3 a.ts:8:3 a.ts:8:3 a.ts:8-12 /demo/a.ts:42#parseConfig /other/a.ts:42 D:/src/a.ts:42 Read more [docs](https://example.com/a.ts#L42)'
    )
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
