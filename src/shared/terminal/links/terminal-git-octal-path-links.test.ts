import { expect, it } from 'vitest'
import { extractTerminalFileLinkReadings, type ParsedTerminalFileLink } from './terminal-links'

it('offers the real name of a file git printed as quoted octal bytes, over the quoted text', () => {
  const decoded = (lineText: string) => {
    const read = (links: ParsedTerminalFileLink[]) =>
      links
        .filter((link) => /\P{ASCII}/u.test(link.pathText))
        .map(({ pathText, line, column, startIndex, endIndex }) => [
          lineText.slice(startIndex, endIndex),
          pathText,
          line,
          column
        ])
    const { guesses, repoRootGuesses } = extractTerminalFileLinkReadings(lineText)
    return { cwd: read(guesses), repoRoot: read(repoRootGuesses) }
  }
  const cafe = String.raw`docs/caf\303\251.md`
  const spaced = String.raw`docs/\345\217\221\345\270\203 \350\257\264\346\230\216.md`

  expect(decoded(` M "${spaced}"`)).toEqual({
    cwd: [[spaced, 'docs/发布 说明.md', null, null]],
    repoRoot: []
  })
  expect(decoded(`"${cafe}":12:5:const a = "b"`)).toEqual({
    cwd: [[cafe, 'docs/café.md', 12, 5]],
    repoRoot: []
  })
  expect(decoded(` "${cafe}" => "${spaced}" | 2 +-`).cwd).toEqual([
    [cafe, 'docs/café.md', null, null],
    [spaced, 'docs/发布 说明.md', null, null]
  ])
  expect(decoded(`+++ "b/${cafe}"`).repoRoot).toEqual([[cafe, 'docs/café.md', null, null]])
  expect(decoded(`rename to "${cafe}"`).repoRoot).toEqual([[cafe, 'docs/café.md', null, null]])
  expect(decoded(` "${cafe}" | 2 +-`).repoRoot).toEqual([[cafe, 'docs/café.md', null, null]])
  expect(decoded(`3\t1\t"${cafe}"`).repoRoot).toEqual([[cafe, 'docs/café.md', null, null]])
  // A folder git printed as `~` is not the home folder.
  expect(decoded(String.raw`?? "~/\303\251.md"`).cwd).toEqual([
    [String.raw`~/\303\251.md`, './~/é.md', null, null]
  ])
  expect(decoded(String.raw`?? "\303\251[a](b).md"`).cwd).toEqual([
    [String.raw`\303\251[a](b).md`, 'é[a](b).md', null, null]
  ])
  expect(decoded(`scp "me@host:${cafe}" .`)).toEqual({ cwd: [], repoRoot: [] })
  // A stat name git shortened lost its opening quote; the next name must still pair its own.
  expect(decoded(` ...\\217\\221.md" => "${cafe}" | 2 +-`).cwd).toEqual([
    [cafe, 'docs/café.md', null, null]
  ])
  expect(decoded(` ...\\303\\251)" => "${cafe}" | 0`)).toEqual({
    cwd: [[cafe, 'docs/café.md', null, null]],
    repoRoot: [[cafe, 'docs/café.md', null, null]]
  })
  // An escaped backslash before digits, and a byte that is not UTF-8.
  expect(decoded(String.raw`?? "docs/\\303.md" "docs/bad-\377.md"`).cwd).toEqual([])
})
