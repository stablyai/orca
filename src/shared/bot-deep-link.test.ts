import { describe, expect, it } from 'vitest'
import { formatBotInviteDeepLink, parseBotInviteDeepLink } from './bot-deep-link'

describe('bot invite deep link', () => {
  it('parses percent-encoded @ and + emails and normalizes to lowercase', () => {
    expect(parseBotInviteDeepLink('orca://?invite=Sam%2BTag%40Example.COM')).toEqual({
      email: 'sam+tag@example.com'
    })
    expect(parseBotInviteDeepLink('orca:///?invite=Alex%40Example.org')).toEqual({
      email: 'alex@example.org'
    })
  })

  it('rejects host, path, malformed, and unencoded-space inputs', () => {
    for (const invalid of [
      'orca://bot/123?invite=sam@example.com',
      'orca:///foo?invite=sam@example.com',
      'orca://user@?invite=sam@example.com',
      'https://app.orca.dev/?invite=sam@example.com',
      'orca://?invite=not-an-email',
      'orca://?invite=',
      'orca://?other=1',
      'orca://?invite=sam+tag@example.com',
      'orca://?invite=sam%20tag@example.com',
      'not a url'
    ]) {
      expect(parseBotInviteDeepLink(invalid)).toBeNull()
    }
  })

  it('formats with encodeURIComponent and round-trips losslessly', () => {
    const formatted = formatBotInviteDeepLink({ email: ' Sam+Tag@Example.COM ' })
    expect(formatted).toBe('orca://?invite=sam%2Btag%40example.com')
    expect(parseBotInviteDeepLink(formatted)).toEqual({ email: 'sam+tag@example.com' })
  })
})
