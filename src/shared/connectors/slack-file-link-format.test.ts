import { describe, expect, it } from 'vitest'
import { redactLocalPaths } from './slack-local-paths'

describe('redactLocalPaths file:// formatting and repeated passes', () => {
  it('handles localhost, WSL, encoded roots, and escaped bare file URLs without leaking usernames or temp paths', () => {
    expect(redactLocalPaths('[ov.conf](file://localhost/Users/ada/.config/ov.conf)')).toBe(
      '`~/.config/ov.conf`'
    )
    expect(redactLocalPaths('[ov.conf](file://wsl.localhost/Ubuntu/home/ada/ov.conf)')).toBe(
      '`~/ov.conf`'
    )
    expect(redactLocalPaths('[ov.conf](file://wsl%24/Ubuntu/home/Ada%23Lovelace/ov.conf)')).toBe(
      '`~/ov.conf`'
    )
    expect(redactLocalPaths('[ov.conf](file://wsl.localhost/Ubuntu/mnt/c/Users/ada/ov.conf)')).toBe(
      '`~/ov.conf`'
    )
    expect(
      redactLocalPaths('[ov.conf](file://wsl.localhost%5CUbuntu%5Chome%5Cada%5Cov.conf)')
    ).toBe('`~\\ov.conf`')
    expect(redactLocalPaths('[secret](file://wsl.localhost/Ubuntu/tmp/secret.log)')).toBe('secret')
    expect(redactLocalPaths('[secret](file://wsl%24/Ubuntu/tmp/secret.log)')).toBe('secret')
    expect(redactLocalPaths('[secret](file://%77sl.localhost/Ubuntu/tmp/secret.log)')).toBe(
      'secret'
    )
    expect(redactLocalPaths('file://wsl%24/Ubuntu/tmp/secret.log')).toBe('secret.log')
    expect(redactLocalPaths('file://%77sl.localhost/Ubuntu/tmp/secret.log')).toBe('secret.log')
    expect(redactLocalPaths('[ov.conf](file://%6cocalhost/Users/ada/ov.conf)')).toBe('`~/ov.conf`')
    expect(redactLocalPaths('[secret](file://%6cocalhost/tmp/secret.log)')).toBe('secret')
    expect(redactLocalPaths('file://%6cocalhost/tmp/secret.log')).toBe('secret.log')
    expect(redactLocalPaths('[ov.conf](file:///%55sers/ada/ov.conf)')).toBe('`~/ov.conf`')
    expect(redactLocalPaths('[ov.conf](file:///%55sers/ada/a%0Ab.conf)')).toBe(
      'ov.conf (`~/a%0Ab.conf`)'
    )
    expect(redactLocalPaths('[x](file:///%74mp/secret.log)')).toBe('x')
    expect(redactLocalPaths('file://localhost/Users/ada/ov.conf')).toBe('~/ov.conf')
    expect(redactLocalPaths('file://wsl.localhost/Ubuntu/home/ada/ov.conf')).toBe('~/ov.conf')
    expect(redactLocalPaths('file://wsl.localhost/Ubuntu/tmp/secret.log')).toBe('secret.log')
    expect(redactLocalPaths('file:///%55sers/ada/a%0Ab.conf')).toBe('~/a%0Ab.conf')
    expect(redactLocalPaths('file:///%43:/Users/ada/private/report.pdf')).toBe(
      '~/private/report.pdf'
    )
    expect(redactLocalPaths('file:///%43%3A/Users/ada/private/report.pdf')).toBe(
      '~/private/report.pdf'
    )
    expect(redactLocalPaths('file:///%74mp/a%0Ab.log')).toBe('a%0Ab.log')
    expect(redactLocalPaths(String.raw`file:///tmp/a\*b`)).toBe(String.raw`a\*b`)
    expect(redactLocalPaths(String.raw`file:///Users/ada/a\*b`)).toBe(String.raw`~/a\*b`)
    expect(redactLocalPaths('file:///etc/hosts')).toBe('file:///etc/hosts')
    expect(redactLocalPaths('[x](/Users/ada/a.md foo /tmp/secret.txt)')).toBe(
      'x (`~/a.md foo secret.txt`)'
    )
  })

  it('formats non-private file:// links and handles code spans, fences, paragraphs, and escapes safely', () => {
    expect(redactLocalPaths('See [hosts](file:///etc/hosts).')).toBe('See `/etc/hosts`.')
    expect(redactLocalPaths('See [system hosts](file:///etc/hosts).')).toBe(
      'See system hosts (`/etc/hosts`).'
    )
    expect(redactLocalPaths('See [report](file://localhost-backup/share/report.pdf).')).toBe(
      'See report.'
    )
    expect(redactLocalPaths('See <file:///etc/hosts|hosts> and <file:///usr/share/doc/a>.')).toBe(
      'See `/etc/hosts` and `/usr/share/doc/a`.'
    )
    expect(redactLocalPaths("[/Users/ada/secret.txt](file:///etc/hosts 'at /tmp/p.txt')")).toBe(
      '~/secret.txt (`/etc/hosts`)'
    )
    // Code spans and fenced blocks still fold home prefixes without adding nested backticks.
    expect(redactLocalPaths('`[ov.conf](file:///Users/stometa/.openviking/server/ov.conf)`')).toBe(
      '`~/.openviking/server/ov.conf`'
    )
    expect(
      redactLocalPaths('```\n[ov.conf](file:///Users/stometa/.openviking/server/ov.conf)\n```')
    ).toBe('```\n~/.openviking/server/ov.conf\n```')
    expect(redactLocalPaths('`[hosts](file:///etc/hosts)`')).toBe('`[hosts](file:///etc/hosts)`')
    // Escaped link brackets still fold home prefixes without turning into inline code.
    expect(redactLocalPaths('\\[ov.conf](file:///Users/stometa/.openviking/server/ov.conf)')).toBe(
      '\\[ov.conf](~/.openviking/server/ov.conf)'
    )
    expect(redactLocalPaths('[cfg](file:///Users/ada/a`b.conf)')).toBe('cfg (~/a`b.conf)')
    // Escaped prose backticks and paragraph/fence boundaries do not swallow prose file links.
    expect(redactLocalPaths('\\` literal [ov.conf](file:///Users/ada/ov.conf) `sample`')).toBe(
      '\\` literal `~/ov.conf` `sample`'
    )
    expect(redactLocalPaths('`foo\\` [ov.conf](file:///Users/ada/ov.conf)')).toBe(
      '`foo\\` `~/ov.conf`'
    )
    expect(
      redactLocalPaths('unmatched `\n```\ncode\n```\n[ov.conf](file:///Users/ada/ov.conf) `sample`')
    ).toBe('unmatched `\n```\ncode\n```\n`~/ov.conf` `sample`')
    expect(redactLocalPaths('unmatched `\n\n[ov.conf](file:///Users/ada/ov.conf) `sample`')).toBe(
      'unmatched `\n\n`~/ov.conf` `sample`'
    )
    // Encoded backticks inside existing code spans/fences stay encoded so they cannot terminate them.
    expect(redactLocalPaths('`[cfg](file:///Users/ada/a%60b.conf)`')).toBe('`cfg (~/a%60b.conf)`')
    expect(redactLocalPaths('``[cfg](file:///Users/ada/a%60%60b.conf)``')).toBe(
      '``cfg (~/a%60%60b.conf)``'
    )
    expect(redactLocalPaths('```\n[cfg](file:///Users/ada/a%60%60%60b.conf)\n```')).toBe(
      '```\ncfg (~/a%60%60%60b.conf)\n```'
    )
    expect(redactLocalPaths('`file:///Users/ada/a%60b.conf`')).toBe('`~/a%60b.conf`')
    expect(redactLocalPaths('`file:///tmp/a%60b.log`')).toBe('`a%60b.log`')
    expect(redactLocalPaths('`[file:///Users/ada/a%60b.conf](file:///Users/ada/r.md)`')).toBe(
      '`~/a%60b.conf (~/r.md)`'
    )
    expect(redactLocalPaths('`<file:///Users/ada/r.md|file:///Users/ada/a%60b.conf>`')).toBe(
      '`~/a%60b.conf (~/r.md)`'
    )
    expect(redactLocalPaths('`[file:///Users/ada/a%60b.conf](/tmp/r.md)`')).toBe('`~/a%60b.conf`')
    // Query/fragment suffixes sanitize embedded local paths while preserving ordinary fragments.
    expect(redactLocalPaths('[x](file:///Users/ada/r.md?source=/Users/bob/private.txt)')).toBe(
      'x (`~/r.md?source=~/private.txt`)'
    )
    expect(redactLocalPaths('[x](file:///Users/ada/r.md?source=/tmp/secret.txt)')).toBe(
      'x (`~/r.md?source=secret.txt`)'
    )
    expect(redactLocalPaths('[x](file:///etc/hosts?source=/Users/bob/private.txt)')).toBe(
      'x (`/etc/hosts?source=~/private.txt`)'
    )
    expect(redactLocalPaths('file:///tmp/r.md?source=/Users/bob')).toBe('r.md')
    expect(
      redactLocalPaths(
        '[x](file:///Users/ada/r.md?source=/Users/Ada%20Lovelace/a.txt&other=/Users/carol/b.txt#L10)'
      )
    ).toBe('x (`~/r.md?source=~/a.txt&other=~/b.txt#L10`)')
    expect(
      redactLocalPaths(
        '[x](file:///etc/hosts?source=C:/Users/Ada%20Lovelace/a%26b.txt&x=/home/bob)'
      )
    ).toBe('x (`/etc/hosts?source=~/a&b.txt&x=~`)')
    expect(redactLocalPaths('[ov.conf](file:///Users/ada/ov.conf#L10-L20)')).toBe(
      '`~/ov.conf#L10-L20`'
    )
  })

  it.each([
    ['[report.pdf](/Users/Ada Lovelace/report.pdf)', '`~/report.pdf`'],
    ['[report.pdf](/Users/Ada Lovelace (Admin)/report.pdf)', '`~/report.pdf`'],
    ['[x](/Users/ada /tmp/secret.txt)', 'x (`~ secret.txt`)'],
    ['[x](file:///Users/ada/a%20/tmp/f.txt)', 'x (`~/a%20/tmp/f.txt`)'],
    ['<file:///Users/ada/a%20/tmp/f.txt|x>', 'x (`~/a%20/tmp/f.txt`)'],
    ['file:///Users/ada/a%20/tmp/f.txt', '~/a%20/tmp/f.txt'],
    [
      '[](file:///Users/ada/My%20Docs/(draft)/tmp/report.txt)',
      '`~/My Docs/(draft)/tmp/report.txt`'
    ],
    ['<file:///Users/ada/My%20Docs/(draft)/tmp/report.txt>', '`~/My Docs/(draft)/tmp/report.txt`'],
    [
      '[](file:///Users/ada/My%20Docs/a%20(draft)/tmp/report.txt)',
      '`~/My Docs/a%20(draft)/tmp/report.txt`'
    ],
    ['see /Users/ada and (note)/tmp/secret.txt', 'see ~ and (note)secret.txt'],
    ['[x](https://x.dev/r)/tmp/secret.txt', '[x](https://x.dev/r)secret.txt'],
    ['copy ~/a /tmp/f.txt', 'copy ~/a f.txt'],
    [String.raw`\/Users/ada/report.txt`, String.raw`\~/report.txt`],
    [String.raw`\/tmp/private/report.txt`, String.raw`\report.txt`],
    ['/(draft)/tmp/report.txt', '/(draft)report.txt'],
    ['//(draft)/tmp/report.txt', '//(draft)report.txt'],
    [String.raw`\/(draft)/tmp/report.txt`, String.raw`\/(draft)report.txt`],
    ['/tmp/build/(draft)/Users/ada/report.txt', 'build(draft)~/report.txt'],
    ['/tmp/~weird/(draft)/Users/ada/report.txt', '~weird(draft)~/report.txt'],
    ['~/build/(draft)/tmp/report.txt', '~/build/(draft)/tmp/report.txt'],
    ['~/a//(draft)/tmp/report.txt', '~/a//(draft)/tmp/report.txt'],
    [String.raw`C:\Users\ada\a\/(draft)/tmp/report.txt`, String.raw`~\a\/(draft)/tmp/report.txt`],
    [
      'prefix /tmp/build/ then ~/ok/(draft)/tmp/report.txt',
      'prefix build then ~/ok/(draft)/tmp/report.txt'
    ]
  ])(
    'preserves folded home components across repeated passes without weakening non-home redaction %#',
    (input, expected) => {
      const once = redactLocalPaths(input)
      expect(once).toBe(expected)
      expect(redactLocalPaths(once)).toBe(expected)
    }
  )

  it.each([
    ["![](/Users/ada/shots/before.png 'before shot')", '`~/shots/before.png`'],
    ["[](/Users/ada/My Docs/a.png 'dir/sub')", '`~/My Docs/a.png`'],
    ["[deck](</Users/ada/My Docs/deck.pdf> 'Q4 deck')", 'deck (`~/My Docs/deck.pdf`)'],
    ['![](/Users/ada/shots/before.png (before shot))', '`~/shots/before.png`'],
    ['[deck](</Users/ada/My Docs/deck.pdf> (Q4 deck))', 'deck (`~/My Docs/deck.pdf`)'],
    [
      String.raw`[deck](</Users/ada/My Docs/deck.pdf> "Q4 \"final\" deck")`,
      'deck (`~/My Docs/deck.pdf`)'
    ],
    [String.raw`![](/Users/ada/shots/before.png "a \"b\" c")`, '`~/shots/before.png`'],
    [String.raw`![](/Users/ada/shots/before.png 'it\'s a shot')`, '`~/shots/before.png`'],
    [String.raw`![](/Users/ada/shots/before.png "a\\")`, '`~/shots/before.png`'],
    ["![](/tmp/shots/before.png 'before shot')", 'before.png'],
    ["[](/tmp/My Docs/a.png 'dir/sub')", 'a.png'],
    [String.raw`[deck](</tmp/My Docs/deck.pdf> "Q4 \"final\" deck")`, 'deck']
  ])(
    'strips Markdown link titles before folding or redacting local destinations %#',
    (input, expected) => {
      expect(redactLocalPaths(input)).toBe(expected)
      expect(redactLocalPaths(expected)).toBe(expected)
    }
  )
})
