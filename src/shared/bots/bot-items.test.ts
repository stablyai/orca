import { describe, expect, it } from 'vitest'
import { botItemPrRefOfUrl, botItemPrUrl, parseBotItemPrRef } from './bot-items'

describe('bot item PR refs', () => {
  it('reads an ordinary PR ref and builds its URL', () => {
    expect(parseBotItemPrRef('stablyai/orca#62659')).toEqual({
      repo: 'stablyai/orca',
      number: 62659
    })
    expect(botItemPrUrl('stablyai/orca#62659')).toBe('https://github.com/stablyai/orca/pull/62659')
  })

  it('rejects 0 and numbers past the safe integer range, as GitHub numbers PRs from 1', () => {
    expect(parseBotItemPrRef('stablyai/orca#0')).toBeNull()
    expect(parseBotItemPrRef('stablyai/orca#99999999999999999999')).toBeNull()
    expect(botItemPrUrl('stablyai/orca#0')).toBeNull()
  })

  it('does not read a /pull/0 URL as a PR link', () => {
    expect(botItemPrRefOfUrl('https://github.com/stablyai/orca/pull/0')).toBeNull()
    expect(botItemPrRefOfUrl('https://github.com/stablyai/orca/pull/62659/files')).toBe(
      'stablyai/orca#62659'
    )
  })
})
