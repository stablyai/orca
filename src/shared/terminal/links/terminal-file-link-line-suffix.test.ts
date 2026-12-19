import { describe, expect, it } from 'vitest'
import { readingsAt } from './terminal-file-link-readings.test-support'

describe('terminal file-link line suffix', () => {
  it.each([
    ['Parse error near line 2 of query.sql: no such table: missing', 'query.sql', 2],
    ['Error near line 3 of ./query.sql: integer overflow', './query.sql', 3]
  ])('reads the SQLite .read diagnostic in %s', (text, pathText, line) => {
    expect(readingsAt(text, text.indexOf('query'))).toContainEqual({ pathText, line, column: null })
  })

  it('reads the line macOS awk prints before the path', () => {
    const text = 'awk: syntax error at source line 3 source file src/report.awk'
    expect(readingsAt(text, text.indexOf('src/'))).toContainEqual({
      pathText: 'src/report.awk',
      line: 3,
      column: null
    })
  })
})
