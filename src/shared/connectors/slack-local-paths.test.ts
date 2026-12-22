import { describe, expect, it } from 'vitest'
import { redactLocalPaths } from './slack-local-paths'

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

  it('keeps API routes named like a local root, but no private path', () => {
    const text =
      '`GET /users/octocat/repos`, | DELETE | `/users/octocat` |, /users/{id}/x, /users/42.'
    expect(redactLocalPaths(text)).toBe(text)
    expect(
      redactLocalPaths(
        'DELETE /Users/ada, DELETE /home/ada, GET /home/ada/x, GET /users/ada/x.ts, -v /users:/home/ada/y'
      )
    ).toBe('DELETE ~, DELETE ~, GET x, GET x.ts, -v y')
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

  it.each([
    ["![](/Users/ada/shots/before.png 'before shot')", 'before.png'],
    ["[](/Users/ada/My Docs/a.png 'dir/sub')", 'a.png'],
    ["[deck](</Users/ada/My Docs/deck.pdf> 'Q4 deck')", 'deck'],
    ['![](/Users/ada/shots/before.png (before shot))', 'before.png'],
    ['[deck](</Users/ada/My Docs/deck.pdf> (Q4 deck))', 'deck'],
    [String.raw`[deck](</Users/ada/My Docs/deck.pdf> "Q4 \"final\" deck")`, 'deck'],
    [String.raw`![](/Users/ada/shots/before.png "a \"b\" c")`, 'before.png'],
    [String.raw`![](/Users/ada/shots/before.png 'it\'s a shot')`, 'before.png'],
    [String.raw`![](/Users/ada/shots/before.png "a\\")`, 'before.png']
  ])(
    'strips single-quoted, parenthesized and escaped Markdown titles from local targets %#',
    (input, expected) => {
      expect(redactLocalPaths(input)).toBe(expected)
      expect(redactLocalPaths(expected)).toBe(expected)
    }
  )

  it.each([
    [String.raw`Saved to \\wsl$\Ubuntu\home\ada\report.pdf.`, 'Saved to report.pdf.'],
    [String.raw`at \\wsl.localhost\Ubuntu\home\ada\Desktop\shot.png`, 'at shot.png'],
    ['see //wsl$/Ubuntu/home/ada/x.csv ok', 'see x.csv ok'],
    ['see //wsl.localhost/Ubuntu/tmp/out.log ok', 'see out.log ok'],
    ['see file://wsl.localhost/Ubuntu/home/ada/report.pdf ok', 'see report.pdf ok'],
    ['see file:////wsl$/Ubuntu/tmp/a.txt ok', 'see a.txt ok'],
    ['see FILE://WSL.LOCALHOST/Ubuntu/home/ada/report.pdf ok', 'see report.pdf ok'],
    [String.raw`in \\wsl$\Ubuntu\home\ada and \\wsl.localhost\Ubuntu\root`, 'in ~ and ~'],
    ['in file://wsl.localhost/Ubuntu/home/ada/', 'in ~'],
    [String.raw`[report](\\wsl$\Ubuntu\home\ada\report.pdf)`, 'report'],
    [String.raw`![](<\\wsl.localhost\Ubuntu\home\ada\My Shots\a.png>)`, 'a.png'],
    ['<file://wsl.localhost/Ubuntu/home/ada/r.html|the report>', 'the report'],
    [String.raw`<\\wsl$\Ubuntu\home\ada\r.html>`, 'r.html'],
    ['`\\\\wsl.localhost\\Ubuntu\\home\\ada\\plan.md`', '`plan.md`'],
    [String.raw`see \\wsl$\Ubuntu\home\ada\My Docs\secret.txt now`, 'see secret.txt now'],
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
  ])('redacts Windows WSL UNC paths and file URLs %#', (input, expected) => {
    expect(redactLocalPaths(input)).toBe(expected)
    expect(redactLocalPaths(expected)).toBe(expected)
  })

  it('leaves remote URLs containing wsl$ segments and bare wsl.localhost text alone', () => {
    const text = 'See https://cdn.orca.dev//wsl$/Ubuntu/home/a/x and wsl.localhost/Ubuntu/a.txt.'
    expect(redactLocalPaths(text)).toBe(text)
  })

  it.each([
    ['/c/Users/morgan/repo/a.ts', 'a.ts'],
    ['in /c/Users/morgan', 'in ~'],
    ['/cygdrive/c/Users/morgan/a.ts', 'a.ts'],
    ['in /cygdrive/c/Users/morgan', 'in ~'],
    [String.raw`c:\users\morgan\a.ts`, 'a.ts'],
    [String.raw`in c:\users\morgan`, 'in ~'],
    ['/users/morgan/a.ts', 'a.ts'],
    ['in /users/morgan', 'in ~'],
    ['file://localhost/Users/morgan/a.ts', 'a.ts'],
    ['in file://localhost/Users/morgan', 'in ~'],
    ['file://localhost/C:/Users/morgan/a.ts', 'a.ts'],
    ['file:/Users/morgan/a.ts', 'a.ts'],
    ['in file:/Users/morgan', 'in ~'],
    ['cmd -I/Users/morgan/include', 'cmd -Iinclude'],
    ['cc -o/Users/morgan/out a.c', 'cc -oout a.c'],
    [String.raw`cl -IC:\Users\morgan\include`, 'cl -Iinclude'],
    ['gcc -I~/include -L/opt/morgan/lib', 'gcc -Iinclude -Llib'],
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
    ['~morgan/a.ts', 'a.ts'],
    ['in ~morgan/', 'in ~'],
    [String.raw`C:\Documents and Settings\morgan\a.ts`, 'a.ts'],
    [String.raw`in C:\Documents and Settings\morgan`, 'in ~'],
    [String.raw`[report](\\fileserver\share\morgan\a.ts)`, 'report'],
    [String.raw`![chart](\\fileserver\share\morgan\chart.png)`, 'chart'],
    ['[report](file://fileserver/share/morgan/a.ts)', 'report'],
    ['[report](//wsl$/Ubuntu/home/morgan/a.ts)', 'report']
  ])(
    'redacts Git Bash, lowercase, localhost file URL, glued-flag, UNC, and non-home roots %#',
    (input, expected) => {
      expect(redactLocalPaths(input)).toBe(expected)
      expect(redactLocalPaths(expected)).toBe(expected)
      expect(expected).not.toContain('morgan')
    }
  )

  it.each([
    ['[docs](//example.com/guide/start)', '[docs](//example.com/guide/start)'],
    ['![logo](//example.com/assets/logo.png)', '![logo](//example.com/assets/logo.png)'],
    ['<//example.com/guide/start|docs>', '<//example.com/guide/start|docs>'],
    ['[docs](<//example.com/guide/start>)', '[docs](<//example.com/guide/start>)'],
    ['[/Users/morgan/a.md](//example.com/guide/start)', '[a.md](//example.com/guide/start)'],
    [
      '[docs](//example.com/guide/start "at /Users/morgan/a.md")',
      '[docs](//example.com/guide/start "at a.md")'
    ],
    [String.raw`[a\]b](//example.com/guide/start)`, String.raw`[a\]b](//example.com/guide/start)`],
    [String.raw`![a\]b](//example.com/a/logo.png)`, String.raw`![a\]b](//example.com/a/logo.png)`],
    [
      String.raw`[/Users/morgan/a.md \] b](//example.com/guide/start)`,
      String.raw`[a.md \] b](//example.com/guide/start)`
    ],
    [
      String.raw`[a\]b](//example.com/guide/start "at /Users/morgan/a.md")`,
      String.raw`[a\]b](//example.com/guide/start "at a.md")`
    ],
    [String.raw`[a\\](//example.com/guide/start)`, String.raw`[a\\](//example.com/guide/start)`],
    [
      String.raw`[a\]b](//example.com/guide/start) and //fileserver/share/morgan/a.ts`,
      String.raw`[a\]b](//example.com/guide/start) and a.ts`
    ],
    [String.raw`[a\]b](/Users/morgan/a.md)`, String.raw`a\]b`]
  ])('keeps protocol-relative remote links and images intact %#', (input, expected) => {
    expect(redactLocalPaths(input)).toBe(expected)
    expect(redactLocalPaths(expected)).toBe(expected)
  })
})
