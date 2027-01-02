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

  it('keeps a web page at /home, but no folder in /home', () => {
    const text = "`/home`, /home/, /home?tab=2. router.push('/home') 首页是 /home。 Open “/home”."
    expect(redactLocalPaths(text)).toBe(text)
    const folders = '/home/ada, /home/#ada, /home?next=/home/ada/x, file:///home'
    expect(redactLocalPaths(folders)).toBe('~, ~, x, home')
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

  it.each([
    [String.raw`Saved to \\wsl$\Ubuntu\home\ada\report.pdf.`, String.raw`Saved to ~\report.pdf.`],
    [
      String.raw`at \\wsl.localhost\Ubuntu\home\ada\Desktop\shot.png`,
      String.raw`at ~\Desktop\shot.png`
    ],
    ['see //wsl$/Ubuntu/home/ada/x.csv ok', 'see ~/x.csv ok'],
    ['see //wsl.localhost/Ubuntu/tmp/out.log ok', 'see out.log ok'],
    ['see file://wsl.localhost/Ubuntu/home/ada/report.pdf ok', 'see ~/report.pdf ok'],
    ['see file:////wsl$/Ubuntu/tmp/a.txt ok', 'see a.txt ok'],
    ['see FILE://WSL.LOCALHOST/Ubuntu/home/ada/report.pdf ok', 'see ~/report.pdf ok'],
    [String.raw`in \\wsl$\Ubuntu\home\ada and \\wsl.localhost\Ubuntu\root`, 'in ~ and ~'],
    ['in file://wsl.localhost/Ubuntu/home/ada/', 'in ~'],
    [String.raw`[report](\\wsl$\Ubuntu\home\ada\report.pdf)`, 'report (`~\\report.pdf`)'],
    [String.raw`![](<\\wsl.localhost\Ubuntu\home\ada\My Shots\a.png>)`, '`~\\My Shots\\a.png`'],
    ['<file://wsl.localhost/Ubuntu/home/ada/r.html|the report>', 'the report (`~/r.html`)'],
    [String.raw`<\\wsl$\Ubuntu\home\ada\r.html>`, '`~\\r.html`'],
    ['`\\\\wsl.localhost\\Ubuntu\\home\\ada\\plan.md`', '`~\\plan.md`'],
    [
      String.raw`see \\wsl$\Ubuntu\home\ada\My Docs\secret.txt now`,
      String.raw`see ~\My Docs\secret.txt now`
    ],
    [
      String.raw`at \\wsl$\Ubuntu\mnt\Alice (Work)\private\report.txt, https://x.dev/a`,
      'at report.txt, https://x.dev/a'
    ],
    [String.raw`\\wsl$\Ubuntu\tmp\a.txt https://x.dev/b/c`, 'a.txt https://x.dev/b/c'],
    [`(${String.raw`\\wsl$\Ubuntu\tmp\a.txt`})\nnext/line`, '(a.txt)\nnext/line'],
    [String.raw`(\\wsl$\Ubuntu\home\ada)`, '(~)'],
    [String.raw`(see \\wsl$\Ubuntu\home\ada).`, '(see ~).'],
    [String.raw`x \\wsl$\Ubuntu\root) y`, 'x ~) y'],
    [String.raw`at \\wsl$\Ubuntu\mnt\Alice (Work)\a.txt)`, 'at a.txt)'],
    [String.raw`open \\wsl$\Ubuntu\ now`, 'open Ubuntu now'],
    ['\\\\wsl$\\Ubuntu\\', 'Ubuntu']
  ])(
    'folds WSL home paths and redacts non-home WSL UNC paths and file URLs %#',
    (input, expected) => {
      expect(redactLocalPaths(input)).toBe(expected)
      expect(redactLocalPaths(expected)).toBe(expected)
    }
  )

  it('folds bare Windows paths with spaces without leaving the OS username', () => {
    expect(redactLocalPaths('C:\\Users\\ada\\My Docs\\deck.pdf')).toBe('~\\My Docs\\deck.pdf')
  })

  it.each([
    ['/c/Users/morgan/repo/a.ts', '~/repo/a.ts'],
    ['in /c/Users/morgan', 'in ~'],
    ['/cygdrive/c/Users/morgan/a.ts', '~/a.ts'],
    ['in /cygdrive/c/Users/morgan', 'in ~'],
    [String.raw`c:\users\morgan\a.ts`, String.raw`~\a.ts`],
    [String.raw`in c:\users\morgan`, 'in ~'],
    ['/users/morgan/a.ts', '~/a.ts'],
    ['in /users/morgan', 'in ~'],
    ['file://localhost/Users/morgan/a.ts', '~/a.ts'],
    ['in file://localhost/Users/morgan', 'in ~'],
    ['file://localhost/C:/Users/morgan/a.ts', '~/a.ts'],
    ['file:/Users/morgan/a.ts', '~/a.ts'],
    ['in file:/Users/morgan', 'in ~'],
    ['cmd -I/Users/morgan/include', 'cmd -I~/include'],
    ['cc -o/Users/morgan/out a.c', 'cc -o~/out a.c'],
    [String.raw`cl -IC:\Users\morgan\include`, String.raw`cl -I~\include`],
    ['gcc -I~/include -L/opt/morgan/lib', 'gcc -I~/include -Llib'],
    [String.raw`\\fileserver\share\morgan\a.ts`, 'a.ts'],
    ['//fileserver/share/morgan/a.ts', 'a.ts'],
    ['file://fileserver/share/morgan/a.ts', 'a.ts'],
    [String.raw`\\wsl.localhost.example.com\Ubuntu\a.txt`, 'a.txt'],
    [String.raw`D:\work\morgan\repo\a.ts`, 'a.ts'],
    ['D:/work/morgan/repo/a.ts', 'a.ts'],
    ['/mnt/d/work/morgan/a.ts', 'a.ts'],
    ['/opt/morgan/app/config.yaml', 'config.yaml'],
    ['/Volumes/Work/morgan/a.ts', 'a.ts'],
    ['/var/www/morgan/index.html', 'index.html'],
    ['~morgan/a.ts', '~/a.ts'],
    ['in ~morgan/', 'in ~'],
    [String.raw`C:\Documents and Settings\morgan\a.ts`, String.raw`~\a.ts`],
    [String.raw`in C:\Documents and Settings\morgan`, 'in ~'],
    [String.raw`[report](\\fileserver\share\morgan\a.ts)`, 'report'],
    [String.raw`![chart](\\fileserver\share\morgan\chart.png)`, 'chart'],
    ['[report](file://fileserver/share/morgan/a.ts)', 'report'],
    ['[report](//wsl$/Ubuntu/home/morgan/a.ts)', 'report (`~/a.ts`)']
  ])(
    'redacts Git Bash, lowercase, localhost file URL, glued-flag, UNC, and non-home roots %#',
    (input, expected) => {
      expect(redactLocalPaths(input)).toBe(expected)
      expect(redactLocalPaths(expected)).toBe(expected)
      expect(expected).not.toContain('morgan')
    }
  )
})

describe('redactLocalPaths after a URL in Chinese and Japanese text', () => {
  it.each([
    [
      '详情见https://example.com/a，文件在/Users/ada/secret/b.md',
      '详情见https://example.com/a，文件在~/secret/b.md'
    ],
    ['（https://example.com/a）/home/ada', '（https://example.com/a）~'],
    [
      String.raw`「https://example.com/a」はC:\Users\Ada Lovelace\b.md`,
      String.raw`「https://example.com/a」は~\b.md`
    ],
    [
      '详情见https://example.com/a，日志在/tmp/log.txt，PR是https://github.com/o/r/pull/5',
      '详情见https://example.com/a，日志在log.txt，PR是https://github.com/o/r/pull/5'
    ],
    ['“https://example.com/a”和/Users/ada/b.md', '“https://example.com/a”和~/b.md'],
    // Read as one path, this would show the second path's account name.
    [String.raw`https://example.com/a，\\wsl$\Ubuntu\x /Users/ada`, 'https://example.com/a，x ~']
  ])('hides a path that follows the punctuation after a URL %#', (input, expected) => {
    expect(redactLocalPaths(input)).toBe(expected)
  })

  it('keeps URLs that hold such text, and whole link destinations', () => {
    const text =
      'https://ja.wikipedia.org/wiki/ジョン・スミス https://zh.wikipedia.org/wiki/北京（城市） https://example.com/wiki/北京/home/ada https://example.com/…/home/ada https://example.com/L’été/home/ada https://example.com/a，[my docs](https://example.com/图，一/home/ada) https://example.com/a[my docs](         https://example.com/图，一/home/ada)'
    expect(redactLocalPaths(text)).toBe(text)
  })
})

describe('redactLocalPaths with a spaced user-profile name', () => {
  it.each([
    [
      String.raw`Saved to C:\Users\John Smith\Documents\secret.txt now`,
      String.raw`Saved to ~\Documents\secret.txt now`
    ],
    [
      String.raw`C:\Users\John Middle Smith\Documents\secret.txt`,
      String.raw`~\Documents\secret.txt`
    ],
    [
      String.raw`/Users/bob C:\Users\John Smith\Documents\secret.txt`,
      String.raw`~ ~\Documents\secret.txt`
    ],
    [String.raw`C:\Users\bob path=C:\Users\John\secret.txt`, String.raw`~ path=~\secret.txt`],
    [String.raw`C:\Users\bob TCP/IP notes`, '~ TCP/IP notes'],
    [String.raw`\\wsl$\Ubuntu\home\John Smith\repo\file.ts`, String.raw`~\repo\file.ts`],
    [String.raw`C:\Users\Jane Doe\file.txt`, String.raw`~\file.txt`],
    ['Look in "C:\\Users\\John Smith\\"', String.raw`Look in "~ Smith\"`],
    [String.raw`cd C:\Users\bob; .\build.ps1`, String.raw`cd ~; .\build.ps1`],
    [String.raw`cp C:\Users\bob src\index.ts`, String.raw`cp ~ src\index.ts`]
  ])('folds the whole profile path without leaking the username %#', (input, expected) => {
    expect(redactLocalPaths(input)).toBe(expected)
    expect(redactLocalPaths(expected)).toBe(expected)
  })
})

describe('redactLocalPaths with spaced folders in bare prose', () => {
  it.each([
    ['see /Users/ada/My Docs/secret.txt now', 'see ~/My Docs/secret.txt now'],
    [
      String.raw`at C:\Users\Ada Lovelace\My Documents\report.pdf.`,
      String.raw`at ~\My Documents\report.pdf.`
    ],
    ['/Users/ada/My Docs/my file.pdf and next', '~/My Docs/my file.pdf and next'],
    ['~/Library/Application Support/orca/x.log', '~/Library/Application Support/orca/x.log'],
    [String.raw`C:\Program Files\Orca\a.exe`, 'a.exe'],
    ['cp /Users/ada/a.txt /Users/ada/b.txt', 'cp ~/a.txt ~/b.txt'],
    ['/Users/ada/repo origin/main is ahead', '~/repo origin/main is ahead'],
    ['/tmp/a.txt src/x.ts', 'a.txt src/x.ts'],
    ['/Users/ada/a.txt and/or more', '~/a.txt and/or more'],
    ['at /Users/ada/auth.ts:42 Login/logout', 'at ~/auth.ts:42 Login/logout'],
    ['cat /Users/ada/app.properties Docs/guide.md', 'cat ~/app.properties Docs/guide.md'],
    ['cp /tmp/build Docs/guide.md', 'cp build Docs/guide.md'],
    ['diff /tmp/Old Docs/guide.md', 'diff Old Docs/guide.md'],
    [String.raw`copy C:\build Docs\guide.md`, String.raw`copy build Docs\guide.md`],
    ['open "/Users/ada/Acme Corp/plan.pdf" now', 'open "~/Acme Corp/plan.pdf" now'],
    ['at /Volumes/Old Mac/Users/ada/x.txt', 'at x.txt'],
    ['at /Volumes/Old Mac/Users/Ada Lovelace/x.txt', 'at x.txt'],
    [String.raw`at D:\User Profiles\ada\x.txt`, 'at x.txt'],
    [String.raw`at D:\User Profiles\Ada Lovelace\x.txt`, 'at x.txt']
  ])(
    'folds home paths and reduces non-home paths while keeping surrounding words %#',
    (input, expected) => {
      expect(redactLocalPaths(input)).toBe(expected)
    }
  )
})

describe('redactLocalPaths before Chinese and Japanese text', () => {
  it.each([
    [
      '改了 /Users/ada/app/a.ts、/Users/ada/app/b.ts、/Users/ada/app/c.ts 三个文件',
      '改了 ~/app/a.ts、~/app/b.ts、~/app/c.ts 三个文件'
    ],
    ['代码在 /Users/ada/app，登录/注册没过', '代码在 ~/app，登录/注册没过'],
    [
      '代码在 /Users/ada/app，测试没有通过，不要部署；登录/注册页面还在用旧的index.html',
      '代码在 ~/app，测试没有通过，不要部署；登录/注册页面还在用旧的index.html'
    ],
    [
      '/Users/ada/app：修改了src/a.ts、src/b.ts和src/c.ts',
      '~/app：修改了src/a.ts、src/b.ts和src/c.ts'
    ],
    [
      '脚本在 /Users/ada/app，先执行../setup.sh，再执行./run.sh',
      '脚本在 ~/app，先执行../setup.sh，再执行./run.sh'
    ],
    [
      '项目在 /Users/ada/app，打开127.0.0.1:3000/index.html',
      '项目在 ~/app，打开127.0.0.1:3000/index.html'
    ],
    ['レポートは（/tmp/run/report.md）承認/却下', 'レポートは（report.md）承認/却下'],
    ['请看/Users/ada/out/a.ts:12里的登录/注册', '请看~/out/a.ts:12里的登录/注册'],
    [
      String.raw`C:\Users\ada\a.md、\\wsl$\Ubuntu\home\ada\b.md，登录/注册`,
      String.raw`~\a.md、~\b.md，登录/注册`
    ]
  ])('keeps the words after a path %#', (input, expected) => {
    expect(redactLocalPaths(input)).toBe(expected)
    expect(redactLocalPaths(expected)).toBe(expected)
  })

  it.each([
    ['/Users/李四，ada/x.md', '~/x.md'],
    ['/Volumes/Mac/Users/李四，ada/x.md', 'x.md'],
    ['/tmp/a.b，c/Users/ada/x.md', 'x.md'],
    [String.raw`\\wsl$\Ubuntu\tmp\a.md，/home/Ada Lovelace/x.md`, 'x.md'],
    [String.raw`\\wsl$\Ubuntu\tmp\a.md，/home/Ada (Lovelace)/x.md`, 'x.md'],
    ['/Users/ada/报告（终稿）/x.md', '~/报告（终稿）/x.md'],
    [
      '见 /Users/ada/客户，机密/计划。旧/x.md，登录/注册没过',
      '见 ~/客户，机密/计划。旧/x.md，登录/注册没过'
    ],
    [String.raw`D:\客户、机密\x.md、/tmp/报告：终稿/y.md`, 'x.md、y.md'],
    ['`/Users/ada/v1.0，终稿/x.md`', '`~/v1.0，终稿/x.md`'],
    ['`cat /Users/ada/客户，机密/计划/x.md`', '`cat ~/客户，机密/计划/x.md`'],
    ['"/Users/ada/a.md、/Users/ada/客户，机密/x.md"', '"~/a.md、~/客户，机密/x.md"'],
    [
      String.raw`"C:\Users\ada\notes.md中文\private\x.txt"`,
      String.raw`"~\notes.md中文\private\x.txt"`
    ]
  ])(
    'still hides account names and non-home folders that hold such punctuation %#',
    (input, expected) => {
      expect(redactLocalPaths(input)).toBe(expected)
    }
  )
})
