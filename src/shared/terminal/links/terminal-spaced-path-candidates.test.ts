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
