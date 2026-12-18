import { describe, expect, it } from 'vitest'
import { readingsAt } from './terminal-file-link-readings.test-support'

describe('spaced folder with a parenthesized suffix', () => {
  it('reads the folder as part of one path', () => {
    expect(readingsAt('    at fn (/tmp/demo (copy)/app.js:12:11)', 25)).toContainEqual({
      pathText: '/tmp/demo (copy)/app.js',
      line: 12,
      column: 11
    })
    expect(readingsAt('C:\\Users\\me\\proj (2)\\app.js:12:11', 20, true)).toContainEqual({
      pathText: 'C:\\Users\\me\\proj (2)\\app.js',
      line: 12,
      column: 11
    })
    expect(readingsAt('/tmp/demo (copy)/app.js:12', 5)).toContainEqual({
      pathText: '/tmp/demo (copy)/app.js',
      line: 12,
      column: null
    })
    // A parenthetical not followed by a separator is not part of the path.
    expect(readingsAt('/tmp/a.ts (12,5)', 3)).toEqual([
      { pathText: '/tmp/a.ts', line: null, column: null }
    ])
  })
})
