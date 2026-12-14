import { describe, expect, it } from 'vitest'
import {
  extractHiddenStartupRendererQueryData,
  extractSixelReadQueries
} from './terminal-reply-query-extraction'
import { extractOnlyTerminalQueryReplies, isTerminalQueryReply } from './terminal-query-reply'

describe('SIXEL query salvage', () => {
  const geometryQuery = '\x1b[?2;1;0S'
  const paletteQuery = '\x1b[?1;1;0;0S'

  it('keeps read queries whole within the byte budget', () => {
    const data = `text\x1b[?1;3;16S\x1b[?1;2S${geometryQuery}${paletteQuery}`
    expect(extractSixelReadQueries(data, geometryQuery.length + 1)).toBe(geometryQuery)
    expect(extractHiddenStartupRendererQueryData(data, '').statelessQueryData).toBe(
      geometryQuery + paletteQuery
    )
  })

  it('classifies only complete SIXEL reports as replies', () => {
    const geometryReply = '\x1b[?2;0;1048;608S'
    const paletteReply = '\x1b[?1;0;4096S'
    expect(extractOnlyTerminalQueryReplies(geometryReply + paletteReply)).toEqual([
      geometryReply,
      paletteReply
    ])
    expect(isTerminalQueryReply(geometryQuery)).toBe(false)
    expect(isTerminalQueryReply(`${paletteReply}x`)).toBe(false)
    expect(isTerminalQueryReply('\x1b[1;2S')).toBe(false)
  })
})
