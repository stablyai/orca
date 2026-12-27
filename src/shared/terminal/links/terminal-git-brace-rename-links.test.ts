import { expect, it } from 'vitest'
import { extractTerminalFileLinkReadings } from './terminal-links'

const renamed = (lineText: string) =>
  extractTerminalFileLinkReadings(lineText).repoRootGuesses.map(
    ({ pathText, startIndex, endIndex }) => [pathText, startIndex, endIndex]
  )

it('links the new file from a git numstat rename that shares a directory', () => {
  // git 2.43 prints this for `git diff --numstat` after a rename inside one directory.
  expect(renamed('0\t0\tsrc/{my file.ts => new file.ts}')).toEqual([['src/new file.ts', 4, 35]])
  expect(renamed('0\t0\tsrc/{sub/old.ts => other/new.ts}')).toEqual([['src/other/new.ts', 4, 36]])
  expect(renamed('-\t-\tassets/{img => icons}/logo.png')).toEqual([
    ['assets/icons/logo.png', 4, 34]
  ])
  expect(renamed('12\t3\tsrc/{a => b}/app.ts')).toEqual([['src/b/app.ts', 5, 24]])
})

it('does not treat a full numstat rename as a brace, and still reads a stat line', () => {
  expect(renamed('0\t0\tsrc/sub/old.ts => dst/new.ts')).toEqual([])
  expect(renamed(' src/{my file.ts => new file.ts}  | 0')).toEqual([['src/new file.ts', 1, 32]])
})
