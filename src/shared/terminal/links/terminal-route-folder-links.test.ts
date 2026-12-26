import { expect, it } from 'vitest'
import { findTerminalFileLinksAtBufferPosition } from './terminal-link-buffer-hit-testing'
import { extractTerminalFileLinks } from './terminal-links'

it.each([
  [
    'src/routes/[[lang=lang]]/[id=int]/+page.svelte:3',
    ['src/routes/[[lang=lang]]/[id=int]/+page.svelte']
  ],
  ['src/routes/{-$locale}/x.tsx:4', ['src/routes/{-$locale}/x.tsx']],
  ['C:\\src\\C#\\a.cs:3', ['C:\\src\\C#\\a.cs']],
  ['KEY=/usr/a.sh OUT=dist/b.js', ['/usr/a.sh', 'dist/b.js']],
  ['/a#/b.ts', ['/a', '/b.ts']]
])('keeps `=`, `{` and `#` only inside route and language folders in %s', (lineText, paths) => {
  expect(extractTerminalFileLinks(lineText).map((link) => link.pathText)).toEqual(paths)
})

it.each([
  ['/long/sample/C', '#\n/\na.cs', '/long/sample/C#/a.cs'],
  ['/very/long/directory/sample/C', '#/Program.cs', '/very/long/directory/sample/C#/Program.cs'],
  ['C:\\src\\sample\\', 'F#\\app.fs (entry)', 'C:\\src\\sample\\F#\\app.fs'],
  ['/very/long/directory/sample/C#/Progr', 'am.cs', '/very/long/directory/sample/C#/Program.cs'],
  ['/very/long/directory/sample/apps/C#', '/a.cs', '/very/long/directory/sample/apps/C#/a.cs'],
  ['/very/long/directory/sample/apps/C#/', 'a.cs', '/very/long/directory/sample/apps/C#/a.cs'],
  [
    '/very/long/directory/sample/projects',
    '/C#/a.cs',
    '/very/long/directory/sample/projects/C#/a.cs'
  ],
  ['/very/long/directory/src/on.tsx#anch', 'or/b.ts', '/very/long/directory/src/on.tsx']
])('joins rows %s and %s up to an anchor', (first, second, path) => {
  const rows = [first, ...second.split('\n')].map((row) => {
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
