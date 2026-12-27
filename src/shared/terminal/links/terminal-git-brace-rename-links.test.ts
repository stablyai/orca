import { expect, it } from 'vitest'
import { detectGitBraceRenameLinks } from './terminal-git-brace-rename-links'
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

it('does not treat a full numstat rename as a brace, and still reads a stat line', () => {
  expect(renamed('0       0       src/sub/old.ts => dst/new.ts')).toEqual([])
  expect(renamed(' src/{my file.ts => new file.ts}  | 0')).toEqual([['src/new file.ts', 1, 32]])
})

it('reads the outer brace pair when an old name has its own arrow and ignores literal-brace full renames', () => {
  expect(
    detectGitBraceRenameLinks('0\t0\tpkg/{{a => b}/x.ts => y/z.ts}').map((link) => link.pathText)
  ).toEqual(['pkg/y/z.ts'])
  expect(detectGitBraceRenameLinks('0\t0\tsrc/{v1}/a.ts => other/b}/c.ts')).toEqual([])
})
