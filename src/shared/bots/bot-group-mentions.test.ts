import { describe, expect, it } from 'vitest'
import { formatNativeChatFileReference } from '../native-chat/input/composer/agent-image-paste'
import {
  botGroupAudience,
  botGroupDraftAudience,
  botGroupQuotedReplyDraft,
  botGroupReplyDraft,
  botGroupReplyMentions
} from './bot-group-mentions'
import { BotGroupSend } from './bot-group-command-schemas'
import { botGroupPostReach } from './bot-group-post-reach'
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
  expect(botGroupAudience(text, group, bots)).toEqual([addressed ? 'bot-alice' : 'bot-bob'])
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

it.each([
  ['thanks~~~ @Alice can you check?', 'bot-alice'],
  ['안녕~~~ @Alice 확인해줘', 'bot-alice'],
  ['~~~\n@Alice\n~~~\nplease check', 'bot-bob'],
  ['  ~~~ts\n@Alice\n  ~~~\nplease check', 'bot-bob'],
  ['1. - ~~~\n@Alice\n~~~\nplease check', 'bot-bob'],
  ['~~~\n@Alice', 'bot-bob'],
  ['~~~ nice ~~~ @Alice', 'bot-alice'],
  ['note~~~\n~~~~~\n~~~\n@Alice\n~~~~~\n@Bob', 'bot-bob'],
  ['note~~~\n~~~\nfoo ~~~ bar\n@Alice\n~~~\n@Bob', 'bot-bob']
])('only a line-leading ~~~ hides a mention: %j reaches %s', (text, reached) => {
  expect(botGroupAudience(text, group, bots)).toEqual([reached])
})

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

it('keeps a header reply addressed to the shorter name without losing extra mentions', () => {
  const roster = [
    { id: 'bot-alice', name: 'Code' },
    { id: 'bot-bob', name: 'Code Review' }
  ]
  const reply = botGroupReplyDraft('bot-alice', 'review this patch', group, roster)
  expect(botGroupAudience(reply, group, roster)).toEqual(['bot-alice'])
  expect(reply).toBe('@Code, review this patch')
  const typedLater = `${botGroupReplyDraft('bot-alice', '', group, roster)}review this patch`
  expect(botGroupAudience(typedLater, group, roster)).toEqual(['bot-alice'])
  const remoteMembers = [{ environmentId: 'host', botId: 'other', name: 'Code,' }]
  const room = { ...group, remoteMembers }
  const collision = botGroupReplyDraft('bot-alice', 'review this patch', room, roster)
  expect(botGroupAudience(collision, room, roster)).toEqual(['bot-alice'])
  const extra = botGroupReplyDraft('bot-alice', 'ask @Code Review', group, roster)
  expect(extra).toBe('@Code, ask @Code Review')
  expect(botGroupAudience(extra, group, roster)).toEqual(['bot-alice', 'bot-bob'])
})

it.each([
  '- - item\n\n      @Bob check\n\n        @everyone',
  '- [x] # Heading\n      @Bob check',
  '- \n      @everyone\n\n@Bob check',
  '    @everyone\n@Bob check',
  '\u00a0\n\n    @everyone\n\n@Bob check',
  '=\n    @Bob check',
  'Intro\n==\n    @everyone\n@Bob check',
  '- # Heading\n      @everyone\n\n@Bob check',
  'Intro\n    - @Bob check',
  'Intro\n    # @Bob check',
  '````\n```\n@everyone\n````\n@Bob check',
  '~~~\n~~~ text\n@everyone\n~~~~\n@Bob check',
  '```\nx ```\n@everyone\n    ```\n@everyone\n```\n@Bob check',
  'Example:\n\n    @everyone here\n    @Alice too\n\n@Bob check',
  'Example:\r\n\r\n\t@everyone\r\n@Bob check',
  '- Review\n\n    @Bob check\n\n      @everyone',
  '\r    @everyone\r@Bob check',
  'Intro\n\u00a0\n    @Bob check\n\n    @everyone',
  '- Review\nlazy continuation\n\n    @Bob check\n\n      @everyone',
  '-     [x] @everyone\n\n@Bob check',
  'Intro\n2. example\n\n    @everyone\n\n@Bob check',
  '1. a\n10. b\n\n       @Bob check\n\n        @everyone',
  '# Title\n    @everyone\n@Bob check',
  '---\n    @everyone\n@Bob check',
  '```\nx\n```\n    @everyone\n@Bob check',
  '~~~\nx\n~~~\n    @everyone\n@Bob check'
])('ignores indented code in the draft and sent audience: %s', (text) => {
  const room = { ...group, replyMode: { kind: 'all' as const } }
  const input = {
    groupId: 'room',
    revision: 1,
    messageId: '00000000-0000-4000-8000-000000000001',
    text
  }
  expect(BotGroupSend.parse(input).text).toBe(text.trim())
  const sent = BotGroupSend.parse({ ...input, indentedCode: true })
  expect(botGroupPostReach(sent.text, 0, room, bots).audience).toEqual(['bot-bob'])
  expect(botGroupDraftAudience(text, room, bots)).toEqual({ ids: ['bot-bob'], addressed: true })
})

it('keeps a leading example separate from the quoted recipient', () => {
  const draft = botGroupQuotedReplyDraft('bot-alice', '    @Bob check', group, bots)
  expect(draft).toBe('@Alice\n\n    @Bob check')
  expect(botGroupAudience(draft ?? '', group, bots)).toEqual(['bot-alice'])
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

  it('addresses the quoted member past a longer name, and refuses a name two members share', () => {
    const roomBots = [...bots, { id: 'bot-alice-bot', name: 'Alice Bot' }]
    const room = {
      ...group,
      members: [...group.members, { botId: 'bot-alice-bot', sessionId: 'session-alice-bot' }]
    }
    const reply = '@Alice, Bot, are you there?'
    expect(botGroupQuotedReplyDraft('bot-alice', 'Bot, are you there?', room, roomBots)).toBe(reply)
    expect(botGroupAudience(reply, room, roomBots)).toEqual(['bot-alice'])
    const sharedName = [...bots, { id: 'bot-alice-bot', name: 'Alice' }]
    expect(botGroupQuotedReplyDraft('bot-alice', 'why?', room, sharedName)).toBe(null)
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
      return botGroupAudience(text, room, roster).sort()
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
