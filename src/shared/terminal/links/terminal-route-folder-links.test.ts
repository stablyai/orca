import { expect, it } from 'vitest'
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
