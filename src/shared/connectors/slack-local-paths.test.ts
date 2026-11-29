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
        '![remote]( https://example.com/draft\\)/Users/ada/r.png)[local](/Users/ada/report.html)'
      )
    ).toBe('![remote]( https://example.com/draft\\)/Users/ada/r.png)local')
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
      '[remote]( https://example.com/draft\\)/Users/ada/r.html)[local](/Users/ada/report.html)',
      '[remote]( https://example.com/draft\\)/Users/ada/r.html)local'
    ],
    [
      '[remote](https://x.dev/(draft\\"v1)/Users/ada/r.html)[local](/tmp/private/r.md)',
      '[remote](https://x.dev/(draft\\"v1)/Users/ada/r.html)local'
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
      "[remote](https://x.dev/it's/Users/ada/r.html 'at /Users/ada/a.md') /tmp/b.md",
      "[remote](https://x.dev/it's/Users/ada/r.html 'at a.md') b.md"
    ],
    [
      '[remote](\nhttps://x.dev/a\\(b/Users/ada/r.html)[local](/tmp/r.md)',
      '[remote](\nhttps://x.dev/a\\(b/Users/ada/r.html)local'
    ]
  ])('keeps a complete http(s) Markdown destination byte for byte %#', (input, expected) => {
    expect(redactLocalPaths(input)).toBe(expected)
    expect(redactLocalPaths(expected)).toBe(expected)
  })

  it.each([
    // Not a whole reference, so each URL is prose and ends at the first character it cannot hold.
    ["[remote](https://x.dev/it'/Users/ada/r.html", "[remote](https://x.dev/it'r.html"],
    ['[remote](https://x.dev/a"/Users/ada/r.html")', '[remote](https://x.dev/a"r.html")'],
    ['[remote](https://x.dev/a\n\n/Users/ada/r.html)', '[remote](https://x.dev/a\n\nr.html)'],
    [
      String.raw`x \](https://x.dev/it'/Users/ada/r.html)`,
      String.raw`x \](https://x.dev/it'r.html)`
    ],
    ["see 'https://x.dev/(a','/Users/ada/b.md')", "see 'https://x.dev/(a','b.md')"],
    ["'https://x.dev/a'/Users/ada/b.md", "'https://x.dev/a'b.md"],
    ['a](https://e.dev/a)/Users/ada/c', 'a](https://e.dev/a)c'],
    ["'https://e.dev/a','/Users/ada/b.md'", "'https://e.dev/a','b.md'"],
    ['https://e.dev/a"/Users/ada/b.md"', 'https://e.dev/a"b.md"'],
    [String.raw`https://x.dev/(C:\Users\ada\S.md`, 'https://x.dev/(S.md'],
    [String.raw`https://x.dev/C:\Users\ada\S.md`, 'https://x.dev/S.md'],
    [String.raw`src/C:\Users\ada\x.md`, 'src/x.md']
  ])(
    'ends a prose URL at a quote, a character no URL holds or a bracket it did not open %#',
    (input, expected) => {
      expect(redactLocalPaths(input)).toBe(expected)
      expect(redactLocalPaths(expected)).toBe(expected)
    }
  )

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

  it.each([
    [
      '[Q1 [final [v2]]](https://example.com/r)[report](/tmp/report.html)',
      '[Q1 [final [v2]]](https://example.com/r)report'
    ],
    [
      '[multi\nline](https://example.com/r)[report](/tmp/report.html)',
      '[multi\nline](https://example.com/r)report'
    ],
    [
      '![a [b [c]]](  https://x.dev/a.png "at /Users/ada/a.png")![](/tmp/b.png)',
      '![a [b [c]]](  https://x.dev/a.png "at a.png")b.png'
    ]
  ])(
    'ends a remote destination after any label without skipping a local reference %#',
    (input, expected) => {
      expect(redactLocalPaths(input)).toBe(expected)
      expect(redactLocalPaths(expected)).toBe(expected)
    }
  )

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
    ["![y](c.png '/tmp/r/c.png')", "![y](c.png 'c.png')"],
    ['[x](a.md?p=/Users/ada/b.md)', '[x](a.md?p=b.md)']
  ])('redacts local paths in the titles and queries of kept destinations %#', (input, expected) => {
    expect(redactLocalPaths(input)).toBe(expected)
    expect(redactLocalPaths(expected)).toBe(expected)
  })

  it.each([
    ['[](/tmp/a.md (draft))', 'a.md'],
    ["[](/tmp/a.md 'draft')", 'a.md'],
    ['![](/Users/ada/a.png (draft))', 'a.png'],
    [String.raw`[](/tmp/a.md "x \" y")`, 'a.md'],
    [String.raw`![](/tmp/a.png (draft \) one))`, 'a.png']
  ])("leaves any title out of an empty label's file name %#", (input, expected) => {
    expect(redactLocalPaths(input)).toBe(expected)
  })

  it.each([
    // Remote destinations and URLs keep their queries, even ones that look like local paths.
    '[x](https://e.dev/a?p=/Users/ada/b.md)',
    'https://e.dev/a?p=/Users/ada/b.md',
    '<https://e.dev/x(/Users/ada)|r>'
  ])('keeps remote URL text byte for byte %#', (input) => {
    expect(redactLocalPaths(input)).toBe(input)
  })

  it.each([
    [String.raw`x \](https://e.dev/a)[r](/tmp/b.md)`, String.raw`x \](https://e.dev/a)r`],
    ['![](\nhttps://e.dev/x]![](~/h.md)', '![](\nhttps://e.dev/x]h.md'],
    ['[a](https://x.dev/p[b](/tmp/c.md))', '[a](https://x.dev/p[b](c.md))'],
    ['https://e.dev/x[r](/tmp/a.md)', 'https://e.dev/x[r](a.md)'],
    ['[a\n\nb](https://e.dev/a)[r](/tmp/b.md)', '[a\n\nb](https://e.dev/a)r'],
    ['<x /tmp/q/g.md>', '<x g.md>']
  ])(
    'reads a local reference that starts inside a remote URL or Slack target %#',
    (input, expected) => {
      expect(redactLocalPaths(input)).toBe(expected)
      expect(redactLocalPaths(expected)).toBe(expected)
    }
  )

  it.each([
    '<a href="/Users/ada/x.ts">',
    `<button onclick="show('/Users/ada/x.ts')">`,
    '<img src=/tmp/a.png alt="a" />'
  ])('keeps HTML tag markup whole, as uploaded pages do %#', (input) => {
    expect(redactLocalPaths(input)).toBe(input)
  })

  it.each([
    [String.raw`see C:\Users\Ada Lovelace\Desktop\r.md now`, 'see r.md now'],
    ['in /mnt/c/Users/Ada Lovelace/x.md', 'in x.md'],
    [String.raw`![](C:\Users\Ada Lovelace)`, '~'],
    [String.raw`see C:\Users\ada today`, 'see ~ today'],
    ['/Users/ada and C:/x', '~ and C:/x']
  ])('keeps a Windows profile name with spaces out of the result %#', (input, expected) => {
    expect(redactLocalPaths(input)).toBe(expected)
    expect(redactLocalPaths(expected)).toBe(expected)
  })

  it.each([
    ['[a] text [b](/Users/ada/c.md) and /Users/ada/m.md', '[a] text b and m.md'],
    ['[see [a](https://x.dev/a) and](/tmp/b.md)', 'see [a](https://x.dev/a) and'],
    ['[a](https://x.dev/a [b](/Users/ada/c.md))', '[a](https://x.dev/a b)'],
    ['[docs](https://x.dev/a) [notes] (/Users/ada/n.md)', '[docs](https://x.dev/a) [notes] (n.md)'],
    ['[x]: /Users/ada/ref.md', '[x]: ref.md'],
    ['[![shot](/Users/ada/s.png)](https://x.dev/r)', '[shot](https://x.dev/r)']
  ])('shortens every private path whatever brackets pair with it %#', (input, expected) => {
    expect(redactLocalPaths(input)).toBe(expected)
    expect(redactLocalPaths(expected)).toBe(expected)
  })

  it.each([
    [
      '[a](https://x.dev/r?u=/Users/ada/x.md "at /Users/ada/y.md")',
      '[a](https://x.dev/r?u=/Users/ada/x.md "at y.md")'
    ],
    ['[a](https://x.dev/go?to=[b](/Users/ada/c.md))', '[a](https://x.dev/go?to=[b](c.md))'],
    [
      '[![badge](https://img.dev/b.svg)](https://x.dev/Users/ada) /Users/ada/a.md',
      '[![badge](https://img.dev/b.svg)](https://x.dev/Users/ada) a.md'
    ],
    ['https://x.dev/wiki/Foo_(bar) /Users/ada/a.md', 'https://x.dev/wiki/Foo_(bar) a.md'],
    ['HTTPS://X.DEV/Users/ada/a.md /tmp/b.md', 'HTTPS://X.DEV/Users/ada/a.md b.md']
  ])('keeps an http(s) URL byte for byte and reads what follows it %#', (input, expected) => {
    expect(redactLocalPaths(input)).toBe(expected)
    expect(redactLocalPaths(expected)).toBe(expected)
  })

  it.each([
    [String.raw`[r](C:\Users\ada\(draft)\r.md)`, 'r'],
    [String.raw`![](C:\Users\ada\shots (1)\a.png) next`, 'a.png next'],
    [String.raw`[r](C:\Users\Ada Lovelace\(x)\r.md) next`, 'r next'],
    ['[r](file:///C:/Users/ada/(draft)/r.md)', 'r'],
    [String.raw`[r](C:\Users\ada\proj\) tail`, 'r tail'],
    [String.raw`see (C:\Users\ada\a.md) and (C:\Users\ada\b (1).md)`, 'see (a.md) and (b (1).md)']
  ])('reads a Windows target with parentheses whole %#', (input, expected) => {
    expect(redactLocalPaths(input)).toBe(expected)
    expect(redactLocalPaths(expected)).toBe(expected)
  })

  it.each([
    [String.raw`[a](https://x.dev/(b](C:\Users\ada\c.md))`, '[a](https://x.dev/(b](c.md))'],
    [String.raw`[a](https://x.dev/[b](C:\Users\ada\c.md))`, '[a](https://x.dev/[b](c.md))'],
    [
      String.raw`notes for Ada Lovelace: C:\Users\Ada Lovelace\r.md`,
      'notes for Ada Lovelace: r.md'
    ],
    [String.raw`Ada Lovelace C:\Users\Ada Lovelace\Desktop\r.md`, 'Ada Lovelace r.md'],
    [String.raw`[C:\Users\Ada Lovelace\r.md](https://x.dev)`, '[r.md](https://x.dev)'],
    // Only capitalized words join a profile's name, so lower-case prose stays.
    [String.raw`C:\Users\ada said a\b`, String.raw`~ said a\b`],
    [String.raw`at C:\Users\Ada Lovelace\r.md, said ada`, 'at r.md, said ada'],
    ['in /mnt/c/Users/ada then a/b.md', 'in ~ then a/b.md']
  ])(
    'stops a URL at the next reference and keeps prose before a Windows profile %#',
    (input, expected) => {
      expect(redactLocalPaths(input)).toBe(expected)
      expect(redactLocalPaths(expected)).toBe(expected)
    }
  )

  it.each([
    '<A HREF="/Users/ada/x.ts">',
    String.raw`<a href="C:\Users\ada\a.html">`,
    '<my-widget data="/Users/ada/x">',
    '<note path="/Users/ada/a.md">',
    // As on main: tag-shaped, so kept. Narrowing it changes upload eligibility (owner decision).
    String.raw`<x C:\Users\ada\notes.md>`
  ])('keeps tag markup in one Slack-shaped target whole, as before %#', (input) => {
    expect(redactLocalPaths(input)).toBe(input)
  })

  it.each([
    // A quoted `>` or `|` ends the Slack-shaped target as before, so the rest is prose.
    ['<a title="a > b" href="/Users/ada/x.ts">', '<a title="a > b" href="x.ts">'],
    ['<a href="/Users/ada/x|y.ts">x</a>', '<a href="x|y.ts">x</a>'],
    ['<a\n href="/Users/ada/x.ts">', '<a\n href="x.ts">'],
    ['<see /Users/ada/a.md>', '<see a.md>'],
    ['<@U123> <#C1|general> <!here> /tmp/x.md', '<@U123> <#C1|general> <!here> x.md']
  ])('reads text that is not one tag-shaped target as prose %#', (input, expected) => {
    expect(redactLocalPaths(input)).toBe(expected)
    expect(redactLocalPaths(expected)).toBe(expected)
  })

  it.each([
    ['see </tmp/a.md> now', 'see a.md now'],
    ['see </tmp/a.md|the notes> now', 'see the notes now'],
    ['see <file:///tmp/a.md| the notes > now', 'see the notes now'],
    ['see < /Users/ada/r.md > now', 'see r.md now'],
    ['</Users/ada|>', '~'],
    ['</tmp>', 'tmp'],
    ['</private/var/x.log|log>', 'log']
  ])(
    'reads a Slack reference to a private path, closing-tag shaped or not %#',
    (input, expected) => {
      expect(redactLocalPaths(input)).toBe(expected)
      expect(redactLocalPaths(expected)).toBe(expected)
    }
  )

  it.each([
    ['prose', 'Ordinary words (with notes) and [brackets] here. '.repeat(4000)],
    ['open brackets', '['.repeat(200_000)],
    ['open parentheses in a URL', `https://x.dev/${'('.repeat(200_000)}`],
    ['empty references', '[a]('.repeat(50_000)],
    ['unclosed local targets', `[x](/tmp/${'a'.repeat(5000)} `.repeat(40)],
    ['unclosed attributes', '<a x="'.repeat(30_000)],
    ['unknown tags', '<zz '.repeat(50_000)],
    ['Slack-shaped roots', '</tmp/'.repeat(30_000)],
    ['URL starts', 'https://'.repeat(25_000)],
    ['spaced profiles', String.raw`C:\Users\a B C D `.repeat(12_000)],
    ['escaped local openers', String.raw`[a\](/tmp/`.repeat(20_000)],
    ['escaped remote openers', String.raw`[a](https://x\](`.repeat(15_000)],
    ['unclosed titles', '[a](/tmp/x "'.repeat(15_000)],
    ['title-shaped targets', `[a](/tmp/x${' "b"'.repeat(1000)}`.repeat(40)]
  ])('reads long or unbalanced text (%s) in one pass, stably', (_name, text) => {
    const once = redactLocalPaths(text)
    expect(redactLocalPaths(once)).toBe(once)
    expect(once.length).toBeLessThanOrEqual(text.length)
  })

  it('cuts a bare path at a space, leaving a fragment without the user or root', () => {
    expect(redactLocalPaths('C:\\Users\\ada\\My Docs\\deck.pdf')).toBe('My Docs\\deck.pdf')
  })
})
