import { describe, expect, it } from 'vitest'
import { extractTerminalFileLinkReadings } from './terminal-links'
import { readingsAt } from './terminal-file-link-readings.test-support'

describe('terminal paths with a $ in a name', () => {
  it.each([
    ['src/routes/$postId.tsx', 'src/routes/$postId.tsx', null, null],
    ['app/routes/users.$id.tsx:12:5 - error TS2304', 'app/routes/users.$id.tsx', 12, 5],
    ['at /repo/src/$team/$postId/edit.tsx:3', '/repo/src/$team/$postId/edit.tsx', 3, null],
    ['(build/Outer$Inner.class)', 'build/Outer$Inner.class', null, null],
    ['at (build/Outer$Inner.class)method', 'build/Outer$Inner.class', null, null],
    ['open foo$bar/baz.ts:12', 'foo$bar/baz.ts', 12, null],
    ['open 𐐀$foo/a.ts:3', '𐐀$foo/a.ts', 3, null],
    ['($routes/$id/post.ts:3)', '$routes/$id/post.ts', 3, null],
    ['error in @scope/pkg/$id.tsx:12', '@scope/pkg/$id.tsx', 12, null],
    ['见src/$id.tsx文件', 'src/$id.tsx', null, null],
    ['cl -IC:\\inc\\$gen\\a.h', 'C:\\inc\\$gen\\a.h', null, null],
    ['at /tmp/$draft/a file.ts:12', '/tmp/$draft/a file.ts', 12, null]
  ])('guesses the whole path in %s', (lineText, pathText, line, column) => {
    const whole = { pathText, line, column }
    expect(readingsAt(lineText, lineText.indexOf(pathText))).toContainEqual(whole)
    expect(readingsAt(lineText, lineText.lastIndexOf('$') + 1)).toContainEqual(whole)
  })

  it('guesses the repo-root path of a git diff header', () => {
    expect(
      extractTerminalFileLinkReadings('+++ b/src/routes/$postId.tsx').repoRootGuesses
    ).toContainEqual(
      expect.objectContaining({ pathText: 'src/routes/$postId.tsx', startIndex: 6, endIndex: 28 })
    )
  })

  it.each(['+++ b/src/foo$ENV', 'rename to src/foo$ENV'])(
    'still guesses the repo-root path before the $ in %s',
    (lineText) => {
      const { repoRootGuesses } = extractTerminalFileLinkReadings(lineText)
      expect(repoRootGuesses.map((link) => link.pathText)).toEqual(['src/foo', 'src/foo$ENV'])
    }
  )

  it('never offers a $ path without the host check', () => {
    const { links } = extractTerminalFileLinkReadings('rm -rf build/$TARGET/a.ts $HOME/b.ts')
    expect(links.filter((link) => link.pathText.includes('$'))).toEqual([])
  })
})
