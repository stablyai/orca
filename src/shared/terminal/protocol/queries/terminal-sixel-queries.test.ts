import { describe, expect, it } from 'vitest'
import {
  extractHiddenStartupRendererQueryData,
  extractSixelReadQueries
} from './terminal-reply-query-extraction'

describe('SIXEL query salvage', () => {
  const geometryQuery = '\x1b[?2;1;0S'
  const paletteQuery = '\x1b[?1;1;0;0S'

  it('keeps read queries whole within the byte budget', () => {
    const reads = `${geometryQuery}${paletteQuery}\x1b[?1;4S\x1b[?2;4;0S`
    const data = `text\x1b[?1;3;16S\x1b[?1;2S${reads}\x1b[5n`
    expect(extractSixelReadQueries(data, geometryQuery.length + 1)).toBe(geometryQuery)
    expect(extractSixelReadQueries(data, data.length)).toBe(reads)
    expect(extractHiddenStartupRendererQueryData(data, '').statelessQueryData).toBe('\x1b[5n')
  })
})
