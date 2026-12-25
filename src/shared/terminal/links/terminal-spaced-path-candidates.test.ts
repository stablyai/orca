import { describe, expect, it } from 'vitest'
import { readingsAt } from './terminal-file-link-readings.test-support'
import { extractTerminalFileLinkReadings } from './terminal-links'

describe('terminal spaced path candidates', () => {
  it('keeps parenthesized folders in spaced stack frames and excludes wrappers and prose', () => {
    const posix = '    at fn (/tmp/demo (copy)/app.js:12:11)'
    expect(readingsAt(posix, posix.indexOf('app.js'))).toContainEqual({
      pathText: '/tmp/demo (copy)/app.js',
      line: 12,
      column: 11
    })

    const windows = String.raw`    at fn (C:\Users\me\proj (2)\app.js:12:11)`
    expect(readingsAt(windows, windows.indexOf('app.js'), true)).toContainEqual({
      pathText: String.raw`C:\Users\me\proj (2)\app.js`,
      line: 12,
      column: 11
    })

    const wrapped = '(/tmp/a.ts:1:2)'
    expect(readingsAt(wrapped, wrapped.indexOf('a.ts'))).toEqual([
      { pathText: '/tmp/a.ts', line: 1, column: 2 }
    ])
    const deleted = 'at /tmp/a.ts (deleted)'
    expect(readingsAt(deleted, deleted.indexOf('a.ts'))).toEqual([
      { pathText: '/tmp/a.ts', line: null, column: null }
    ])
  })

  it.each([
    ['「/tmp/【共有】資料/a.md」を確認', 'a.md', '/tmp/【共有】資料/a.md', null],
    ['docs/一覧（最新）.md:12を確認', 'docs', 'docs/一覧（最新）.md', 12],
    [
      String.raw`C:\me\資料　一覧：案＆『本』\a.md`,
      'a.md',
      String.raw`C:\me\資料　一覧：案＆『本』\a.md`,
      null
    ],
    ['/tmp/【共有】資料/会議 メモ.md', 'メモ', '/tmp/【共有】資料/会議 メモ.md', null],
    ['/tmp/a【b　c d】.md', 'tmp', '/tmp/a【b　c d】.md', null],
    ['/tmp/メモ(1)【案】.md', 'tmp', '/tmp/メモ(1)【案】.md', null]
  ])('offers the whole path across full-width marks in %s', (lineText, tapText, pathText, line) => {
    expect(readingsAt(lineText, lineText.indexOf(tapText), true)).toContainEqual({
      pathText,
      line,
      column: null
    })
  })

  it('grows only the path whose name continues when full-width marks also wrap and separate paths', () => {
    const lineText = '（/tmp/a.txt）を確認：/tmp/b.txt　/tmp/一覧（最新）.md'
    const pathsAt = (text: string) =>
      readingsAt(lineText, lineText.indexOf(text)).map((reading) => reading.pathText)
    expect(pathsAt('a.txt')).toEqual(['/tmp/a.txt'])
    expect(pathsAt('b.txt')).toEqual(['/tmp/b.txt'])
    expect(pathsAt('一覧')).toContain('/tmp/一覧（最新）.md')
  })

  it.each([
    ['(/tmp/a.txt)【note】', ['/tmp/a.txt']],
    ['[/tmp/a.txt]【note】', ['/tmp/a.txt']],
    ['(/tmp/a【b】.md)【note】', ['/tmp/a', '/tmp/a【b】', '/tmp/a【b】.md']],
    ['(/tmp/a【b】.md) end', ['/tmp/a', '/tmp/a【b】', '/tmp/a【b】.md']],
    ['(/tmp/a【b】)note【end】', ['/tmp/a', '/tmp/a【b】']],
    ['/tmp/a【b）/c.md', ['/tmp/a']],
    ['/tmp/a【b　c d.md', ['/tmp/a']],
    ['/tmp/a【b　c d）.md', ['/tmp/a']]
  ])('ends the path at a bracket that has no match in %s', (lineText, paths) => {
    const readings = readingsAt(lineText, lineText.indexOf('tmp'))
    expect(readings.map((reading) => reading.pathText)).toEqual(paths)
  })

  it('reads a shell-quoted filename from ls that has no plain filename token', () => {
    for (const [line, name] of [
      [`-rw-rw-r-- 1 user user 0 Dec 25 04:23 "it's.md"`, "it's.md"],
      [`-rw-rw-r-- 1 user user 0 Dec 25 04:23 'a!b.md'`, 'a!b.md'],
      [`-rw-rw-r-- 1 user user 0 Dec 25 04:23 'a&b.md'`, 'a&b.md']
    ] as const) {
      expect(readingsAt(line, line.indexOf(name))).toContainEqual({
        pathText: name,
        line: null,
        column: null
      })
    }
  })

  it.each([
    'scp "deploy@host:/tmp/a.ts" .',
    `scp "deploy@host:/tmp/it's.md" .`,
    'eslint "src/**/*.ts" "</div>"'
  ])('guesses no local file for quoted remote targets, globs and markup in %s', (line) => {
    expect(extractTerminalFileLinkReadings(line).guesses).toEqual([])
  })
})
