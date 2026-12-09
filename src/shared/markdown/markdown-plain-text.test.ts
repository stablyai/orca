import { describe, expect, it } from 'vitest'
import { markdownPlainText } from './markdown-plain-text'

describe('markdownPlainText', () => {
  const cases: [string, string][] = [
    ['**Next:** #60604; __Done__; >= 3; *x\n> y*\n>> z*', 'Next: #60604; Done; >= 3; *x y* z*'],
    ['Use **a.ts\nor b.ts**?\n```ts\n```\n**x\n```ts\n```\ny**', 'Use a.ts or b.ts? **x y**'],
    ['````\n~~~keep-this\n````', '~~~keep-this'],
    [
      'See [report][r] and [docs][].\n[r]: https://a.co\n[docs]: https://a.co/d',
      'See report and docs.'
    ],
    ['已完成**修复** **注意：**🎉**Done**🎉', '已完成修复 注意：🎉Done🎉'],
    ['Updated (**`a.ts`**, **`b.ts`**); ```bash pnpm test', 'Updated (a.ts, b.ts); pnpm test'],
    ['## Summary ##\r\n*unit* _notes_ ~~old~~.\r\n1. Ship', 'Summary unit notes old. Ship'],
    ['> ## Quoted\n> - [x] **First**\n> - [ ] `second_item`', 'Quoted First second_item'],
    [
      'Latency (<1ms): [the **report**](https://en.wikipedia.org/wiki/Foo_(bar)), ![Chart](c.png), [d](<https://a.co/x y>), <https://a.co/a_b>, <https://x.com|Slack> (Promise<void>).',
      'Latency (<1ms): the report, Chart, d, https://a.co/a_b, Slack (Promise<void>).'
    ],
    ['Title\n=====\n[1]: https://a.co\n[PR]: https://a.co ok', 'Title [PR]: https://a.co ok'],
    ['Fix:\n```ts\n# c\n- f\na ** b\n```\nDone.', 'Fix: # c - f a ** b Done.'],
    ['Fixed: ```ts const ok = true ``` and ```go build```', 'Fixed: const ok = true and go build'],
    ['Run `cd C:\\repo\\`, `npm i`, `` `tick` ``', 'Run cd C:\\repo\\, npm i, `tick`'],
    [
      '| S | St |\n| :--- | ---: |\n| A | **Up**<br>v2 |\n| `a | b` | - |\n| x\\|y | ok |',
      'S St A Up v2 a | b - x|y ok'
    ],
    [
      'S | V\n- | -\nA | **Down**\n\n[a]: https://a.co|c2\n---|---',
      'S V A Down [a]: https://a.co c2'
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
      '2 * 3 * 4, 2*3*4, x**2 + y**2 in ~10ms #eng; \\*lit\\* \\`t\\` `code`',
      '2 * 3 * 4, 2*3*4, x**2 + y**2 in ~10ms #eng; *lit* `t` code'
    ],
    [
      'C:\\r\\.git\\c, \\\\s\\a, path=\\\\s\\a, D:\\a\\_t, "**C:\\r\\.git\\c**", C:\\r\\*.ts, C:\\r\\**\\*.ts, "**https://a.co/a_b**"',
      'C:\\r\\.git\\c, \\\\s\\a, path=\\\\s\\a, D:\\a\\_t, "C:\\r\\.git\\c", C:\\r\\*.ts, C:\\r\\**\\*.ts, "https://a.co/a_b"'
    ],
    ['---\n***\n___\n##\n> ', ''],
    ['```ts\n```', ''],
    ['![](https://a.co/i.png)', '']
  ]

  it('strips Markdown syntax while preserving identifiers, globs, math, URLs, and Windows paths', () => {
    for (const [input, expected] of cases) {
      expect(markdownPlainText(input)).toBe(expected)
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
  })
})
