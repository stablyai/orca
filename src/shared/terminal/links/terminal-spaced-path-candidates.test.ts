import { describe, expect, it } from 'vitest'
import { readingsAt } from './terminal-file-link-readings.test-support'

describe('terminal spaced path candidates', () => {
  it('keeps an apostrophe inside a double-quoted Python traceback path', () => {
    const frame = `  File "/home/O'Brien/main.py", line 2, in <module>`
    expect(readingsAt(frame, frame.indexOf('main.py'))).toContainEqual({
      pathText: "/home/O'Brien/main.py",
      line: 2,
      column: null
    })
  })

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
})
