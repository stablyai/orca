import { describe, expect, it } from 'vitest'
import { botGroupAudience, botGroupReplyMentions } from './bot-group-mentions'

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
    ['@Sage님, 확인 부탁드립니다', ['sage']],
    ['이건 @리뷰어가 맡아줘', ['reviewer']],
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

  it.each(['@Sage봇(리뷰)', '@Sage봇「리뷰」', '@Sage봇-리뷰', '@Sage봇/리뷰'])(
    'never sends %s to the shorter member Sage',
    (text) => {
      expect(() => botGroupAudience(text, room, bots)).toThrow()
      expect(botGroupReplyMentions(text, room, bots, 'reviewer').map(({ id }) => id)).toEqual([
        'sage-bot'
      ])
    }
  )

  it('still reads a name run into more Latin letters as someone else', () => {
    expect(botGroupAudience('회의록은 @Sagebrush에게 물어봐', room, bots)).toEqual([])
    expect(botGroupReplyMentions('@Sagebrush에게 넘깁니다', room, bots, 'reviewer')).toEqual([])
  })
})
