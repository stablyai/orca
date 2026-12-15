import { describe, expect, it } from 'vitest'
import { formatNativeChatFileReference } from '../native-chat/input/composer/agent-image-paste'
import { botFailure, botFailureEnglish } from './bot-failure-copy'
import {
  botGroupAudience,
  botGroupQuotedReplyDraft,
  botGroupReplyMentions
} from './bot-group-mentions'
import type { BotGroup } from './bot-group-schema'

const unavailable = botFailureEnglish(botFailure('groupMentionUnavailable'))

const bots = [
  { id: 'bot-alice', name: 'Alice' },
  { id: 'bot-bob', name: 'Bob' }
]
const group: Pick<BotGroup, 'members' | 'replyMode'> = {
  members: [
    { botId: 'bot-alice', sessionId: 'session-alice' },
    { botId: 'bot-bob', sessionId: 'session-bob' }
  ],
  replyMode: { kind: 'bot', botId: 'bot-bob' }
}

describe('file references beside quoted prose', () => {
  it.each([
    ['Check `@/src/app.ts` and ask @Alice to run `pnpm test`'],
    ['Look at "@/etc/hosts" and ask @Alice to check "status"'],
    ['Look at “@~/notes.md” and ask @Alice to check “status”'],
    ['Open @/a.ts` and ask @Alice to run `pnpm test`']
  ])('still addresses the member named between them: %s', (text) => {
    expect(botGroupAudience(text, group, bots)).toEqual(['bot-alice'])
  })

  it.each(['/a/@Alice', '/a b/@Alice', '/a "b"/@Alice', `/a "b" 'c'/@Alice`, 'C:\\a b\\@Alice'])(
    'keeps the file reference written for %s from addressing anyone',
    (path) => {
      const text = `${formatNativeChatFileReference(path)} \`x\` "y"`
      expect(botGroupAudience(text, group, bots)).toEqual(['bot-bob'])
    }
  )

  it.each(['/a/@Alice/x.png', '/a "b"/@Alice', 'C:\\a b\\@Alice'])(
    'keeps the file reference written for %s masked after a stray quote',
    (path) => {
      const text = `the 5" screen ${formatNativeChatFileReference(path)} more`
      expect(botGroupAudience(text, group, bots)).toEqual(['bot-bob'])
      expect(botGroupReplyMentions(text, group, bots, 'bot-bob')).toEqual([])
    }
  )

  it.each([
    'The 27" monitor flickers. @Alice can you check',
    'Use 2" margins. @Alice compare @"/a b.pdf" and'
  ])('still addresses a member named after a stray quote and before a quoted path: %s', (lead) => {
    const text = `${lead} ${formatNativeChatFileReference('/Users/me/Desktop/Screen Shot 1.png')}`
    expect(botGroupAudience(text, group, bots)).toEqual(['bot-alice'])
    expect(botGroupReplyMentions(text, group, bots, 'bot-bob')).toEqual([
      { id: 'bot-alice', start: text.indexOf('@Alice') }
    ])
  })

  it('hands a reply off to a member named after a quoted path', () => {
    const reply = 'Look at "@/etc/hosts" and ask @Alice to check "status"'
    expect(botGroupReplyMentions(reply, group, bots, 'bot-bob')).toEqual([
      { id: 'bot-alice', start: reply.indexOf('@Alice') }
    ])
  })
})

describe('botGroupQuotedReplyDraft', () => {
  it('leaves a draft that mentions someone as typed', () => {
    expect(botGroupQuotedReplyDraft('bot-alice', '@Bob take this one', group, bots)).toBe(
      '@Bob take this one'
    )
  })

  it('addresses an unaddressed draft to the quoted member', () => {
    expect(botGroupQuotedReplyDraft('bot-alice', 'why?', group, bots)).toBe('@Alice why?')
  })

  it('leaves the draft to the room default once the member has left', () => {
    const departed = { ...group, members: group.members.slice(1) }
    expect(botGroupQuotedReplyDraft('bot-alice', 'why?', departed, bots)).toBe('why?')
    expect(botGroupQuotedReplyDraft('bot-alice', 'why?', group, bots.slice(1))).toBe('why?')
  })

  it('refuses a draft whose start would turn the name into another member', () => {
    const roomBots = [...bots, { id: 'bot-alice-bot', name: 'Alice Bot' }]
    const room = {
      ...group,
      members: [...group.members, { botId: 'bot-alice-bot', sessionId: 'session-alice-bot' }]
    }
    expect(botGroupQuotedReplyDraft('bot-alice', 'Bot, are you there?', room, roomBots)).toBe(null)
    expect(botGroupQuotedReplyDraft('bot-alice', 'are you there?', room, roomBots)).toBe(
      '@Alice are you there?'
    )
  })
})

const cjkBots = [
  { id: 'sage', name: 'Sage' },
  { id: 'sage-bot', name: 'Sage봇' },
  { id: 'reviewer', name: '리뷰어' }
]
const cjkRoom = {
  members: cjkBots.map((bot) => ({ botId: bot.id, sessionId: `session-${bot.id}` })),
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
    expect(botGroupAudience(text, cjkRoom, cjkBots)).toEqual(ids)
  })

  it.each([
    ['@Sage에게 넘기겠습니다.', ['sage']],
    ['검토는 @리뷰어님께 부탁드립니다.', ['reviewer']]
  ])('hands a member reply off to the member named in %s', (reply, ids) => {
    expect(botGroupReplyMentions(reply, cjkRoom, cjkBots, 'sage-bot').map(({ id }) => id)).toEqual(
      ids
    )
  })

  it('never falls back to the shorter member Sage when @Sage봇 is spelled', () => {
    const text = '@Sage봇(리뷰)'
    expect(() => botGroupAudience(text, cjkRoom, cjkBots)).toThrow(unavailable)
    expect(botGroupReplyMentions(text, cjkRoom, cjkBots, 'reviewer').map(({ id }) => id)).toEqual([
      'sage-bot'
    ])
  })

  it('never ends the shorter member Sage at a full-width comma inside the spelled name Sage，봇', () => {
    const named = [...cjkBots, { id: 'sage-comma', name: 'Sage，봇' }]
    const namedRoom = {
      members: named.map((bot) => ({ botId: bot.id, sessionId: `session-${bot.id}` })),
      replyMode: { kind: 'mentions' as const }
    }
    expect(() => botGroupAudience('@Sage，봇x 확인해줘', namedRoom, named)).toThrow(unavailable)
    expect(botGroupReplyMentions('@Sage，봇x 확인해줘', namedRoom, named, 'sage-comma')).toEqual([])
    expect(botGroupAudience('@Sage，봇 확인해줘', namedRoom, named)).toEqual(['sage-comma'])
    expect(botGroupAudience('@Sage，看一下', namedRoom, named)).toEqual(['sage'])
  })

  it('does not broadcast @everyone glued to text that spells a longer member name', () => {
    const helpers = [...cjkBots, { id: 'everyone-bot', name: 'Everyone봇' }]
    const helperRoom = {
      members: helpers.map((bot) => ({ botId: bot.id, sessionId: `session-${bot.id}` })),
      replyMode: { kind: 'mentions' as const }
    }
    expect(() => botGroupAudience('@Everyone봇x 확인해줘', helperRoom, helpers)).toThrow(
      unavailable
    )
    expect(botGroupAudience('@everyone에게 공지합니다', cjkRoom, cjkBots)).toEqual([
      'sage',
      'sage-bot',
      'reviewer'
    ])
  })

  it('still reads a name run into more Latin letters as someone else', () => {
    expect(botGroupAudience('회의록은 @Sagebrush에게 물어봐', cjkRoom, cjkBots)).toEqual([])
    expect(botGroupReplyMentions('@Sagebrush에게 넘깁니다', cjkRoom, cjkBots, 'reviewer')).toEqual(
      []
    )
  })
})
