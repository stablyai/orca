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

  it.each([
    ['+++ b/docs/Release Notes.md\t', 'docs/Release Notes.md', 6],
    ['--- a/docs/Release Draft.md AGENTS.md\t', 'docs/Release Draft.md AGENTS.md', 6],
    ['rename to Release  Notes', 'Release  Notes', 10],
    ['+++ b/docs/Release [Notes](draft).md:12', 'docs/Release [Notes](draft).md:12', 6]
  ])('guesses the whole rest of the line for a name with spaces: %j', (lineText, name, start) => {
    const spaced = extractTerminalFileLinkReadings(lineText).repoRootGuesses.filter((link) =>
      link.pathText.includes(' ')
    )
    expect(spaced.map((link) => [link.pathText, link.startIndex, link.endIndex])).toEqual([
      [name, start, start + name.length]
    ])
  })
})
