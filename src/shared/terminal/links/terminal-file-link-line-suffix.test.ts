import { describe, expect, it } from 'vitest'
import { readingsAt } from './terminal-file-link-readings.test-support'

describe('terminal file-link line suffix', () => {
  it('keeps the error line in a Python py_compile diagnostic', () => {
    const text = 'Sorry: IndentationError: unexpected indent (app.py, line 2)'
    expect(readingsAt(text, text.indexOf('app.py'))).toEqual([
      { pathText: 'app.py', line: 2, column: null }
    ])
  })
})
