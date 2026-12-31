import { Terminal } from '@xterm/headless'
import { expect, it } from 'vitest'
import { findTerminalFileLinksAtBufferPosition } from './terminal-link-buffer-hit-testing'
import { extractTerminalFileLinkReadings } from './terminal-links'

const renamed = (lineText: string) =>
  extractTerminalFileLinkReadings(lineText).repoRootGuesses.map(
    ({ pathText, startIndex, endIndex }) => [pathText, startIndex, endIndex]
  )

// Why blanks: a terminal row holds the tabs git prints as cells up to the next tab stop.
it('links the new file from a git numstat rename that shares a directory', () => {
  expect(renamed('0       0       src/{my file.ts => new file.ts}')).toEqual([
    ['src/new file.ts', 16, 47]
  ])
  expect(renamed('-       -       assets/{img => icons}/logo.png')).toEqual([
    ['assets/icons/logo.png', 16, 46]
  ])
  expect(renamed('12      3       src/{a => b}/app.ts')).toEqual([['src/b/app.ts', 16, 35]])
})

it.each([
  [' rename notes.md | 1 +', [['rename notes.md', 1, 16]]],
  [
    ' copy report => final.txt | 1 +',
    [
      ['copy report => final.txt', 1, 25],
      ['final.txt', 16, 25]
    ]
  ]
])('links a git stat filename starting with a summary word in %s', (line, expected) => {
  expect(renamed(line)).toEqual(expected)
})

it('keeps a literal stat filename alongside the possible rename destination', () => {
  expect(renamed('0       0       src/sub/old.ts => dst/new.ts')).toEqual([
    ['src/sub/old.ts => dst/new.ts', 16, 44],
    ['dst/new.ts', 34, 44]
  ])
  expect(renamed(' report => final.txt         | 1 +')).toEqual([
    ['report => final.txt', 1, 20],
    ['final.txt', 11, 20]
  ])
  expect(renamed(' rename docs/notes.md => guide book.md (100%)')).toEqual([
    ['guide book.md', 25, 38]
  ])
  expect(renamed(' ~/old => dst/new.ts  | 0')).toEqual([
    ['./~/old => dst/new.ts', 1, 20],
    ['dst/new.ts', 10, 20]
  ])
  expect(renamed(' rename old.md => ~/new.md (100%)')).toEqual([['./~/new.md', 18, 26]])
  expect(renamed(' a => b => c.ts | 0')).toEqual([])
  expect(renamed(' create mode 100644 a => b.ts')).toEqual([])
  expect(renamed(' src/{my file.ts => new file.ts}  | 0')).toEqual([['src/new file.ts', 1, 32]])
})

it('pairs the rename braces when the names hold braces or arrows of their own', () => {
  const newPath = (field: string) => renamed(`0       0       ${field}`).map(([path]) => path)
  expect(newPath('t/{{{cookiecutter.slug}}/a.py => {{cookiecutter.name}}/b.py}')).toEqual([
    't/{{cookiecutter.name}}/b.py'
  ])
  expect(newPath('pkg/{{a => b}/x.ts => y/z.ts}')).toEqual(['pkg/y/z.ts'])
  expect(newPath('src/{x.ts => y}.ts}')).toEqual(['src/y}.ts'])
  expect(newPath('src/{v1}/a.ts => other/b}/c.ts')).toEqual([])
  expect(newPath('src/{c.ts => a => b.ts}')).toEqual([])
})

it('reads the path on git lines that name one file from the repo root', () => {
  expect(renamed(' package.json               | 3 ++-')).toEqual([['package.json', 1, 13]])
  expect(renamed(' docs/release plan.md | 12 ++++')).toEqual([['docs/release plan.md', 1, 21]])
  expect(renamed('12      3       packages/web/app.ts')).toEqual([['packages/web/app.ts', 16, 35]])
  expect(renamed(' create mode 100644 packages/web/cart.ts')).toEqual([
    ['packages/web/cart.ts', 20, 40]
  ])
  expect(renamed(' mode change 100644 => 100755 bin/run')).toEqual([['bin/run', 30, 37]])
  expect(renamed(' .../components/button.ts | 2 +-')).toEqual([])
  expect(renamed('12\t3\tpackages/web/app.ts')).toEqual([['packages/web/app.ts', 5, 24]])
  // `cksum`, `sum` and `wc -lc` rows name a file in the cwd.
  expect(renamed('3915528286 1234 package.json')).toEqual([])
  expect(renamed('12345 3 package.json')).toEqual([])
  expect(renamed('123 4567 package.json')).toEqual([])
})

// On Linux these are two different files. The printed space and the next empty cell look alike.
it.each([
  [80, 1, 42],
  [35, 2, 7]
])('ends a numstat link at the last printed cell with %i columns', async (cols, y, space) => {
  const terminal = new Terminal({ cols, rows: 3, allowProposedApi: true })
  const pathsAt = (x: number) =>
    findTerminalFileLinksAtBufferPosition(
      terminal.buffer.active,
      { x, y },
      cols
    ).repoRootGuesses.map((link) => link.pathText)
  try {
    await new Promise<void>((done) => terminal.write('0\t0\tdocs/start.md => guide.md', done))
    expect(pathsAt(space - 1)).toContain('guide.md')
    expect(pathsAt(space)).toEqual([])

    await new Promise<void>((done) => terminal.write(' ', done))
    expect(pathsAt(space)).toContain('guide.md ')
    expect(pathsAt(space + 1)).toEqual([])
  } finally {
    terminal.dispose()
  }
})
