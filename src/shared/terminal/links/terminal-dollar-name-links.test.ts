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
    ['(src/a.ts)$routes/$id.tsx', '$routes/$id.tsx', null, null],
    ['[src/a.ts]$routes/$id.tsx', '$routes/$id.tsx', null, null],
    ['($routes/a.ts)$other/b.ts', '$other/b.ts', null, null],
    ['at ($routes/a.ts)method', '$routes/a.ts', null, null],
    ['($routes/a.ts)($other/b.ts)', '$routes/a.ts', null, null],
    ['($routes/a.ts)($other/b.ts)', '$other/b.ts', null, null],
    ['($routes/a.ts)foo$bar/b.ts', '$routes/a.ts', null, null],
    ['($routes/a.ts)foo$bar/b.ts', 'foo$bar/b.ts', null, null],
    ['($routes/a.ts)[$other/b.ts]', '$routes/a.ts', null, null],
    ['($routes/a.ts)[$other/b.ts]', '$other/b.ts', null, null],
    ['at (foo$bar/a.ts)method', 'foo$bar/a.ts', null, null],
    ['($routes/a.ts)已改', '$routes/a.ts', null, null],
    ['(src/$a.ts)$routes/$id.tsx', '$routes/$id.tsx', null, null],
    ['[src/$a.ts]$routes/$id.tsx', 'src/$a.ts', null, null],
    ['[src/$a.ts]$routes/$id.tsx', '$routes/$id.tsx', null, null],
    ['(see src/a.ts)$routes/$id.tsx', '$routes/$id.tsx', null, null],
    ['pkg/func($routes/$id.tsx:12:5)', '$routes/$id.tsx', 12, 5],
    ['src/routes/($lang)/$postId.tsx', 'src/routes/($lang)/$postId.tsx', null, null],
    ['app/routes/users.($id).tsx', 'app/routes/users.($id).tsx', null, null],
    ['at (src/a.ts)foo$bar/baz.ts', 'foo$bar/baz.ts', null, null],
    ['error in @scope/pkg/$id.tsx:12', '@scope/pkg/$id.tsx', 12, null],
    ['见src/$id.tsx文件', 'src/$id.tsx', null, null],
    ['见$routes/a.ts文件', '$routes/a.ts', null, null],
    ['cl -IC:\\inc\\$gen\\a.h', 'C:\\inc\\$gen\\a.h', null, null],
    ['at /tmp/$draft/a file.ts:12', '/tmp/$draft/a file.ts', 12, null],
    ['$postId.tsx', '$postId.tsx', null, null],
    ['users.$id.tsx:12:5', 'users.$id.tsx', 12, 5],
    ['Outer$Inner.class', 'Outer$Inner.class', null, null],
    ['$.tsx', '$.tsx', null, null],
    ['$postId.tsx:12:match', '$postId.tsx', 12, null]
  ])('guesses the whole path in %s', (lineText, pathText, line, column) => {
    const whole = { pathText, line, column }
    const pathStart = lineText.indexOf(pathText)
    expect(readingsAt(lineText, pathStart)).toContainEqual(whole)
    expect(readingsAt(lineText, pathStart + pathText.lastIndexOf('$') + 1)).toContainEqual(whole)
  })

  it('does not swallow a lone low surrogate before a $', () => {
    const lineText = 'a\uDC00$foo/a.ts'
    expect(readingsAt(lineText, lineText.indexOf('$foo'))).toContainEqual({
      pathText: '$foo/a.ts',
      line: null,
      column: null
    })
    expect(readingsAt(lineText, 0).map((reading) => reading.pathText)).not.toContain(lineText)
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

  it('never offers a $ path without the host check and skips currency bare tokens', () => {
    const { links, guesses } = extractTerminalFileLinkReadings(
      'rm -rf build/$TARGET/a.ts $HOME/b.ts $postId.tsx $50.00 $HOME'
    )
    expect(links.filter((link) => link.pathText.includes('$'))).toEqual([])
    expect(guesses.map((link) => link.pathText)).not.toContain('$50.00')
    expect(guesses.map((link) => link.pathText)).not.toContain('$HOME')
  })

  it.each([
    'user@host:~/proj$ echo hi',
    'user@host:~/proj$a echo hi',
    '-IC:\\proj$a a.txt',
    '/tmp/proj$a! echo hi'
  ])('does not duplicate spaced growth spans for %s', (lineText) => {
    const { guesses } = extractTerminalFileLinkReadings(lineText)
    const spans = guesses.map((link) => `${link.startIndex}:${link.endIndex}`)
    expect(spans).toEqual([...new Set(spans)])
  })

  it.each([
    'user@host:~/proj$',
    'user@host:~/proj$ echo hi',
    'user@host:/$ ',
    'user@host:~/proj$.'
  ])('does not guess a bare trailing shell prompt $ in %s', (lineText) => {
    const dollarIndex = lineText.indexOf('$')
    expect(
      readingsAt(lineText, dollarIndex).filter(
        (reading) => reading.pathText.includes('$') && !/\s/.test(reading.pathText)
      )
    ).toEqual([])
  })

  it('does not leak prose after a closing paren into a leading-$ guess', () => {
    expect(
      readingsAt('at ($routes/a.ts)method', 'at ($routes/a.ts)'.length).filter((reading) =>
        reading.pathText.includes('$')
      )
    ).toEqual([])
  })
})
