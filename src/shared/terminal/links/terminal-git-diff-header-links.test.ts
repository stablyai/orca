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
