import { describe, expect, it } from 'vitest'
import { formatNativeChatFileReference } from '../native-chat/input/composer/agent-image-paste'
import {
  botGroupAudience,
  botGroupDraftAudience,
  botGroupQuotedReplyDraft,
  botGroupReplyMentions
} from './bot-group-mentions'
import { BotFailureError } from './bot-failure-copy'
import type { BotGroup } from './bot-group-schema'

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

it.each([
  ['https://x.org/@Alice', false],
  ['www.example.org?to=@everyone', false],
  ['example.org#@everyone', false],
  ['[profile](https://example.org/@Alice) and @Alice', true],
  ['@Alice see example.org/@everyone', true]
])('%j addresses Alice: %s', (text, addressed) => {
  expect(botGroupAudience(text, group, bots).ids).toEqual([addressed ? 'bot-alice' : 'bot-bob'])
  expect(botGroupReplyMentions(text, group, bots, 'bot-bob')).toEqual(
    addressed ? [{ id: 'bot-alice', start: text.lastIndexOf('@Alice') }] : []
  )
})

it.each(['@Alice/@Bob please check', '@Alice#@Bob'])('%j reads a glued mention', (text) => {
  expect(botGroupReplyMentions(text, group, bots, 'bot-carol')).toEqual([
    { id: 'bot-alice', start: 0 },
    { id: 'bot-bob', start: 7 }
  ])
  expect(() => botGroupAudience(text, group, bots)).toThrow(
    new BotFailureError('groupMentionUnavailable')
  )
})

describe('file references beside quoted prose', () => {
  it.each([
    ['Check `@/src/app.ts` and ask @Alice to run `pnpm test`'],
    ['Look at "@/etc/hosts" and ask @Alice to check "status"'],
    ['Look at “@~/notes.md” and ask @Alice to check “status”'],
    ['Open @/a.ts` and ask @Alice to run `pnpm test`']
  ])('still addresses the member named between them: %s', (text) => {
    expect(botGroupAudience(text, group, bots).ids).toEqual(['bot-alice'])
  })

  it.each(['/a/@Alice', '/a b/@Alice', '/a "b"/@Alice', `/a "b" 'c'/@Alice`, 'C:\\a b\\@Alice'])(
    'keeps the file reference written for %s from addressing anyone',
    (path) => {
      const text = `${formatNativeChatFileReference(path)} \`x\` "y"`
      expect(botGroupAudience(text, group, bots).ids).toEqual(['bot-bob'])
    }
  )

  it.each(['/a/@Alice/x.png', '/a "b"/@Alice', 'C:\\a b\\@Alice'])(
    'keeps the file reference written for %s masked after a stray quote',
    (path) => {
      const text = `the 5" screen ${formatNativeChatFileReference(path)} more`
      expect(botGroupAudience(text, group, bots).ids).toEqual(['bot-bob'])
      expect(botGroupReplyMentions(text, group, bots, 'bot-bob')).toEqual([])
    }
  )

  it.each([
    'The 27" monitor flickers. @Alice can you check',
    'Use 2" margins. @Alice compare @"/a b.pdf" and'
  ])('still addresses a member named after a stray quote and before a quoted path: %s', (lead) => {
    const text = `${lead} ${formatNativeChatFileReference('/Users/me/Desktop/Screen Shot 1.png')}`
    expect(botGroupAudience(text, group, bots).ids).toEqual(['bot-alice'])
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

describe('a member @Name glued to Korean, Japanese or Chinese text', () => {
  const refused = 'groupMentionUnavailable'
  const sendTo = (text: string, roster: { id: string; name: string }[]) => {
    const room = {
      members: roster.map((bot) => ({ botId: bot.id, sessionId: `session-${bot.id}` })),
      replyMode: { kind: 'mentions' as const }
    }
    try {
      return botGroupAudience(text, room, roster).ids.sort()
    } catch (error) {
      if (error instanceof BotFailureError) {
        return error.data.botFailure.code
      }
      throw error
    }
  }
  const replyTo = (text: string, roster: { id: string; name: string }[]) => {
    const room = { members: roster.map((bot) => ({ botId: bot.id, sessionId: bot.id })) }
    return botGroupReplyMentions(text, room, roster, 'speaker').map((mention) => mention.id)
  }

  it.each([
    [['Sage'], '@Sage에게', ['Sage'], ['Sage']],
    [['Sage'], '@Sage님', ['Sage'], ['Sage']],
    [['Sage'], '@Sageさん、', ['Sage'], ['Sage']],
    [['Sage'], '@Sage看一下', ['Sage'], ['Sage']],
    [['Sage'], '@Sage，看一下', ['Sage'], ['Sage']],
    [['Sage'], '@Sage。', ['Sage'], ['Sage']],
    [['Sage', 'Sage봇'], '@Sage봇에게', ['Sage봇'], ['Sage봇']],
    [['Sage', 'sage'], '@Sage에게', 'groupMentionAmbiguous', []],
    [['리뷰어'], '@리뷰어님', ['리뷰어'], ['리뷰어']],
    [['小助手'], '@小助手你好', ['小助手'], ['小助手']],
    [['Sage', 'Bob'], '@everyone에게', ['Bob', 'Sage'], []],
    [['Sage', '리뷰어'], '@Sage：@리뷰어님과', ['Sage', '리뷰어'], ['Sage', '리뷰어']],
    // A shorter name or @everyone never cuts into a longer member's spelling.
    [['Sage', 'Sage봇'], '@Sage봇(리뷰)', refused, ['Sage봇']],
    [['Sage', 'Sage봇'], '@Sage봇「리뷰」', refused, ['Sage봇']],
    [['Sage', 'Sage봇'], '@Sage봇-리뷰', refused, ['Sage봇']],
    [['Sage', 'Sage봇'], '@Sage봇/리뷰', refused, ['Sage봇']],
    [['Sage', 'Sage봇'], '@Sage봇x', refused, []],
    [['Sage', 'Everyone봇'], '@Everyone봇x', refused, []],
    [['Everyone，봇', 'Sage', 'Bob'], '@Everyone，봇x', refused, []],
    [['Sage', 'Sage，봇'], '@Sage，봇x', refused, ['Sage']],
    [['Sage', 'Sage 봇', 'Sage 봇에'], '@Sage 봇에x', ['Sage'], ['Sage']],
    [['Sage', 'Sage 봇'], '@Sage 봇에게', ['Sage 봇'], ['Sage 봇']],
    [['Sage'], '@Sage님 @Nobody님 확인', ['Sage'], ['Sage']],
    [['Sage'], '@Sage ， @Nobody', refused, ['Sage']],
    [['Sage'], '@Sagebrush에게', refused, []],
    [['Sage'], '@Sage(리뷰)', refused, ['Sage']],
    [['Sage'], '@Sage，@Nobody', refused, ['Sage']]
  ])('with members %j, %s sends to %j and hands a reply to %j', (names, text, send, reply) => {
    const members = names.map((name) => ({ id: name, name }))
    for (const roster of [members, members.toReversed()]) {
      expect(sendTo(text, roster)).toEqual(send)
      expect(replyTo(text, roster)).toEqual(reply)
    }
  })
})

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

const roomBots = [
  { id: 'release', name: 'Release Bot', paused: false },
  { id: 'test', name: 'Test Bot', paused: false },
  { id: 'triage', name: 'Triage Bot', paused: false }
]
const room = {
  members: roomBots.map(({ id }) => ({ botId: id, sessionId: `session-${id}` })),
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
    expect(botGroupAudience(text, room, roomBots)).toEqual({ ids, responsibilityRouted: true })
    expect(botGroupDraftAudience(text, room, roomBots)).toEqual({ ids, addressed: false })
  })

  it('uses one available fallback or requires a mention when a match is unavailable', () => {
    const releasePaused = roomBots.map((bot) => ({ ...bot, paused: bot.id === 'release' }))
    expect(botGroupAudience('Test the release', room, releasePaused).ids).toEqual(['test'])
    const paused = roomBots.map((bot) => ({ ...bot, paused: bot.id !== 'triage' }))
    expect(botGroupAudience('Is the release ready?', room, paused).ids).toEqual(['triage'])
    const noFallback = { ...room, responsibility: { topics: room.responsibility.topics } }
    expect(() => botGroupAudience('Test the release', noFallback, roomBots)).toThrow()
    expect(() => botGroupAudience('Is the release ready?', noFallback, paused)).toThrow()
    expect(() => botGroupAudience('Check this', room, roomBots.slice(0, 2))).toThrow()
    expect(botGroupDraftAudience('Test the release', noFallback, roomBots)).toMatchObject({
      ids: [],
      needsMention: true
    })
  })

  it.each([
    ['@Test Bot is the release ready?', ['test']],
    ['@Release Bot @Test Bot compare notes', ['release', 'test']],
    ['@everyone compare notes', ['release', 'test', 'triage']]
  ])('honors explicit addressing for %j', (text, ids) => {
    expect(botGroupAudience(text, room, roomBots)).toEqual({ ids })
  })

  it.each([
    [{ kind: 'all' }, ['release', 'test', 'triage']],
    [{ kind: 'bot', botId: 'test' }, ['test']],
    [{ kind: 'mentions' }, []]
  ] as const)('honors saved %j replies', (replyMode, ids) => {
    expect(
      botGroupAudience('Can you check the release?', { members: room.members, replyMode }, roomBots)
    ).toEqual({ ids })
  })
})
