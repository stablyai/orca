import { describe, expect, it } from 'vitest'
import { botGroupAudience, botGroupDraftAudience } from './bot-group-mentions'
import type { BotGroup } from './bot-group-record-schema'

const bots = [
  { id: 'release', name: 'Release Bot', paused: false },
  { id: 'test', name: 'Test Bot', paused: false },
  { id: 'triage', name: 'Triage Bot', paused: false }
]
const room = {
  members: bots.map(({ id }) => ({ botId: id, sessionId: `session-${id}` })),
  replyMode: { kind: 'mentions' },
  responsibility: {
    topics: [
      { botId: 'release', text: 'release, deploy' },
      { botId: 'test', text: 'test, CI failure' }
    ],
    fallbackBotId: 'triage'
  }
} satisfies Pick<BotGroup, 'members' | 'replyMode' | 'responsibility'>

describe('group reply routing', () => {
  it.each([
    ['Is the RELEASE ready?', ['release']],
    ['Can you check the CI failure?', ['test']],
    ['Can you test the release?', ['triage']],
    ['Can you check this?', ['triage']],
    ['This says `release`. Can you test it?', ['test']],
    ['Can you check the latest deployable build?', ['triage']]
  ])('routes %j to a single owner', (text, ids) => {
    expect(botGroupAudience(text, room, bots)).toEqual({ ids, responsibilityRouted: true })
    expect(botGroupDraftAudience(text, room, bots)).toEqual({ ids, addressed: false })
  })

  it('uses one available fallback or requires a mention when a match is unavailable', () => {
    const releasePaused = bots.map((bot) => ({ ...bot, paused: bot.id === 'release' }))
    expect(botGroupAudience('Test the release', room, releasePaused).ids).toEqual(['test'])
    const paused = bots.map((bot) => ({ ...bot, paused: bot.id !== 'triage' }))
    expect(botGroupAudience('Is the release ready?', room, paused).ids).toEqual(['triage'])
    const noFallback = { ...room, responsibility: { topics: room.responsibility.topics } }
    expect(() => botGroupAudience('Test the release', noFallback, bots)).toThrow()
    expect(() => botGroupAudience('Is the release ready?', noFallback, paused)).toThrow()
    expect(() => botGroupAudience('Check this', room, bots.slice(0, 2))).toThrow()
    expect(botGroupDraftAudience('Test the release', noFallback, bots)).toMatchObject({
      ids: [],
      needsMention: true
    })
  })

  it.each([
    ['@Test Bot is the release ready?', ['test']],
    ['@Release Bot @Test Bot compare notes', ['release', 'test']],
    ['@everyone compare notes', ['release', 'test', 'triage']]
  ])('honors explicit addressing for %j', (text, ids) => {
    expect(botGroupAudience(text, room, bots)).toEqual({ ids })
  })

  it.each([
    [{ kind: 'all' }, ['release', 'test', 'triage']],
    [{ kind: 'bot', botId: 'test' }, ['test']],
    [{ kind: 'mentions' }, []]
  ] as const)('honors saved %j replies', (replyMode, ids) => {
    expect(
      botGroupAudience('Can you check the release?', { members: room.members, replyMode }, bots)
    ).toEqual({ ids })
  })
})
