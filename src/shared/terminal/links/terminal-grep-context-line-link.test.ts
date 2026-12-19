import { describe, expect, it } from 'vitest'
import { allReadings } from './terminal-file-link-readings.test-support'

describe('terminal grep context lines', () => {
  it('offers the context line for a grep -nH -B1 result without a directory', () => {
    expect(allReadings('app.ts-1-const port = 3000')).toContainEqual({
      pathText: 'app.ts',
      line: 1,
      column: null,
      startIndex: 0,
      endIndex: 8,
      displayText: 'app.ts-1'
    })
  })
})
