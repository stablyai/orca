import { describe, expect, it } from 'vitest'
import { markdownPlainText } from './markdown-plain-text'

describe('markdownPlainText', () => {
  const cases: [string, string][] = [
    ['**Next:** merge PR #60604', 'Next: merge PR #60604'],
    [
      '已完成**修复**并推送 **注意：**请查看 🎉**Done**🎉',
      '已完成修复并推送 注意：请查看 🎉Done🎉'
    ],
    ['Updated (**`a.ts`**, **`b.ts`**)', 'Updated (a.ts, b.ts)'],
    [
      '## Summary ##\r\nAll *unit* tests pass; _notes_ ~~old~~.\r\n1. Ship',
      'Summary All unit tests pass; notes old. Ship'
    ],
    ['> ## Quoted\n> - [x] **First**\n> - [ ] `second_item`', 'Quoted First second_item'],
    ['>= 3 retries kept verbatim', '>= 3 retries kept verbatim'],
    [
      'See [the **report**](https://en.wikipedia.org/wiki/Foo_(bar)), ![Chart](c.png), <https://example.com/a_b>, <https://x.com|Slack link>.',
      'See the report, Chart, https://example.com/a_b, Slack link.'
    ],
    [
      'Title\n=====\n[1]: https://example.com\n[PR]: https://example.com merged',
      'Title [PR]: https://example.com merged'
    ],
    [
      'Fixed:\n```ts\n# comment\n- flag\nconst x = a ** b\n```\nReady.',
      'Fixed: # comment - flag const x = a ** b Ready.'
    ],
    ['```bash pnpm test', 'pnpm test'],
    ['Fixed: ```ts const ok = true ``` and ```go build```', 'Fixed: const ok = true and go build'],
    [
      'Run `cd C:\\repo\\` then `npm i` and `` `tick` ``',
      'Run cd C:\\repo\\ then npm i and `tick`'
    ],
    [
      '| Service | Status |\n| :--- | ---: |\n| API | **Up**<br>v2 |\n| `a | b` | - |\n| x\\|y | ok |',
      'Service Status API Up v2 a | b - x|y ok'
    ],
    ['State | Value\n- | -\nAPI | **Down**', 'State Value API Down'],
    [
      '## Status | Service | Status | | --- | --- | | API | **Up** | ## Next steps',
      'Status Service Status API Up Next steps'
    ],
    ['See [Deploy report](https://console.example.com/long/truncated/path', 'See Deploy report'],
    [
      'Check foo_bar_baz, __init__.py, the __init__ method, src/__tests__/foo.test.ts, __important note__, and var_ / foo___.',
      'Check foo_bar_baz, __init__.py, the __init__ method, src/__tests__/foo.test.ts, important note, and var_ / foo___.'
    ],
    [
      'Run ls *.ts *.tsx, src/*.ts lib/*.js, src/**/file.ts lib/**/file.js, and **.ts *.tsx **.js',
      'Run ls *.ts *.tsx, src/*.ts lib/*.js, src/**/file.ts lib/**/file.js, and **.ts *.tsx **.js'
    ],
    [
      'Open **/tmp/config.json**, **https://example.com/**., and **Run *.ts**',
      'Open /tmp/config.json, https://example.com/., and Run *.ts'
    ],
    [
      'Compute 2 * 3 * 4, 2*3*4, x**2 + y**2 in ~10ms for #eng',
      'Compute 2 * 3 * 4, 2*3*4, x**2 + y**2 in ~10ms for #eng'
    ],
    [
      'Paths: C:\\repo\\.git\\config, \\\\server\\share, D:\\a\\_temp, **C:\\repo\\.git\\config**, C:\\repo\\*.ts, C:\\repo\\**\\*.ts, **https://example.com/a_b**',
      'Paths: C:\\repo\\.git\\config, \\\\server\\share, D:\\a\\_temp, C:\\repo\\.git\\config, C:\\repo\\*.ts, C:\\repo\\**\\*.ts, https://example.com/a_b'
    ],
    ['Keep \\*literal\\* and \\`tick\\` and `code`', 'Keep *literal* and `tick` and code'],
    ['---\n***\n___\n##\n> ', ''],
    ['```ts\n```', ''],
    ['![](https://example.com/img.png)', '']
  ]

  it('strips Markdown syntax while preserving identifiers, globs, math, URLs, and Windows paths', () => {
    for (const [input, expected] of cases) {
      expect(markdownPlainText(input)).toBe(expected)
    }
  })

  it('stays linear on large inputs with unmatched delimiters', () => {
    const unclosedBold = '**a '.repeat(4_000).trim()
    const unclosedLinks = `${'[a](http://x'.repeat(4_000)})`
    const nestedInvalid = `${'[a]('.repeat(2_000)}x y${')'.repeat(2_000)}`
    expect(markdownPlainText(unclosedBold)).toBe(unclosedBold)
    expect(markdownPlainText(unclosedLinks)).toBe(`${'[a](http://x'.repeat(3_999)}a`)
    expect(markdownPlainText(nestedInvalid)).toBe(nestedInvalid)
    expect(markdownPlainText('a|b\n---|---\n'.repeat(2_000))).toBe('a b '.repeat(2_000).trim())
  })
})
