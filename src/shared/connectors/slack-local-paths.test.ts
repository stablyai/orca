import { describe, expect, it } from 'vitest'
import { redactLocalPaths } from './slack-local-paths'

describe('redactLocalPaths', () => {
  it('folds a home image embed to its label and ~/ path', () => {
    expect(
      redactLocalPaths('Here:\n![side by side](~/.orca/reports/bot-share/side.png)\nDone.')
    ).toBe('Here:\nside by side (`~/.orca/reports/bot-share/side.png`)\nDone.')
  })

  it('shows the ~/ path when a home image has no words', () => {
    expect(redactLocalPaths('![](/Users/ada/shots/before.png)')).toBe('`~/shots/before.png`')
  })

  it('keeps remote images and links whole, folding home prefixes in their words', () => {
    const text = '![chart](https://example.com/c.png) and [PR](https://github.com/o/r/pull/1)'
    expect(redactLocalPaths(text)).toBe(text)
    expect(redactLocalPaths('[/Users/ada/r.html](https://share.example/a/1)')).toBe(
      '[~/r.html](https://share.example/a/1)'
    )
    expect(redactLocalPaths('<https://share.example/a/1|/Users/ada/r.html>')).toBe(
      '<https://share.example/a/1|~/r.html>'
    )
  })

  it('keeps a remote URL whole, parentheses and all, beside a real local path', () => {
    const url = 'https://docs.example.com/view/(draft)/Users/ada/report.html'
    expect(redactLocalPaths(`${url} and /Users/ada/a.md`)).toBe(`${url} and ~/a.md`)
    expect(redactLocalPaths(`[report](${url}) and /Users/ada/a.md`)).toBe(
      `[report](${url}) and ~/a.md`
    )
    const nested = 'https://docs.example.com/view/((draft))/Users/ada/report.html'
    expect(redactLocalPaths(`[report](${nested}) and /Users/ada/a.md`)).toBe(
      `[report](${nested}) and ~/a.md`
    )
    expect(redactLocalPaths('[  important  ](https://x.dev/a)')).toBe(
      '[  important  ](https://x.dev/a)'
    )
    expect(redactLocalPaths('![  chart  ](https://x.dev/a.png)')).toBe(
      '![  chart  ](https://x.dev/a.png)'
    )
  })

  it('formats home links with ~/ paths and keeps non-home temp links reduced to labels/names', () => {
    expect(
      redactLocalPaths('Edit [ov.conf](file:///Users/stometa/.openviking/server/ov.conf).')
    ).toBe('Edit `~/.openviking/server/ov.conf`.')
    expect(
      redactLocalPaths('Edit [`ov.conf`](file:///Users/stometa/.openviking/server/ov.conf).')
    ).toBe('Edit `~/.openviking/server/ov.conf`.')
    expect(
      redactLocalPaths('See [ov.conf](file:///Users/stometa/.openviking/server/ov.conf#L10-L20).')
    ).toBe('See `~/.openviking/server/ov.conf#L10-L20`.')
    expect(
      redactLocalPaths('See [OpenViking config](file:///Users/stometa/.openviking/server/ov.conf).')
    ).toBe('See OpenViking config (`~/.openviking/server/ov.conf`).')
    expect(redactLocalPaths('See [the report](/Users/ada/r/report.html).')).toBe(
      'See the report (`~/r/report.html`).'
    )
    expect(redactLocalPaths('[/Users/ada/r.html](/Users/ada/r.html)')).toBe('`~/r.html`')
    expect(redactLocalPaths('See <file:///Users/ada/r/report.html|the report>.')).toBe(
      'See the report (`~/r/report.html`).'
    )
    expect(redactLocalPaths('See <file:///Users/ada/r/report.html|report.html>.')).toBe(
      'See `~/r/report.html`.'
    )
    expect(redactLocalPaths('See <file:///Users/ada/r/report.html>.')).toBe(
      'See `~/r/report.html`.'
    )
    expect(redactLocalPaths('See <file:///tmp/r/report.html>.')).toBe('See report.html.')
    expect(redactLocalPaths('[deck](</Users/ada/My Docs/deck.pdf>)')).toBe(
      'deck (`~/My Docs/deck.pdf`)'
    )
  })

  it.each([
    ['FILE:///Users/ada/private/report.html', '~/private/report.html'],
    ['[report](FiLe:///Users/ada/private/report.html)', 'report (`~/private/report.html`)'],
    ['![chart](FILE:///tmp/private/chart.png)', 'chart'],
    ['<fIlE:///tmp/private/report.html|report>', 'report']
  ])('handles file schemes regardless of case %#', (input, expected) => {
    expect(redactLocalPaths(input)).toBe(expected)
  })

  it.each([
    [
      '[report](https://example.com/r "Saved at /Users/ada/private/report.html")',
      '[report](https://example.com/r "Saved at ~/private/report.html")'
    ],
    [
      "![chart](https://example.com/Users/ada/chart.png 'Saved at FILE:///tmp/private/chart.png') /tmp/next.md",
      "![chart](https://example.com/Users/ada/chart.png 'Saved at chart.png') next.md"
    ],
    [
      '[/Users/ada/report.html](https://example.com/r (Saved at /home/ada/private/report.html))',
      '[~/report.html](https://example.com/r (Saved at ~/private/report.html))'
    ]
  ])(
    'sanitizes local paths in remote reference titles while keeping their destinations %#',
    (input, expected) => {
      expect(redactLocalPaths(input)).toBe(expected)
    }
  )

  it.each([
    [
      String.raw`[x](https://example.test/a "at /tmp/a\"b.md")[y](/tmp/b.md)`,
      String.raw`[x](https://example.test/a "at a\"b.md")y`
    ],
    [
      String.raw`[x](https://example.test/a 'at /tmp/a\'b.md')[y](/tmp/b.md)`,
      String.raw`[x](https://example.test/a 'at a\'b.md')y`
    ],
    [
      String.raw`[x](https://example.test/a (at /tmp/a\)b.md))[y](/tmp/b.md)`,
      String.raw`[x](https://example.test/a (at a\)b.md))y`
    ],
    [
      String.raw`![x](https://example.test/a "at /tmp/a\"b.md")[y](/tmp/b.md)`,
      String.raw`![x](https://example.test/a "at a\"b.md")y`
    ],
    [
      String.raw`![x](https://example.test/a 'at /tmp/a\'b.md')[y](/tmp/b.md)`,
      String.raw`![x](https://example.test/a 'at a\'b.md')y`
    ],
    [
      String.raw`![x](https://example.test/a (at /tmp/a\)b.md))[y](/tmp/b.md)`,
      String.raw`![x](https://example.test/a (at a\)b.md))y`
    ],
    [
      String.raw`[x](https://example.test/a "at /tmp/a\\")[y](/tmp/b.md)`,
      String.raw`[x](https://example.test/a "at a\\")y`
    ],
    [
      String.raw`[x](https://example.test/a 'at /tmp/a\\')[y](/tmp/b.md)`,
      String.raw`[x](https://example.test/a 'at a\\')y`
    ],
    [
      String.raw`[x](https://example.test/a (at /tmp/a\\))[y](/tmp/b.md)`,
      String.raw`[x](https://example.test/a (at a\\))y`
    ]
  ])('keeps title delimiter escapes when shortening local paths %#', (input, expected) => {
    expect(redactLocalPaths(input)).toBe(expected)
  })

  it.each([
    [String.raw`[C:\Users\ada\proj\](https://e.test/x)`, String.raw`[~\proj\](https://e.test/x)`],
    [
      String.raw`![C:\Users\ada\p\](https://e.test/x.png)`,
      String.raw`![~\p\](https://e.test/x.png)`
    ],
    [String.raw`[see /tmp/a\](https://e.test/x)`, String.raw`[see a\](https://e.test/x)`],
    [String.raw`[see /tmp/a\](docs/x.md)`, String.raw`[see a\](docs/x.md)`],
    [String.raw`![/tmp/a\](c.png)`, String.raw`![a\](c.png)`],
    [String.raw`see C:\Users\ada\proj\) now`, String.raw`see ~\proj\) now`],
    [String.raw`[at /tmp/a\*b](https://x.test)`, String.raw`[at a\*b](https://x.test)`]
  ])(
    'keeps an escape of the closing bracket or delimiter after a local path %#',
    (input, expected) => {
      expect(redactLocalPaths(input)).toBe(expected)
      expect(redactLocalPaths(expected)).toBe(expected)
    }
  )

  it('preserves bracketed remote URL targets beside a local report path', () => {
    expect(redactLocalPaths('https://[2001:db8::1]/Users/ada/report.html /Users/ada/a.md')).toBe(
      'https://[2001:db8::1]/Users/ada/report.html ~/a.md'
    )
    expect(redactLocalPaths('https://x.dev/?p=[/Users/ada/report.html] /Users/ada/a.md')).toBe(
      'https://x.dev/?p=[/Users/ada/report.html] ~/a.md'
    )
    expect(
      redactLocalPaths('[remote](https://[2001:db8::1]/Users/ada/report.html) /Users/ada/a.md')
    ).toBe('[remote](https://[2001:db8::1]/Users/ada/report.html) ~/a.md')
    expect(
      redactLocalPaths(
        '[remote](https://[2001:db8::1]/view/(draft)/Users/ada/report.html)[local](/Users/ada/a.md)'
      )
    ).toBe('[remote](https://[2001:db8::1]/view/(draft)/Users/ada/report.html)local (`~/a.md`)')
    expect(redactLocalPaths('https://x.dev/?p=[unclosed /Users/ada/a.md')).toBe(
      'https://x.dev/?p=[unclosed ~/a.md'
    )
  })

  it('preserves excluded system, repository and ambiguous relative images', () => {
    expect(redactLocalPaths('![  system  ](/usr/share/icons/logo.png)')).toBe(
      '![  system  ](/usr/share/icons/logo.png)'
    )
    expect(redactLocalPaths('![  repo  ](src/main/Users/diagram.png)')).toBe(
      '![  repo  ](src/main/Users/diagram.png)'
    )
    expect(redactLocalPaths('![  relative  ](report.png)')).toBe('![  relative  ](report.png)')
    expect(redactLocalPaths('![  local  ](/Users/ada/report.png)')).toBe('local (`~/report.png`)')
  })

  it('ends a nested remote Markdown destination after leading whitespace', () => {
    expect(
      redactLocalPaths('[remote]( https://example.com/(draft))[local](/Users/ada/report.html)')
    ).toBe('[remote]( https://example.com/(draft))local (`~/report.html`)')
    expect(
      redactLocalPaths('[remote](\thttps://example.com/(draft))[local](/Users/ada/report.html)')
    ).toBe('[remote](\thttps://example.com/(draft))local (`~/report.html`)')
    expect(
      redactLocalPaths('[remote](\nhttps://example.com/(draft))[local](/Users/ada/report.html)')
    ).toBe('[remote](\nhttps://example.com/(draft))local (`~/report.html`)')
    expect(
      redactLocalPaths('[remote](https://example.com/(draft))[local](/Users/ada/report.html)')
    ).toBe('[remote](https://example.com/(draft))local (`~/report.html`)')
    expect(
      redactLocalPaths(
        '[remote]( https://[2001:db8::1]/?p=[/Users/ada/r.html]&(draft))[local](/Users/ada/report.html)'
      )
    ).toBe('[remote]( https://[2001:db8::1]/?p=[/Users/ada/r.html]&(draft))local (`~/report.html`)')
    expect(redactLocalPaths('[remote]( https://example.com/(draft))local')).toBe(
      '[remote]( https://example.com/(draft))local'
    )
    expect(
      redactLocalPaths(
        '[remote]( https://example.com/draft\\)/Users/ada/r.html)[local](/Users/ada/report.html)'
      )
    ).toBe('[remote]( https://example.com/draft\\)/Users/ada/r.html)local (`~/report.html`)')
  })

  it.each([
    [
      "[remote](https://example.com/(draft's)/Users/ada/r.html)[local](/Users/ada/report.html)",
      "[remote](https://example.com/(draft's)/Users/ada/r.html)local (`~/report.html`)"
    ],
    [
      "[remote]( https://example.com/(draft's)/Users/ada/r.html)[local](/Users/ada/report.html)",
      "[remote]( https://example.com/(draft's)/Users/ada/r.html)local (`~/report.html`)"
    ],
    [
      "[remote](\thttps://example.com/(draft's)/Users/ada/r.html)[local](/Users/ada/report.html)",
      "[remote](\thttps://example.com/(draft's)/Users/ada/r.html)local (`~/report.html`)"
    ],
    [
      "[remote](\nhttps://example.com/(draft's)/Users/ada/r.html)[local](/Users/ada/report.html)",
      "[remote](\nhttps://example.com/(draft's)/Users/ada/r.html)local (`~/report.html`)"
    ],
    [
      "![remote](https://example.com/(draft's)/Users/ada/r.png)[local](/Users/ada/report.html)",
      "![remote](https://example.com/(draft's)/Users/ada/r.png)local (`~/report.html`)"
    ],
    [
      "![remote]( https://example.com/(draft's)/Users/ada/r.png)[local](/Users/ada/report.html)",
      "![remote]( https://example.com/(draft's)/Users/ada/r.png)local (`~/report.html`)"
    ],
    [
      "![remote](\thttps://example.com/(draft's)/Users/ada/r.png)[local](/Users/ada/report.html)",
      "![remote](\thttps://example.com/(draft's)/Users/ada/r.png)local (`~/report.html`)"
    ],
    [
      "![remote](\nhttps://example.com/(draft's)/Users/ada/r.png)[local](/Users/ada/report.html)",
      "![remote](\nhttps://example.com/(draft's)/Users/ada/r.png)local (`~/report.html`)"
    ]
  ])(
    'preserves punctuation through a balanced remote Markdown destination %#',
    (input, expected) => {
      expect(redactLocalPaths(input)).toBe(expected)
    }
  )

  it('keeps Markdown punctuation and escapes separate from bare-prose URL boundaries', () => {
    expect(
      redactLocalPaths(
        "[remote]( https://example.com/(draft's;v=1+$&@!,)/Users/ada/r.html)[local](/Users/ada/report.html)"
      )
    ).toBe(
      "[remote]( https://example.com/(draft's;v=1+$&@!,)/Users/ada/r.html)local (`~/report.html`)"
    )
    expect(
      redactLocalPaths(
        "![remote]( https://example.com/draft\\)'s/Users/ada/r.png)[local](/Users/ada/report.html)"
      )
    ).toBe("![remote]( https://example.com/draft\\)'s/Users/ada/r.png)local (`~/report.html`)")
    expect(redactLocalPaths("'https://example.com/(draft)' '/Users/ada/report.html'")).toBe(
      "'https://example.com/(draft)' '~/report.html'"
    )
    expect(redactLocalPaths('"https://example.com/(draft)" /Users/ada/report.html')).toBe(
      '"https://example.com/(draft)" ~/report.html'
    )
  })

  it.each([
    [
      '"literal](https://docs.example/(v1)"<file:///tmp/private/r.md|local>)',
      '"literal](https://docs.example/(v1)"local)'
    ],
    [
      '`literal](https://docs.example/(v1)`<file:///tmp/private/r.md|local>)',
      '`literal](https://docs.example/(v1)`local)'
    ],
    [
      '"literal](https://docs.example/(v1)"/tmp/private/r.md)',
      '"literal](https://docs.example/(v1)"r.md)'
    ],
    [
      '"[literal](https://docs.example/(v1)"<file:///tmp/private/r.md|local>)',
      '"[literal](https://docs.example/(v1)"local)'
    ],
    [
      '`[literal](https://docs.example/(v1)`<file:///tmp/private/r.md|local>)',
      '`[literal](https://docs.example/(v1)`local)'
    ],
    [
      '"\\[literal](https://docs.example/(v1)"<file:///tmp/private/r.md|local>)',
      '"\\[literal](https://docs.example/(v1)"local)'
    ],
    [
      '"[literal\\](https://docs.example/(v1)"<file:///tmp/private/r.md|local>)',
      '"[literal\\](https://docs.example/(v1)"local)'
    ]
  ])(
    'retains prose and code boundaries without a complete Markdown reference %#',
    (input, expected) => {
      expect(redactLocalPaths(input)).toBe(expected)
      expect(redactLocalPaths(expected)).toBe(expected)
    }
  )

  it('recognizes complete remote references with nested destinations and titles', () => {
    expect(
      redactLocalPaths(
        '[remote]( https://example.com/(draft\'s)/Users/ada/r.html "review (v1)")[local](/tmp/r.md)'
      )
    ).toBe('[remote]( https://example.com/(draft\'s)/Users/ada/r.html "review (v1)")local')
    expect(
      redactLocalPaths(
        "![remote]( https://example.com/(draft's)/Users/ada/r.png 'review (v1)')[local](/tmp/r.md)"
      )
    ).toBe("![remote]( https://example.com/(draft's)/Users/ada/r.png 'review (v1)')local")
    expect(
      redactLocalPaths(
        "[remote]( https://example.com/(draft's)/Users/ada/r.html (review (v1)))[local](/tmp/r.md)"
      )
    ).toBe("[remote]( https://example.com/(draft's)/Users/ada/r.html (review (v1)))local")
  })

  it.each([
    [
      '[remote](https://x.dev/(draft\\"v1)/Users/ada/r.html)[local](/tmp/private/r.md)',
      '[remote](https://x.dev/(draft\\"v1)/Users/ada/r.html)local'
    ],
    [
      '![remote](https://x.dev/(draft\\"v1)/Users/ada/r.png)[local](/tmp/private/r.md)',
      '![remote](https://x.dev/(draft\\"v1)/Users/ada/r.png)local'
    ],
    [
      '[remote](https://x.dev/(draft\\`v1)/Users/ada/r.html)[local](/tmp/private/r.md)',
      '[remote](https://x.dev/(draft\\`v1)/Users/ada/r.html)local'
    ],
    [
      '![remote](https://x.dev/(draft\\`v1)/Users/ada/r.png)[local](/tmp/private/r.md)',
      '![remote](https://x.dev/(draft\\`v1)/Users/ada/r.png)local'
    ],
    [
      '[remote](https://x.dev/(draft\\<v1)/Users/ada/r.html)[local](/tmp/private/r.md)',
      '[remote](https://x.dev/(draft\\<v1)/Users/ada/r.html)local'
    ],
    [
      '![remote](https://x.dev/(draft\\<v1)/Users/ada/r.png)[local](/tmp/private/r.md)',
      '![remote](https://x.dev/(draft\\<v1)/Users/ada/r.png)local'
    ]
  ])('preserves escaped punctuation in complete remote destinations %#', (input, expected) => {
    expect(redactLocalPaths(input)).toBe(expected)
  })

  it('finds later valid references after a rejected title without changing their destinations', () => {
    expect(
      redactLocalPaths(
        "[broken](https://x.dev/ (draft [remote](https://x.dev/(draft's)/Users/ada/r.html)[local](/tmp/private/r.md)"
      )
    ).toBe("[broken](https://x.dev/ (draft [remote](https://x.dev/(draft's)/Users/ada/r.html)local")
    expect(
      redactLocalPaths(
        '[remote](https://x.dev/(draft\'s)/Users/ada/r.html "review (draft")[local](/tmp/r.md)'
      )
    ).toBe('[remote](https://x.dev/(draft\'s)/Users/ada/r.html "review (draft")local')
  })

  it('folds bare home paths to ~/ while reducing non-home temp paths, in prose and code', () => {
    expect(
      redactLocalPaths(
        'Saved to /Users/ada/.orca/reports/x/report.html, also `~/notes/plan.md`.\n```\ncat /tmp/run/out.log\n```'
      )
    ).toBe('Saved to ~/.orca/reports/x/report.html, also `~/notes/plan.md`.\n```\ncat out.log\n```')
  })

  it('never leaves an OS username or an empty name', () => {
    expect(redactLocalPaths('in /Users/ada and /home/ada/ and C:\\Users\\ada')).toBe(
      'in ~ and ~ and ~'
    )
    expect(redactLocalPaths('in /tmp.')).toBe('in tmp.')
    expect(redactLocalPaths('![](~/)')).toBe('`~`')
  })

  it('covers Windows profiles, /home and /private', () => {
    expect(redactLocalPaths('C:\\Users\\ada\\Desktop\\shot.png')).toBe('~\\Desktop\\shot.png')
    expect(redactLocalPaths('at /home/ada/x/y.csv')).toBe('at ~/x/y.csv')
    expect(redactLocalPaths('at /private/var/folders/ab/T/z.pdf')).toBe('at z.pdf')
  })

  it('leaves system paths, repo paths and URLs alone', () => {
    const text =
      'Run /usr/bin/env, edit src/main/Users/a.ts and docs/tmp/x.md, open https://x.dev/Users/ada/a.png or https://x.dev/?p=/Users/ada, and /etc/hosts.'
    expect(redactLocalPaths(text)).toBe(text)
  })

  it('is stable when applied again', () => {
    const once = redactLocalPaths(
      '![a](/Users/ada/a.png) [b](~/b.md) <file:///tmp/c.txt> /home/ada/d.log `C:\\Users\\ada\\e.csv` [ov.conf](file:///Users/stometa/.openviking/server/ov.conf)'
    )
    expect(once).toBe(
      'a (`~/a.png`) b (`~/b.md`) c.txt ~/d.log `~\\e.csv` `~/.openviking/server/ov.conf`'
    )
    expect(redactLocalPaths(once)).toBe(once)
  })

  it('knows where a root ends and covers WSL homes, separators and titles', () => {
    expect(redactLocalPaths('/mnt/c/Users/ada/Desktop/shot.png')).toBe('~/Desktop/shot.png')
    expect(redactLocalPaths('in /mnt/c/Users/ada')).toBe('in ~')
    expect(redactLocalPaths('/tmp.d and /Usersfoo/a stay')).toBe('/tmp.d and /Usersfoo/a stay')
    expect(redactLocalPaths('see /Users/ada/r/')).toBe('see ~/r/')
    expect(redactLocalPaths('![a](/Users/ada/a.png "A")')).toBe('a (`~/a.png`)')
    expect(redactLocalPaths('![](</Users/ada/My Shots/a.png>)')).toBe('`~/My Shots/a.png`')
    expect(redactLocalPaths('[deck](/Users/ada/My Docs/deck.pdf)')).toBe(
      'deck (`~/My Docs/deck.pdf`)'
    )
    expect(redactLocalPaths('in /tmp. Then /tmp.d')).toBe('in tmp. Then /tmp.d')
  })

  it.each([
    '근무는 월~금/주말 제외입니다',
    '서울~부산/대구 노선',
    '東京~大阪/京都',
    'Пн~Пт/выходные'
  ])('keeps a ~ that joins two words in any script %#', (text) => {
    expect(redactLocalPaths(text)).toBe(text)
  })

  it('folds home paths that non-ASCII text touches without exposing usernames', () => {
    expect(redactLocalPaths('파일은 ~/notes/plan.md에 있습니다')).toBe(
      '파일은 ~/notes/plan.md에 있습니다'
    )
    expect(redactLocalPaths('경로는~/notes/plan.md')).toBe('경로는~/notes/plan.md')
    expect(redactLocalPaths('/Users/홍길동/문서/회의록.md')).toBe('~/문서/회의록.md')
  })

  it.each([
    ['see file:///C:/Users/ada/report.pdf ok', 'see ~/report.pdf ok'],
    ['[report](file:///C:/Users/ada/report.pdf)', 'report (`~/report.pdf`)'],
    ['[report.pdf](file:///C:/Users/ada/My%20Docs/report.pdf)', '`~/My Docs/report.pdf`'],
    ['![](FILE:///c:/Users/ada/shots/a.png)', '`~/shots/a.png`'],
    ['<file:///C:/Users/ada/r.html|the report>', 'the report (`~/r.html`)'],
    ['in file:///C:/Users/ada', 'in ~'],
    ['[report.pdf](file:///C:/Users/Ada%20Lovelace/report.pdf)', '`~/report.pdf`'],
    [
      '[report.pdf](file:///C:/Users/Ada%20Lovelace/My%20Docs/report.pdf)',
      '`~/My Docs/report.pdf`'
    ],
    ['[ov.conf](file:///Users/Ada%20Lovelace/.openviking/ov.conf)', '`~/.openviking/ov.conf`'],
    ['[report.pdf](file:///Users/Ada%23Lovelace/report.pdf)', '`~/report.pdf`'],
    ['[report.pdf](file:///Users/Ada%3FLovelace/report.pdf)', '`~/report.pdf`'],
    ['[report.pdf](file:///Users/Ada%23Lovelace/report.pdf#L10-L20)', '`~/report.pdf#L10-L20`'],
    ['[home](file:///Users/Ada%23Lovelace)', 'home (`~`)'],
    ['[report.pdf](file:///C:/Users/Ada%20Lovelace%20(Admin)/report.pdf)', '`~/report.pdf`'],
    ['[home](file:///C:/Users/Ada%20Lovelace)', 'home (`~`)'],
    ['see file:///C:/Users/Ada%20Lovelace/report.pdf.', 'see ~/report.pdf.'],
    ['<file:///C:/Users/Ada%20Lovelace/report.pdf|report.pdf>', '`~/report.pdf`'],
    ['[report.pdf](</Users/Ada Lovelace/report.pdf>)', '`~/report.pdf`'],
    ['</Users/Ada Lovelace/report.pdf|report.pdf>', '`~/report.pdf`']
  ])('folds Windows file URLs with a slash before the drive %#', (input, expected) => {
    expect(redactLocalPaths(input)).toBe(expected)
    expect(redactLocalPaths(expected)).toBe(expected)
  })

  it('reads balanced brackets in labels without skipping a later local reference', () => {
    expect(redactLocalPaths('[Q1 [final]](https://example.com/r)[report](/tmp/report.html)')).toBe(
      '[Q1 [final]](https://example.com/r)report'
    )
    expect(redactLocalPaths('![Q1 [final]](https://x.dev/a.png) /tmp/b.md')).toBe(
      '![Q1 [final]](https://x.dev/a.png) b.md'
    )
    expect(redactLocalPaths('[Q1 [final]](/Users/ada/r.html)')).toBe('Q1 [final] (`~/r.html`)')
    expect(redactLocalPaths('[[/Users/ada/a.md]](https://x.dev/r)')).toBe(
      '[[~/a.md]](https://x.dev/r)'
    )
    expect(redactLocalPaths('[a [b](/tmp/x.md)')).toBe('[a b')
  })

  it('reads balanced parentheses in local Markdown targets', () => {
    expect(redactLocalPaths('![](/Users/ada/chart(1).png)')).toBe('`~/chart(1).png`')
    expect(redactLocalPaths('[chart](/Users/ada/chart(1).png) and /tmp/b.md')).toBe(
      'chart (`~/chart(1).png`) and b.md'
    )
    expect(redactLocalPaths('![](/Users/ada/a (draft).png "A")')).toBe('`~/a (draft).png`')
    expect(redactLocalPaths('[x](/tmp/a.md) (see notes)')).toBe('x (see notes)')
    const kept = '[x](docs/chart(1).png) ![y](https://x.dev/c(1).png)'
    expect(redactLocalPaths(kept)).toBe(kept)
  })

  it.each([
    ['[x](docs/a.md (/Users/ada/b.md))', '[x](docs/a.md (~/b.md))'],
    ['![chart](chart.png (/Users/ada/chart.png))', '![chart](chart.png (~/chart.png))'],
    ['[x](<https://x.dev> (/Users/ada/a.md))', '[x](<https://x.dev> (~/a.md))'],
    ['[x](a.md (draft: /tmp/r.html))', '[x](a.md (draft: r.html))'],
    ['[x](#anchor (/Users/ada/a.md))', '[x](#anchor (~/a.md))'],
    ['[a]((/tmp/x))', '[a]((x))'],
    ['[x](docs/a.md "/Users/ada/b.md")', '[x](docs/a.md "~/b.md")'],
    ["![y](c.png '/tmp/r/c.png')", "![y](c.png 'c.png')"]
  ])('sanitizes local paths in the titles of kept destinations %#', (input, expected) => {
    expect(redactLocalPaths(input)).toBe(expected)
    expect(redactLocalPaths(expected)).toBe(expected)
  })

  it('folds bare Windows paths with spaces without leaving the OS username', () => {
    expect(redactLocalPaths('C:\\Users\\ada\\My Docs\\deck.pdf')).toBe('~\\My Docs\\deck.pdf')
  })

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
      'See report (`//localhost-backup/share/report.pdf`).'
    )
    expect(redactLocalPaths('See <file:///opt/app/ov.conf|ov.conf> and <file:///opt/app/a>.')).toBe(
      'See `/opt/app/ov.conf` and `/opt/app/a`.'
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
    'strips single-quoted, parenthesized and escaped Markdown titles from local targets %#',
    (input, expected) => {
      expect(redactLocalPaths(input)).toBe(expected)
      expect(redactLocalPaths(expected)).toBe(expected)
    }
  )
})
