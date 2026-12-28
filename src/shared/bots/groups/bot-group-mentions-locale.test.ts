import { afterEach, describe, expect, it, vi } from 'vitest'
import { botGroupAudience } from './bot-group-mentions'

const bots = [{ id: 'bot-issue', name: 'IssueBot' }]
const group = { members: [{ botId: 'bot-issue', sessionId: 's' }], replyMode: { kind: 'all' } }

describe('bot group audience', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('recognizes a lowercase mention of a bot with capital I under a Turkish host locale', () => {
    const lower = String.prototype.toLocaleLowerCase
    vi.spyOn(String.prototype, 'toLocaleLowerCase').mockImplementation(function (
      this: string,
      locales?: string | string[]
    ) {
      return lower.call(this, locales ?? 'tr-TR')
    })

    expect('IssueBot'.toLocaleLowerCase()).toBe('ıssuebot')
    expect(botGroupAudience('@issuebot check', group, bots)).toEqual(['bot-issue'])
  })
})
