import { describe, expect, it } from 'vitest'
import { attachmentTextSegments } from './attachment-text-segments'

describe('attachmentTextSegments', () => {
  it('keeps the newline of a full 256-column line on its row', () => {
    const full = 'a'.repeat(256)
    expect(attachmentTextSegments(`${full}\n${'b'.repeat(257)}`)).toEqual([
      `${full}\n`,
      'b'.repeat(256),
      'b'
    ])
  })
})
