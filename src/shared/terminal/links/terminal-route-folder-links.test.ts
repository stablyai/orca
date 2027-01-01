import { Terminal } from '@xterm/headless'
import { expect, it } from 'vitest'
import { findTerminalFileLinksAtBufferPosition } from './terminal-link-buffer-hit-testing'
import { extractTerminalFileLinkReadings, extractTerminalFileLinks } from './terminal-links'

it.each([
  [
    'src/routes/[[lang=lang]]/[id=int]/+page.svelte:3',
    ['src/routes/[[lang=lang]]/[id=int]/+page.svelte']
  ],
  ['src/routes/{-$locale}/x.tsx:4', ['src/routes/{-$locale}/x.tsx']],
  ['C:\\src\\C#\\a.cs:3', ['C:\\src\\C#\\a.cs']],
  ['KEY=/usr/a.sh OUT=dist/b.js', ['/usr/a.sh', 'dist/b.js']],
  ['C#/Program.cs:12 F#/App.fs:4 C#\\Main.cs', ['C#/Program.cs', 'F#/App.fs', 'C#\\Main.cs']],
  ['/a#/b.ts', ['/a', '/b.ts']]
])('keeps `=`, `{` and `#` only inside route and language folders in %s', (lineText, paths) => {
  expect(extractTerminalFileLinks(lineText).map((link) => link.pathText)).toEqual(paths)
})

it('keeps @C#/ out of npm scopes and rejects non-language # folder prefixes', () => {
  const readings = extractTerminalFileLinkReadings('@C#/Program.cs')
  expect(readings.links.map((link) => link.pathText)).toEqual(['C#/Program.cs'])
  expect(readings.guesses.map((link) => link.pathText)).toEqual([])
  expect(
    extractTerminalFileLinks('a#/b.ts ABC#/Program.cs issue#1/foo.ts').map((link) => link.pathText)
  ).toEqual(['/b.ts', '/Program.cs', '1/foo.ts'])
})

it.each([
  ['/very/long/directory/sample/C', '#/Program.cs', '/very/long/directory/sample/C#/Program.cs'],
  ['C:\\src\\sample\\', 'F#\\app.fs (entry)', 'C:\\src\\sample\\F#\\app.fs'],
  ['/very/long/directory/sample/C#/Progr', 'am.cs', '/very/long/directory/sample/C#/Program.cs'],
  ['C#/very/long/directory/sample/Progr', 'am.cs', 'C#/very/long/directory/sample/Program.cs'],
  ['> C#/very/long/directory/sample/Progr', 'am.cs', 'C#/very/long/directory/sample/Program.cs'],
  ['/very/long/directory/sample/apps/C#', '/a.cs', '/very/long/directory/sample/apps/C#/a.cs'],
  ['/very/long/directory/sample/apps/C#/', 'a.cs', '/very/long/directory/sample/apps/C#/a.cs'],
  [
    '/very/long/directory/sample/projects',
    '/C#/a.cs',
    '/very/long/directory/sample/projects/C#/a.cs'
  ],
  ['/very/long/directory/src/on.tsx#anch', 'or/b.ts', '/very/long/directory/src/on.tsx']
])('joins rows %s and %s up to an anchor', (first, second, path) => {
  const rows = [first, second].map((row) => {
    const text = `  ${row}`.padEnd(40)
    return {
      isWrapped: false,
      length: text.length,
      translateToString: (trim: boolean, start = 0, end = text.length, columns: number[] = []) => {
        const slice = text.slice(start, end)
        columns.splice(0, columns.length, ...Array.from(`${slice} `, (_, i) => start + i))
        return trim ? slice.trimEnd() : slice
      }
    }
  })
  const { links } = findTerminalFileLinksAtBufferPosition(
    { getLine: (y) => rows[y] },
    { x: 6, y: 1 },
    40
  )
  const paths = links.map((link) => link.pathText).sort((a, b) => b.length - a.length)
  expect(paths[0]).toBe(path)
})

it.each([
  [
    '"/Users/alex/Library/Application \r\nSupport/Code/User/settings.json"',
    '/Users/alex/Library/Application Support/Code/User/settings.json'
  ],
  [
    '"/Applications/Visual Studio \r\nCode.app/Contents/Info.plist"',
    '/Applications/Visual Studio Code.app/Contents/Info.plist'
  ]
])(
  'limits a quoted path split at a printed space to the path cells in %j',
  async (output, path) => {
    const terminal = new Terminal({ cols: 80, rows: 3, allowProposedApi: true })
    try {
      await new Promise<void>((resolve) => terminal.write(output, resolve))
      const pathsAt = (x: number, y: number) => {
        const { links, guesses, repoRootGuesses } = findTerminalFileLinksAtBufferPosition(
          terminal.buffer.active,
          { x, y },
          terminal.cols
        )
        return [...links, ...guesses, ...repoRootGuesses].map((link) => link.pathText)
      }

      for (const y of [1, 2]) {
        expect(pathsAt(12, y)).toContain(path)
        expect(pathsAt(75, y)).not.toContain(path)
      }
    } finally {
      terminal.dispose()
    }
  }
)

const FILE_FRAME = '  File "/home/dev/projects/longer/src/'

it.each([
  [`${FILE_FRAME}app.py", line 339, in create`, 40, 10, 1, { line: 339 }],
  // A number, word or other path at the row edge goes on in the next soft-wrapped row.
  [`${FILE_FRAME}app.py", line 339, in some_function_with_a_long_name`, 40, 10, 1, { line: 339 }],
  [`${FILE_FRAME}app.py", line 12345678901234567890`, 40, 10, 1, { line: null }],
  [`${FILE_FRAME}on.tsx#L10 and then text that goes on in another row`, 40, 10, 1, { line: 10 }],
  [`${FILE_FRAME}app.py", line 339 see /tmp/very/lo/n.ts line 12 x`, 40, 28, 2, { line: 12 }],
  [`${FILE_FRAME}app.py", line 339, in create_12345678`, 40, 10, 1, { line: 339 }],
  // The line itself is split over soft-wrapped rows, inside the number or at a space.
  [
    `${FILE_FRAME.replace('src', 'lib/sources/abc')}app.py", line 339, in create`,
    32,
    10,
    1,
    { line: 339 }
  ],
  [
    `${FILE_FRAME.replace('src', 'lib/source')}app.py", line 339, in create`,
    30,
    10,
    1,
    { line: 339 }
  ],
  // A number that a hard wrap may have cut is no line; a shorter row ends with the whole number.
  [
    '  File "/home/dev/projects/lib/\r\n  sources/long/app.py", line 33\r\n  9, in create',
    50,
    10,
    1,
    { line: null }
  ],
  [`${FILE_FRAME}\r\n  app.py", line 33\r\n  12 passed`, 50, 10, 1, { line: 33 }],
  [
    '  File "/home/dev/projects/long/\r\n  src/components/a/b/app.py", line 33\r\n  9, in create',
    30,
    10,
    1,
    { line: null }
  ],
  // A whole `#L10` is not cut by a row that starts with a digit.
  [
    '1. /home/dev/projects/longer-repo-name/packages/server/src/components/deep/handler.ts#L10\r\n2. next',
    80,
    10,
    1,
    { line: 10 }
  ],
  ['/home/dev/projects/long/\r\nsrc/component/app.ts#L10\r\n12 passed', 60, 10, 1, { line: 10 }],
  // A compact JSON number is a value, not a line.
  ['{"/home/dev/projects/longer/abcdef/src/app.ts":95}', 40, 10, 1, { line: null }],
  [
    '{"/home/dev/projects/longer/abcdef/src/app.ts":87.5,"lib/b.ts":87,"lib/c.ts":3}',
    40,
    10,
    1,
    { line: null }
  ],
  // A Markdown label's target is not part of its path.
  [
    '- [/home/dev/projects/longer/src/components/app.ts](https://github.com/a/b/blob/main/app.ts#L4) now',
    44,
    10,
    1,
    { pathText: '/home/dev/projects/longer/src/components/app.ts', line: null }
  ],
  // A bracketed word glued to the path is not part of it.
  [
    '- /home/dev/projects/longer/src/components/app.ts[error] foo',
    44,
    10,
    1,
    { pathText: '/home/dev/projects/longer/src/components/app.ts', line: null }
  ],
  // Only the soft-wrapped line reads the whole line of a path that starts after the joined one.
  [
    '/home/dev/projects/longer/abcdef/\r\nsrc/bbbbbbbbbbbbbbbbbbbbbbbbbbb/\r\nccc.ts and then see /tmp/lib/n.ts:123 more',
    35,
    26,
    3,
    { line: 123 }
  ]
])('reads the path and line in %s at %i columns, cell %i,%i', async (output, cols, x, y, link) => {
  const terminal = new Terminal({ cols, rows: 5, allowProposedApi: true })
  try {
    await new Promise<void>((resolve) => terminal.write(output, resolve))
    const { links } = findTerminalFileLinksAtBufferPosition(
      terminal.buffer.active,
      { x, y },
      terminal.cols
    )
    // A click uses the first of several equal paths.
    expect(links[0]).toMatchObject(link)
  } finally {
    terminal.dispose()
  }
})
