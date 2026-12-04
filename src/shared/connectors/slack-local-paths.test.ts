import { describe, expect, it } from 'vitest'
import { formatOwnerSlackLocalPaths, redactLocalPaths } from './slack-local-paths'

describe('redactLocalPaths', () => {
  it('turns a local image embed into its words', () => {
    expect(
      redactLocalPaths('Here:\n![side by side](~/.orca/reports/bot-share/side.png)\nDone.')
    ).toBe('Here:\nside by side\nDone.')
  })

  it('names the file when a local image has no words', () => {
    expect(redactLocalPaths('![](/Users/ada/shots/before.png)')).toBe('before.png')
  })

  it('keeps remote images and links whole, scrubbing only their words', () => {
    const text = '![chart](https://example.com/c.png) and [PR](https://github.com/o/r/pull/1)'
    expect(redactLocalPaths(text)).toBe(text)
    expect(redactLocalPaths('[/Users/ada/r.html](https://share.example/a/1)')).toBe(
      '[r.html](https://share.example/a/1)'
    )
    expect(redactLocalPaths('<https://share.example/a/1|/Users/ada/r.html>')).toBe(
      '<https://share.example/a/1|r.html>'
    )
  })

  it('keeps a remote URL whole, parentheses and all, beside a real local path', () => {
    const url = 'https://docs.example.com/view/(draft)/Users/ada/report.html'
    expect(redactLocalPaths(`${url} and /Users/ada/a.md`)).toBe(`${url} and a.md`)
    expect(redactLocalPaths(`[report](${url}) and /Users/ada/a.md`)).toBe(
      `[report](${url}) and a.md`
    )
    const nested = 'https://docs.example.com/view/((draft))/Users/ada/report.html'
    expect(redactLocalPaths(`[report](${nested}) and /Users/ada/a.md`)).toBe(
      `[report](${nested}) and a.md`
    )
    expect(redactLocalPaths('[  important  ](https://x.dev/a)')).toBe(
      '[  important  ](https://x.dev/a)'
    )
    expect(redactLocalPaths('![  chart  ](https://x.dev/a.png)')).toBe(
      '![  chart  ](https://x.dev/a.png)'
    )
  })

  it('keeps only the words of a local link, markdown or Slack', () => {
    expect(redactLocalPaths('See [the report](/Users/ada/r/report.html).')).toBe('See the report.')
    expect(redactLocalPaths('[/Users/ada/r.html](/Users/ada/r.html)')).toBe('r.html')
    expect(redactLocalPaths('See <file:///Users/ada/r/report.html|the report>.')).toBe(
      'See the report.'
    )
    expect(redactLocalPaths('See <file:///tmp/r/report.html>.')).toBe('See report.html.')
    expect(redactLocalPaths('[deck](</Users/ada/My Docs/deck.pdf>)')).toBe('deck')
  })

  it.each([
    ['FILE:///Users/ada/private/report.html', 'report.html'],
    ['[report](FiLe:///Users/ada/private/report.html)', 'report'],
    ['![chart](FILE:///tmp/private/chart.png)', 'chart'],
    ['<fIlE:///tmp/private/report.html|report>', 'report']
  ])('redacts file schemes regardless of case %#', (input, expected) => {
    expect(redactLocalPaths(input)).toBe(expected)
  })

  it.each([
    [
      '[report](https://example.com/r "Saved at /Users/ada/private/report.html")',
      '[report](https://example.com/r "Saved at report.html")'
    ],
    [
      "![chart](https://example.com/Users/ada/chart.png 'Saved at FILE:///tmp/private/chart.png') /tmp/next.md",
      "![chart](https://example.com/Users/ada/chart.png 'Saved at chart.png') next.md"
    ],
    [
      '[/Users/ada/report.html](https://example.com/r (Saved at /home/ada/private/report.html))',
      '[report.html](https://example.com/r (Saved at report.html))'
    ]
  ])(
    'redacts private paths in remote reference titles while keeping their destinations %#',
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
    [String.raw`[C:\Users\ada\proj\](https://e.test/x)`, String.raw`[proj\](https://e.test/x)`],
    [String.raw`![C:\Users\ada\p\](https://e.test/x.png)`, String.raw`![p\](https://e.test/x.png)`],
    [String.raw`[see /tmp/a\](https://e.test/x)`, String.raw`[see a\](https://e.test/x)`],
    [String.raw`[see /tmp/a\](docs/x.md)`, String.raw`[see a\](docs/x.md)`],
    [String.raw`![/tmp/a\](c.png)`, String.raw`![a\](c.png)`],
    [String.raw`see C:\Users\ada\proj\) now`, String.raw`see proj\) now`],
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
      'https://[2001:db8::1]/Users/ada/report.html a.md'
    )
    expect(redactLocalPaths('https://x.dev/?p=[/Users/ada/report.html] /Users/ada/a.md')).toBe(
      'https://x.dev/?p=[/Users/ada/report.html] a.md'
    )
    expect(
      redactLocalPaths('[remote](https://[2001:db8::1]/Users/ada/report.html) /Users/ada/a.md')
    ).toBe('[remote](https://[2001:db8::1]/Users/ada/report.html) a.md')
    expect(
      redactLocalPaths(
        '[remote](https://[2001:db8::1]/view/(draft)/Users/ada/report.html)[local](/Users/ada/a.md)'
      )
    ).toBe('[remote](https://[2001:db8::1]/view/(draft)/Users/ada/report.html)local')
    expect(redactLocalPaths('https://x.dev/?p=[unclosed /Users/ada/a.md')).toBe(
      'https://x.dev/?p=[unclosed a.md'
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
    expect(redactLocalPaths('![  local  ](/Users/ada/report.png)')).toBe('local')
  })

  it('ends a nested remote Markdown destination after leading whitespace', () => {
    expect(
      redactLocalPaths('[remote]( https://example.com/(draft))[local](/Users/ada/report.html)')
    ).toBe('[remote]( https://example.com/(draft))local')
    expect(
      redactLocalPaths('[remote](\thttps://example.com/(draft))[local](/Users/ada/report.html)')
    ).toBe('[remote](\thttps://example.com/(draft))local')
    expect(
      redactLocalPaths('[remote](\nhttps://example.com/(draft))[local](/Users/ada/report.html)')
    ).toBe('[remote](\nhttps://example.com/(draft))local')
    expect(
      redactLocalPaths('[remote](https://example.com/(draft))[local](/Users/ada/report.html)')
    ).toBe('[remote](https://example.com/(draft))local')
    expect(
      redactLocalPaths(
        '[remote]( https://[2001:db8::1]/?p=[/Users/ada/r.html]&(draft))[local](/Users/ada/report.html)'
      )
    ).toBe('[remote]( https://[2001:db8::1]/?p=[/Users/ada/r.html]&(draft))local')
    expect(redactLocalPaths('[remote]( https://example.com/(draft))local')).toBe(
      '[remote]( https://example.com/(draft))local'
    )
    expect(
      redactLocalPaths(
        '[remote]( https://example.com/draft\\)/Users/ada/r.html)[local](/Users/ada/report.html)'
      )
    ).toBe('[remote]( https://example.com/draft\\)/Users/ada/r.html)local')
  })

  it.each([
    [
      "[remote](https://example.com/(draft's)/Users/ada/r.html)[local](/Users/ada/report.html)",
      "[remote](https://example.com/(draft's)/Users/ada/r.html)local"
    ],
    [
      "[remote]( https://example.com/(draft's)/Users/ada/r.html)[local](/Users/ada/report.html)",
      "[remote]( https://example.com/(draft's)/Users/ada/r.html)local"
    ],
    [
      "[remote](\thttps://example.com/(draft's)/Users/ada/r.html)[local](/Users/ada/report.html)",
      "[remote](\thttps://example.com/(draft's)/Users/ada/r.html)local"
    ],
    [
      "[remote](\nhttps://example.com/(draft's)/Users/ada/r.html)[local](/Users/ada/report.html)",
      "[remote](\nhttps://example.com/(draft's)/Users/ada/r.html)local"
    ],
    [
      "![remote](https://example.com/(draft's)/Users/ada/r.png)[local](/Users/ada/report.html)",
      "![remote](https://example.com/(draft's)/Users/ada/r.png)local"
    ],
    [
      "![remote]( https://example.com/(draft's)/Users/ada/r.png)[local](/Users/ada/report.html)",
      "![remote]( https://example.com/(draft's)/Users/ada/r.png)local"
    ],
    [
      "![remote](\thttps://example.com/(draft's)/Users/ada/r.png)[local](/Users/ada/report.html)",
      "![remote](\thttps://example.com/(draft's)/Users/ada/r.png)local"
    ],
    [
      "![remote](\nhttps://example.com/(draft's)/Users/ada/r.png)[local](/Users/ada/report.html)",
      "![remote](\nhttps://example.com/(draft's)/Users/ada/r.png)local"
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
    ).toBe("[remote]( https://example.com/(draft's;v=1+$&@!,)/Users/ada/r.html)local")
    expect(
      redactLocalPaths(
        "![remote]( https://example.com/draft\\)'s/Users/ada/r.png)[local](/Users/ada/report.html)"
      )
    ).toBe("![remote]( https://example.com/draft\\)'s/Users/ada/r.png)local")
    expect(redactLocalPaths("'https://example.com/(draft)' '/Users/ada/report.html'")).toBe(
      "'https://example.com/(draft)' 'report.html'"
    )
    expect(redactLocalPaths('"https://example.com/(draft)" /Users/ada/report.html')).toBe(
      '"https://example.com/(draft)" report.html'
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

  it('reduces bare paths to the file name, in prose and code', () => {
    expect(
      redactLocalPaths(
        'Saved to /Users/ada/.orca/reports/x/report.html, also `~/notes/plan.md`.\n```\ncat /tmp/run/out.log\n```'
      )
    ).toBe('Saved to report.html, also `plan.md`.\n```\ncat out.log\n```')
  })

  it('never leaves a home folder or an empty name', () => {
    expect(redactLocalPaths('in /Users/ada and /home/ada/ and C:\\Users\\ada')).toBe(
      'in ~ and ~ and ~'
    )
    expect(redactLocalPaths('in /tmp.')).toBe('in tmp.')
    expect(redactLocalPaths('![](~/)')).toBe('~')
  })

  it('covers Windows profiles, /home and /private', () => {
    expect(redactLocalPaths('C:\\Users\\ada\\Desktop\\shot.png')).toBe('shot.png')
    expect(redactLocalPaths('at /home/ada/x/y.csv')).toBe('at y.csv')
    expect(redactLocalPaths('at /private/var/folders/ab/T/z.pdf')).toBe('at z.pdf')
  })

  it('leaves system paths, repo paths and URLs alone', () => {
    const text =
      'Run /usr/bin/env, edit src/main/Users/a.ts and docs/tmp/x.md, open https://x.dev/Users/ada/a.png or https://x.dev/?p=/Users/ada, and /etc/hosts.'
    expect(redactLocalPaths(text)).toBe(text)
  })

  it('is stable when applied again', () => {
    const once = redactLocalPaths(
      '![a](/Users/ada/a.png) [b](~/b.md) <file:///tmp/c.txt> /home/ada/d.log `C:\\Users\\ada\\e.csv`'
    )
    expect(once).toBe('a b c.txt d.log `e.csv`')
    expect(redactLocalPaths(once)).toBe(once)
  })

  it('knows where a root ends and covers WSL homes, separators and titles', () => {
    expect(redactLocalPaths('/mnt/c/Users/ada/Desktop/shot.png')).toBe('shot.png')
    expect(redactLocalPaths('in /mnt/c/Users/ada')).toBe('in ~')
    expect(redactLocalPaths('/tmp.d and /Usersfoo/a stay')).toBe('/tmp.d and /Usersfoo/a stay')
    expect(redactLocalPaths('see /Users/ada/r/')).toBe('see r')
    expect(redactLocalPaths('![a](/Users/ada/a.png "A")')).toBe('a')
    expect(redactLocalPaths('![](</Users/ada/My Shots/a.png>)')).toBe('a.png')
    expect(redactLocalPaths('[deck](/Users/ada/My Docs/deck.pdf)')).toBe('deck')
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

  it('still reduces a home path that non-ASCII text touches', () => {
    expect(redactLocalPaths('파일은 ~/notes/plan.md에 있습니다')).toBe('파일은 plan.md에 있습니다')
    expect(redactLocalPaths('경로는~/notes/plan.md')).toBe('경로는plan.md')
    expect(redactLocalPaths('/Users/홍길동/문서/회의록.md')).toBe('회의록.md')
  })

  it.each([
    ['see file:///C:/Users/ada/report.pdf ok', 'see report.pdf ok'],
    ['[report](file:///C:/Users/ada/report.pdf)', 'report'],
    ['![](FILE:///c:/Users/ada/shots/a.png)', 'a.png'],
    ['<file:///C:/Users/ada/r.html|the report>', 'the report'],
    ['in file:///C:/Users/ada', 'in ~']
  ])('redacts Windows file URLs with a slash before the drive %#', (input, expected) => {
    expect(redactLocalPaths(input)).toBe(expected)
  })

  it('reads balanced brackets in labels without skipping a later local reference', () => {
    expect(redactLocalPaths('[Q1 [final]](https://example.com/r)[report](/tmp/report.html)')).toBe(
      '[Q1 [final]](https://example.com/r)report'
    )
    expect(redactLocalPaths('![Q1 [final]](https://x.dev/a.png) /tmp/b.md')).toBe(
      '![Q1 [final]](https://x.dev/a.png) b.md'
    )
    expect(redactLocalPaths('[Q1 [final]](/Users/ada/r.html)')).toBe('Q1 [final]')
    expect(redactLocalPaths('[[/Users/ada/a.md]](https://x.dev/r)')).toBe(
      '[[a.md]](https://x.dev/r)'
    )
    expect(redactLocalPaths('[a [b](/tmp/x.md)')).toBe('[a b')
  })

  it('reads balanced parentheses in local Markdown targets', () => {
    expect(redactLocalPaths('![](/Users/ada/chart(1).png)')).toBe('chart(1).png')
    expect(redactLocalPaths('[chart](/Users/ada/chart(1).png) and /tmp/b.md')).toBe(
      'chart and b.md'
    )
    expect(redactLocalPaths('![](/Users/ada/a (draft).png "A")')).toBe('a (draft).png')
    expect(redactLocalPaths('[x](/tmp/a.md) (see notes)')).toBe('x (see notes)')
    const kept = '[x](docs/chart(1).png) ![y](https://x.dev/c(1).png)'
    expect(redactLocalPaths(kept)).toBe(kept)
  })

  it.each([
    ['[x](docs/a.md (/Users/ada/b.md))', '[x](docs/a.md (b.md))'],
    ['![chart](chart.png (/Users/ada/chart.png))', '![chart](chart.png (chart.png))'],
    ['[x](<https://x.dev> (/Users/ada/a.md))', '[x](<https://x.dev> (a.md))'],
    ['[x](a.md (draft: /tmp/r.html))', '[x](a.md (draft: r.html))'],
    ['[x](#anchor (/Users/ada/a.md))', '[x](#anchor (a.md))'],
    ['[a]((/tmp/x))', '[a]((x))'],
    ['[x](docs/a.md "/Users/ada/b.md")', '[x](docs/a.md "b.md")'],
    ["![y](c.png '/tmp/r/c.png')", "![y](c.png 'c.png')"]
  ])('redacts local paths in the titles of kept destinations %#', (input, expected) => {
    expect(redactLocalPaths(input)).toBe(expected)
    expect(redactLocalPaths(expected)).toBe(expected)
  })

  it('cuts a bare path at a space, leaving a fragment without the user or root', () => {
    expect(redactLocalPaths('C:\\Users\\ada\\My Docs\\deck.pdf')).toBe('My Docs\\deck.pdf')
  })

  it('redacts localhost, WSL, and percent-encoded private file URLs', () => {
    expect(redactLocalPaths('[ov.conf](file://localhost/Users/ada/ov.conf)')).toBe('ov.conf')
    expect(redactLocalPaths('[ov.conf](file://wsl.localhost/Ubuntu/home/ada/ov.conf)')).toBe(
      'ov.conf'
    )
    expect(redactLocalPaths('[ov.conf](file:///%55sers/ada/ov.conf)')).toBe('ov.conf')
    expect(redactLocalPaths('[ov.conf](file:///%55sers/ada/a%0Ab.conf)')).toBe('ov.conf')
    expect(redactLocalPaths('file://localhost/Users/ada/ov.conf')).toBe('ov.conf')
    expect(redactLocalPaths('file://wsl.localhost/Ubuntu/home/ada/ov.conf')).toBe('ov.conf')
    expect(redactLocalPaths('file:///%55sers/ada/a%0Ab.conf')).toBe('a%0Ab.conf')
    expect(redactLocalPaths('file:///%43:/Users/ada/private/report.pdf')).toBe('report.pdf')
    expect(redactLocalPaths('file:///%43%3A/Users/ada/private/report.pdf')).toBe('report.pdf')
    expect(redactLocalPaths(String.raw`file:///tmp/a\*b`)).toBe(String.raw`a\*b`)
    expect(redactLocalPaths('file:///etc/hosts')).toBe('file:///etc/hosts')
  })

  it('formats non-private file:// links as readable paths while still scrubbing private labels and titles', () => {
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
      'secret.txt (`/etc/hosts`)'
    )
    expect(redactLocalPaths('`[hosts](file:///etc/hosts)`')).toBe('`[hosts](file:///etc/hosts)`')
  })
})

describe('formatOwnerSlackLocalPaths', () => {
  it.each([
    [
      'Edit [ov.conf](file:///Users/stometa/.openviking/server/ov.conf).',
      'Edit `/Users/stometa/.openviking/server/ov.conf`.'
    ],
    [
      'Edit [`ov.conf`](file:///Users/stometa/.openviking/server/ov.conf).',
      'Edit `/Users/stometa/.openviking/server/ov.conf`.'
    ],
    [
      'See [ov.conf](file:///Users/stometa/.openviking/server/ov.conf#L10-L20).',
      'See `/Users/stometa/.openviking/server/ov.conf#L10-L20`.'
    ],
    [
      'See [OpenViking config](file:///Users/stometa/.openviking/server/ov.conf).',
      'See OpenViking config (`/Users/stometa/.openviking/server/ov.conf`).'
    ],
    [
      '[/Users/stometa/.openviking/server/ov.conf](file:///Users/stometa/.openviking/server/ov.conf)',
      '`/Users/stometa/.openviking/server/ov.conf`'
    ],
    [
      '[](file:///Users/stometa/.openviking/server/ov.conf)',
      '`/Users/stometa/.openviking/server/ov.conf`'
    ],
    [
      '[ov.conf](/Users/stometa/.openviking/server/ov.conf)',
      '`/Users/stometa/.openviking/server/ov.conf`'
    ],
    [
      '<file:///Users/stometa/.openviking/server/ov.conf|ov.conf>',
      '`/Users/stometa/.openviking/server/ov.conf`'
    ],
    [
      '<file:///Users/stometa/.openviking/server/ov.conf|server config>',
      'server config (`/Users/stometa/.openviking/server/ov.conf`)'
    ],
    [
      '<file:///Users/stometa/.openviking/server/ov.conf>',
      '`/Users/stometa/.openviking/server/ov.conf`'
    ],
    ['![side by side](~/.orca/reports/side.png)', 'side by side (`~/.orca/reports/side.png`)'],
    ['![](/Users/ada/shots/before.png)', '`/Users/ada/shots/before.png`']
  ])('preserves full paths for file:// and local links %#', (input, expected) => {
    expect(formatOwnerSlackLocalPaths(input)).toBe(expected)
    expect(formatOwnerSlackLocalPaths(expected)).toBe(expected)
  })

  it('handles Windows, WSL, localhost, hostnames, and percent-encoded file:// URLs', () => {
    expect(
      formatOwnerSlackLocalPaths('[report.pdf](file:///C:/Users/ada/My%20Docs/report.pdf)')
    ).toBe('`C:/Users/ada/My Docs/report.pdf`')
    expect(
      formatOwnerSlackLocalPaths('[ov.conf](file://localhost/Users/ada/.config/ov.conf)')
    ).toBe('`/Users/ada/.config/ov.conf`')
    expect(
      formatOwnerSlackLocalPaths('[report.pdf](file://localhost-backup/share/report.pdf)')
    ).toBe('`//localhost-backup/share/report.pdf`')
    expect(
      formatOwnerSlackLocalPaths('[ov.conf](file://wsl.localhost/Ubuntu/home/ada/ov.conf)')
    ).toBe('`//wsl.localhost/Ubuntu/home/ada/ov.conf`')
    expect(formatOwnerSlackLocalPaths('[note](file:///%55sers/ada/a%0Ab.txt)')).toBe(
      'note (`/Users/ada/a%0Ab.txt`)'
    )
    expect(
      formatOwnerSlackLocalPaths(
        'Standalone: file:///etc/hosts and file://wsl.localhost/Ubuntu/home/ada/report.pdf.'
      )
    ).toBe('Standalone: /etc/hosts and //wsl.localhost/Ubuntu/home/ada/report.pdf.')
  })

  it('keeps bare paths, code spans, fenced blocks, escapes, and http(s) links intact', () => {
    const kept =
      'Edit /Users/stometa/.openviking/server/ov.conf, ~/notes/plan.md, [PR](https://github.com/o/r/pull/1), ![c](https://x.dev/c.png), [README](docs/README.md), `[ov.conf](file:///Users/stometa/ov.conf)`, \\[ov.conf](file:///Users/stometa/ov.conf).\n```\n[ov.conf](file:///Users/stometa/ov.conf)\n```'
    expect(formatOwnerSlackLocalPaths(kept)).toBe(kept)
    expect(
      formatOwnerSlackLocalPaths('See file:///Users/stometa/.openviking/server/ov.conf.')
    ).toBe('See /Users/stometa/.openviking/server/ov.conf.')
    expect(formatOwnerSlackLocalPaths('[cfg](file:///Users/ada/a`b.conf)')).toBe(
      'cfg (/Users/ada/a`b.conf)'
    )
    // Escaped backtick in prose never opens a code span, while backslash inside code still closes it.
    expect(formatOwnerSlackLocalPaths('\\` literal [cfg](file:///tmp/cfg) `sample`')).toBe(
      '\\` literal `/tmp/cfg` `sample`'
    )
    expect(formatOwnerSlackLocalPaths('`foo\\` [cfg](file:///tmp/cfg)')).toBe('`foo\\` `/tmp/cfg`')
    // Unmatched backtick before a fenced block or blank-line paragraph break never pairs across it.
    expect(
      formatOwnerSlackLocalPaths('unmatched `\n```\ncode\n```\n[cfg](file:///tmp/cfg) `sample`')
    ).toBe('unmatched `\n```\ncode\n```\n`/tmp/cfg` `sample`')
    expect(formatOwnerSlackLocalPaths('unmatched `\n\n[cfg](file:///tmp/cfg) `sample`')).toBe(
      'unmatched `\n\n`/tmp/cfg` `sample`'
    )
  })
})
