import { describe, expect, it } from 'vitest'
import { markdownPlainText } from './markdown-plain-text'

describe('markdownPlainText', () => {
  const cases: [string, string][] = [
    ['**Next:** #60604; Build**kite**; __Done__; >= 3', 'Next: #60604; Buildkite; Done; >= 3'],
    ['Use **a.ts\nor b.ts**?\n```ts\n```\n**x\n```ts\n```\ny**', 'Use a.ts or b.ts? **x y**'],
    ['````\n~~~keep-this\n````\n*x\n> y*\n>> z*', '~~~keep-this *x y* z*'],
    [
      '[r][r], [docs][], [g][g]\n[r]: https://a.co\n[docs]: https://a.co/d\n[g]: ./g.md',
      'r, docs, g'
    ],
    ['已完成**修复** **注意：**🎉**Done**🎉', '已完成修复 注意：🎉Done🎉'],
    ['Updated (**`a.ts`**, **`b.ts`**); ```bash pnpm test', 'Updated (a.ts, b.ts); pnpm test'],
    ['## Summary ##\r\n*unit* _notes_ ~~old~~.\r\n1. Ship', 'Summary unit notes old. Ship'],
    [
      '> ## Q\n> - [x] **1st**\n> - [ ] `a_b`\n> ~~~sh\n>     ~~~\n> echo **lit**\n> ~~~',
      'Q 1st a_b ~~~ echo **lit**'
    ],
    [
      'Latency (<1ms): [the **r**](https://en.wikipedia.org/wiki/Foo_(bar)), ![C](c.png), [d](<https://a.co/x y>), <https://a.co/a_b>, <https://x.com|Slack> (Promise<void>).',
      'Latency (<1ms): the r, C, d, https://a.co/a_b, Slack (Promise<void>).'
    ],
    ['[doc](</tmp/a)b.md>), [report](<file:///tmp/my dir/v(1).pdf>)', 'doc, report'],
    ['[a](<https://a.co/x y> "Title"), [b](<https://a.co/p(q> \'My \\\'Title\\\'\')', 'a, b'],
    ['[c](</tmp/a)b.md> (v \\) 1))', 'c'],
    ['[bad](<https://a.co/x y>"No Space")', '[bad](<https://a.co/x y>"No Space")'],
    ['Open [dir](<C:\\Users\\my dir\\>) now', 'Open dir now'],
    ['[bad](<https://a.co/x [good](<https://b.co/y)z>)', '[bad](<https://a.co/x good'],
    ['](<broken) [good](url) then >)', '](<broken) good then >)'],
    ['[x](<foo)\nurgent: deploy >) done', 'x urgent: deploy >) done'],
    ['Title\n=====\n[1]: https://a.co\n[PR]: https://a.co ok', 'Title [PR]: https://a.co ok'],
    ['Fix:\n```ts\n# c\n- f\na ** b\n```\nDone.', 'Fix: # c - f a ** b Done.'],
    ['Fixed: ```ts const ok = true ``` and ```go build```', 'Fixed: const ok = true and go build'],
    ['Run `cd C:\\repo\\`, `npm i`, `` `tick` ``', 'Run cd C:\\repo\\, npm i, `tick`'],
    [
      '| S | St |\n| :--- | ---: |\n| A | **Up**<br>v2 |\n| `a\\|b` | - |\n| x\\|y | ok |',
      'S St A Up v2 a|b - x|y ok'
    ],
    [
      'S | V\n- | -\nA | **Down**\n\n[a]: https://a.co|c2\n---|---\n\n| grep a | wc',
      'S V A Down [a]: https://a.co c2 | grep a | wc'
    ],
    ['## S | A | B | | --- | --- | | 1 | **Up** | ## Next', 'S A B 1 Up Next'],
    ['See [Deploy](https://console.example.com/long/truncated/path', 'See Deploy'],
    [
      'foo_bar_baz, __init__.py, __init__, src/__tests__/a.test.ts, __important note__, var_ / foo___',
      'foo_bar_baz, __init__.py, __init__, src/__tests__/a.test.ts, important note, var_ / foo___'
    ],
    [
      'ls *.ts *.tsx, src/*.ts lib/*.js, src/**/file.ts lib/**/file.js, **.ts *.tsx **.js',
      'ls *.ts *.tsx, src/*.ts lib/*.js, src/**/file.ts lib/**/file.js, **.ts *.tsx **.js'
    ],
    [
      'Open **/tmp/a.json**, **https://a.co/**., **Run *.ts**',
      'Open /tmp/a.json, https://a.co/., Run *.ts'
    ],
    [
      'The plan costs \\$20 per seat, up from \\$15. Cache: C:\\repo\\$cache',
      'The plan costs $20 per seat, up from $15. Cache: C:\\repo\\$cache'
    ],
    [
      '2 * 3 * 4, 2*3*4, x**2 + y**2 in ~10ms #eng; \\*lit\\* \\`t\\` `code`',
      '2 * 3 * 4, 2*3*4, x**2 + y**2 in ~10ms #eng; *lit* `t` code'
    ],
    [
      'C:\\r\\.git\\c, \\\\s\\a, path=\\\\s\\a, D:\\a\\_t, "**C:\\r\\.git\\c**", C:\\r\\*.ts, C:\\r\\**\\*.ts, "**https://a.co/a_b**"',
      'C:\\r\\.git\\c, \\\\s\\a, path=\\\\s\\a, D:\\a\\_t, "C:\\r\\.git\\c", C:\\r\\*.ts, C:\\r\\**\\*.ts, "https://a.co/a_b"'
    ]
  ]

  it('strips Markdown syntax while preserving identifiers, globs, math, URLs, and Windows paths', () => {
    for (const [input, expected] of cases) {
      expect(markdownPlainText(input)).toBe(expected)
    }
    for (const empty of ['---\n***\n___\n##\n> ', '```ts\n```', '![](https://a.co/i.png)']) {
      expect(markdownPlainText(empty)).toBe('')
    }
  })

  it('stays linear on large inputs with unmatched delimiters', () => {
    const bold = '**a '.repeat(4_000).trim()
    const links = `${'[a](http://x'.repeat(4_000)})`
    const invalid = `${'[a]('.repeat(2_000)}x y${')'.repeat(2_000)}`
    const ref = `${'['.repeat(2_000)}a${'][]'.repeat(2_000)}`
    expect(markdownPlainText(bold)).toBe(bold)
    expect(markdownPlainText(links)).toBe(`${'[a](http://x'.repeat(3_999)}a`)
    expect(markdownPlainText(invalid)).toBe(invalid)
    expect(markdownPlainText(`[x]: https://a.co\n${ref}`)).toBe(ref)
    expect(markdownPlainText(`${'-|-\n'.repeat(1_000)}${'-'.repeat(4_000)}`)).toBe('')
    expect(markdownPlainText(`\`\`\`${' '.repeat(4_000)}!`)).toBe('!')
    expect(markdownPlainText('a|b\n---|---\n'.repeat(2_000))).toBe('a b '.repeat(2_000).trim())
    const unclosedTitle = '[a](<x> "y '.repeat(2_000) + '"z'
    expect(markdownPlainText(unclosedTitle)).toBe(unclosedTitle)
  })
})
