import { describe, expect, it } from 'vitest'
import { extractTerminalFileLinkReadings } from './terminal-links'

describe('terminal git diff header paths', () => {
  it('guesses the repo-root path without the git prefix only on git diff header lines', () => {
    const unprefixed = (lineText: string) =>
      extractTerminalFileLinkReadings(lineText)
        .repoRootGuesses.filter((link) => link.pathText === 'src/app.ts')
        .map(({ startIndex, endIndex }) => [startIndex, endIndex])
    expect(unprefixed('--- a/src/app.ts')).toEqual([[6, 16]])
    expect(unprefixed('+++ b/src/app.ts')).toEqual([[6, 16]])
    expect(unprefixed('diff --git a/src/app.ts b/src/app.ts')).toEqual([
      [13, 23],
      [26, 36]
    ])
    expect(unprefixed('see a/src/app.ts')).toEqual([])
  })
})
