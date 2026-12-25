import { describe, expect, it } from 'vitest'
import { extractTerminalFileLinkReadings } from './terminal-links'

describe('terminal git diff header paths', () => {
  const unprefixed = (lineText: string) =>
    extractTerminalFileLinkReadings(lineText)
      .repoRootGuesses.filter((link) => link.pathText === 'src/app.ts')
      .map(({ startIndex, endIndex }) => [startIndex, endIndex])

  it('guesses the repo-root path without the git prefix only on git diff header lines', () => {
    expect(unprefixed('--- a/src/app.ts')).toEqual([[6, 16]])
    expect(unprefixed('+++ b/src/app.ts')).toEqual([[6, 16]])
    expect(unprefixed('diff --git a/src/app.ts b/src/app.ts')).toEqual([
      [13, 23],
      [26, 36]
    ])
    expect(unprefixed('see a/src/app.ts')).toEqual([])
  })

  it('guesses a whole repo-root name with spaces from git diff headers', () => {
    const spaced = (lineText: string) =>
      extractTerminalFileLinkReadings(lineText)
        .repoRootGuesses.filter((link) => link.pathText.includes(' '))
        .map(({ pathText, line, startIndex, endIndex }) => [pathText, line, startIndex, endIndex])

    expect(spaced('+++ b/docs/Release Notes.md\t')).toEqual([
      ['docs/Release Notes.md', null, 6, 27]
    ])
    // The terminal buffer pads a row, and git's trailing tab, with spaces.
    expect(spaced('--- a/Release Draft.md AGENTS.md    ')).toEqual([
      ['Release Draft.md AGENTS.md', null, 6, 32]
    ])
    expect(spaced('rename to Release Notes')).toEqual([['Release Notes', null, 10, 23]])
    expect(spaced('rename to notes../v1..v2 log.md')).toEqual([
      ['notes../v1..v2 log.md', null, 10, 31]
    ])
    expect(spaced('diff --git a/my dir/a b.txt b/my dir/a b.txt')).toEqual([
      ['my dir/a b.txt', null, 13, 27],
      ['my dir/a b.txt', null, 30, 44]
    ])
    for (const lineText of [
      'diff --git a/old top.md b/new top.md',
      '+++ b/~/my file.md',
      '+++ b/docs/../../my file.md',
      'rename to my docs/../../file.md',
      'diff --git a/my dir/../../b.txt b/my dir/../../b.txt',
      '--- see docs/Release Notes.md',
      'see +++ b/docs/Release Notes.md'
    ]) {
      expect(spaced(lineText)).toEqual([])
    }
  })

  it('guesses the repo-root path on git rename and copy header lines', () => {
    expect(unprefixed('rename from src/app.ts')).toEqual([[12, 22]])
    expect(unprefixed('rename to src/app.ts')).toEqual([[10, 20]])
    expect(unprefixed('copy from src/app.ts')).toEqual([[10, 20]])
    expect(unprefixed('copy to src/app.ts')).toEqual([[8, 18]])
  })

  it('guesses both repo-root paths on a git binary files line', () => {
    expect(unprefixed('Binary files a/src/app.ts and b/src/app.ts differ')).toEqual([
      [15, 25],
      [32, 42]
    ])
    expect(unprefixed('see Binary files a/src/app.ts and b/src/app.ts differ')).toEqual([])
  })
})
