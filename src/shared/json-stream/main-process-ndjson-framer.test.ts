import { describe, expect, it } from 'vitest'
import {
  createIncrementalNdjsonFramer,
  type NdjsonRejectedRecord
} from './main-process-ndjson-framer'

describe('createIncrementalNdjsonFramer', () => {
  it('reads the record behind terminal escapes a Command printed, and still rejects other text', () => {
    const records: unknown[] = []
    const rejected: NdjsonRejectedRecord[] = []
    const framer = createIncrementalNdjsonFramer(
      (record) => records.push(record),
      (rejection) => rejected.push(rejection)
    )

    // A shell function colors the terminal tab and titles it, then starts the agent, whose first reply ends that line.
    framer.feed('\u001b]6;1;bg;red;brightness;13\u0007\u001b]0;proj {dev}\u0007')
    framer.feed('{"id":1,"result":{}}\n\u001b[0mnot json\n')

    expect(records).toEqual([{ id: 1, result: {} }])
    expect(rejected).toEqual([
      expect.objectContaining({ kind: 'invalid-json', line: '\u001b[0mnot json' })
    ])
  })
})
