import { describe, expect, it } from 'vitest'
import { formatBotGroupDeepLink, parseBotDeepLink, parseBotGroupDeepLink } from './bot-deep-link'

describe('a link to a bot group', () => {
  it('round-trips the group and its thread, and is never read as a bot link', () => {
    const link = parseBotGroupDeepLink(
      'orca://bot-group/6f1c2d3e-0000-4000-8000-000000000001?thread=bot-group-thread-7a8b'
    )
    expect(link).toEqual({
      groupId: '6f1c2d3e-0000-4000-8000-000000000001',
      threadId: 'bot-group-thread-7a8b'
    })
    expect(parseBotGroupDeepLink(formatBotGroupDeepLink(link!))).toEqual(link)
    expect(parseBotGroupDeepLink(formatBotGroupDeepLink({ groupId: 'g1' }))).toEqual({
      groupId: 'g1'
    })
    expect(parseBotDeepLink(formatBotGroupDeepLink(link!))).toBeNull()
  })

  it('refuses ids that are not plain tokens', () => {
    for (const value of [
      'orca://bot-group/',
      'orca://bot-group/a/b',
      'orca://bot-group/a%2Fb',
      'orca://bot-group/g1?thread=',
      'orca://bot-group/g1?thread=..%2Fx',
      'orca://bot/g1'
    ]) {
      expect(parseBotGroupDeepLink(value)).toBeNull()
    }
  })
})
