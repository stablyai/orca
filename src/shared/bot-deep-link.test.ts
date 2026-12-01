import { describe, expect, it } from 'vitest'
import { formatBotDeepLink, parseBotDeepLink } from './bot-deep-link'

describe('parseBotDeepLink', () => {
  it('parses bare bot links with optional whitespace, uppercase scheme, and trailing slash', () => {
    expect(parseBotDeepLink('orca://bot/bot-1')).toEqual({ botId: 'bot-1' })
    expect(parseBotDeepLink('  ORCA://bot/bot_1/  ')).toEqual({ botId: 'bot_1' })
  })

  it('parses native session links without conversation=', () => {
    expect(parseBotDeepLink('orca://bot/bot-1?session=sess-1')).toEqual({
      botId: 'bot-1',
      sessionId: 'sess-1'
    })
    expect(parseBotDeepLink('  orca://bot/bot_1/?session=sess_2  ')).toEqual({
      botId: 'bot_1',
      sessionId: 'sess_2'
    })
  })

  it('preserves existing conversation, session, and item forms', () => {
    expect(parseBotDeepLink('orca://bot/bot-1?conversation=slack:C123/T456')).toEqual({
      botId: 'bot-1',
      conversation: { source: 'slack', externalId: 'C123/T456' }
    })
    expect(
      parseBotDeepLink('orca://bot/bot-1?conversation=github:owner%2Frepo%231&session=sess-1')
    ).toEqual({
      botId: 'bot-1',
      conversation: { source: 'github', externalId: 'owner/repo#1' },
      sessionId: 'sess-1'
    })
    expect(
      parseBotDeepLink('orca://bot/bot-1?conversation=linear:LIN-42&session=sess-1&item=item-9')
    ).toEqual({
      botId: 'bot-1',
      conversation: { source: 'linear', externalId: 'LIN-42' },
      sessionId: 'sess-1',
      itemId: 'item-9'
    })
  })

  it('preserves forward compatibility with unknown query params', () => {
    expect(parseBotDeepLink('orca://bot/bot-1?botItem=uid-1')).toEqual({ botId: 'bot-1' })
    expect(parseBotDeepLink('orca://bot/bot-1?botItem=uid-1&session=sess-1')).toEqual({
      botId: 'bot-1',
      sessionId: 'sess-1'
    })
  })

  it('rejects empty, malformed, oversized, and duplicate session parameters', () => {
    expect(parseBotDeepLink('orca://bot/bot-1?session=')).toBeNull()
    expect(parseBotDeepLink('orca://bot/bot-1?session=%20')).toBeNull()
    expect(parseBotDeepLink('orca://bot/bot-1?session=../other')).toBeNull()
    expect(parseBotDeepLink('orca://bot/bot-1?session=a/b')).toBeNull()
    expect(parseBotDeepLink('orca://bot/bot-1?session=orca_session_id:abc')).toBeNull()
    expect(parseBotDeepLink(`orca://bot/bot-1?session=${'a'.repeat(129)}`)).toBeNull()
    expect(parseBotDeepLink('orca://bot/bot-1?session=sess-1&session=sess-2')).toBeNull()
  })

  it('rejects misplaced item parameters, access-request path, and malformed URLs', () => {
    expect(parseBotDeepLink('orca://bot/bot-1?item=item-1')).toBeNull()
    expect(parseBotDeepLink('orca://bot/bot-1?session=sess-1&item=item-1')).toBeNull()
    expect(parseBotDeepLink('orca://bot/bot-1?conversation=slack:C1&item=item-1')).toBeNull()
    expect(parseBotDeepLink('orca://bot/access-request?session=sess-1')).toBeNull()
    expect(parseBotDeepLink('orca://bot/bot-1/extra?session=sess-1')).toBeNull()
    expect(parseBotDeepLink('https://bot/bot-1?session=sess-1')).toBeNull()
    expect(parseBotDeepLink('orca://other/bot-1?session=sess-1')).toBeNull()
    expect(parseBotDeepLink('orca://bot/bot-1?conversation=')).toBeNull()
    expect(parseBotDeepLink('orca://bot/bot-1?conversation=unknown:123')).toBeNull()
  })

  it('round-trips bare, native session, and conversation deep links through formatBotDeepLink', () => {
    expect(formatBotDeepLink({ botId: 'bot-1' })).toBe('orca://bot/bot-1')
    expect(parseBotDeepLink('orca://bot/bot-1')).toEqual({ botId: 'bot-1' })

    expect(formatBotDeepLink({ botId: 'bot-1', sessionId: 'sess-1' })).toBe(
      'orca://bot/bot-1?session=sess-1'
    )
    expect(parseBotDeepLink('orca://bot/bot-1?session=sess-1')).toEqual({
      botId: 'bot-1',
      sessionId: 'sess-1'
    })

    const formattedThread = formatBotDeepLink({
      botId: 'bot-1',
      conversation: { source: 'slack', externalId: 'C1/1700.1' }
    })
    expect(formattedThread).toBe('orca://bot/bot-1?conversation=slack%3AC1%2F1700.1')
    expect(parseBotDeepLink(formattedThread)).toEqual({
      botId: 'bot-1',
      conversation: { source: 'slack', externalId: 'C1/1700.1' }
    })

    const formattedItem = formatBotDeepLink({
      botId: 'bot-1',
      conversation: { source: 'github', externalId: 'org/repo#12' },
      sessionId: 'sess-1',
      itemId: 'item-1'
    })
    expect(formattedItem).toBe(
      'orca://bot/bot-1?conversation=github%3Aorg%2Frepo%2312&session=sess-1&item=item-1'
    )
    expect(parseBotDeepLink(formattedItem)).toEqual({
      botId: 'bot-1',
      conversation: { source: 'github', externalId: 'org/repo#12' },
      sessionId: 'sess-1',
      itemId: 'item-1'
    })
  })
})
