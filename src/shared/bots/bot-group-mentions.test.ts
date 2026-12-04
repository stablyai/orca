import { describe, expect, it } from 'vitest'
import { botFailure, botFailureEnglish } from './bot-failure-copy'
import { botGroupAudience, botGroupReplyMentions } from './bot-group-mentions'

const unavailable = botFailureEnglish(botFailure('groupMentionUnavailable'))

const bots = [
  { id: 'sage', name: 'Sage' },
  { id: 'sage-bot', name: 'Sage봇' },
  { id: 'reviewer', name: '리뷰어' }
]
const room = {
  members: bots.map((bot) => ({ botId: bot.id, sessionId: `session-${bot.id}` })),
  replyMode: { kind: 'mentions' as const }
}

describe('a member @Name followed by Korean, Japanese or Chinese text', () => {
  it.each([
    ['@Sage에게 이 PR 리뷰 부탁해', ['sage']],
    ['@Sage봇에게 넘겨줘', ['sage-bot']],
    ['@Sageさん、お願いします', ['sage']],
    ['@Sage，看一下这个改动', ['sage']],
    ['@Sage：@리뷰어님과 같이 봐줘', ['sage', 'reviewer']]
  ])('addresses the member a person names in %s', (text, ids) => {
    expect(botGroupAudience(text, room, bots)).toEqual(ids)
  })

  it.each([
    ['@Sage에게 넘기겠습니다.', ['sage']],
    ['검토는 @리뷰어님께 부탁드립니다.', ['reviewer']]
  ])('hands a member reply off to the member named in %s', (reply, ids) => {
    expect(botGroupReplyMentions(reply, room, bots, 'sage-bot').map(({ id }) => id)).toEqual(ids)
  })

  it('never falls back to the shorter member Sage when @Sage봇 is spelled', () => {
    const text = '@Sage봇(리뷰)'
    expect(() => botGroupAudience(text, room, bots)).toThrow(unavailable)
    expect(botGroupReplyMentions(text, room, bots, 'reviewer').map(({ id }) => id)).toEqual([
      'sage-bot'
    ])
  })

  it('never ends the shorter member Sage at a full-width comma inside the spelled name Sage，봇', () => {
    const named = [...bots, { id: 'sage-comma', name: 'Sage，봇' }]
    const namedRoom = {
      members: named.map((bot) => ({ botId: bot.id, sessionId: `session-${bot.id}` })),
      replyMode: { kind: 'mentions' as const }
    }
    expect(() => botGroupAudience('@Sage，봇x 확인해줘', namedRoom, named)).toThrow(unavailable)
    expect(botGroupAudience('@Sage，봇 확인해줘', namedRoom, named)).toEqual(['sage-comma'])
    expect(botGroupAudience('@Sage，看一下', namedRoom, named)).toEqual(['sage'])
  })

  it('does not broadcast @everyone glued to text that spells a longer member name', () => {
    const helpers = [...bots, { id: 'everyone-bot', name: 'Everyone봇' }]
    const helperRoom = {
      members: helpers.map((bot) => ({ botId: bot.id, sessionId: `session-${bot.id}` })),
      replyMode: { kind: 'mentions' as const }
    }
    expect(() => botGroupAudience('@Everyone봇x 확인해줘', helperRoom, helpers)).toThrow(
      unavailable
    )
    expect(botGroupAudience('@everyone에게 공지합니다', room, bots)).toEqual([
      'sage',
      'sage-bot',
      'reviewer'
    ])
  })

  it('still reads a name run into more Latin letters as someone else', () => {
    expect(botGroupAudience('회의록은 @Sagebrush에게 물어봐', room, bots)).toEqual([])
    expect(botGroupReplyMentions('@Sagebrush에게 넘깁니다', room, bots, 'reviewer')).toEqual([])
  })
})
