import { describe, expect, it } from 'vitest'
import { blankMarkdown } from '../markdown/blank-markdown'
import { formatNativeChatFileReference } from '../native-chat/input/composer/agent-image-paste'
import {
  botGroupAudience,
  botGroupDraftAudience,
  botGroupQuotedReplyDraft,
  botGroupReplyDraft,
  botGroupReplyMentions
} from './bot-group-mentions'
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
  ['@Alice see example.org/@everyone', true],
  ['https://x.org/?q="a"&to=@Alice', false],
  ['Review https://x.org/?to=@everyone, owner=@Alice please', true]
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

it('leaves indented code out of a draft and of its trimmed send', () => {
  const room = { ...group, replyMode: { kind: 'all' as const } }
  const both = ['bot-alice', 'bot-bob']
  const chip = '[Image](orca-image:map) '
  const reached: [draft: string, ids: string[]][] = [
    ['Example:\n\n    @everyone here\n    @Alice too\n\n@Bob check', ['bot-bob']],
    ['Example:\r\n\r\n\t@everyone\r\n@Bob check', ['bot-bob']],
    ['# Title\n    @everyone\n@Bob check', ['bot-bob']],
    ['```\nx\n```\n    @everyone\n@Bob check', ['bot-bob']],
    ['Intro\n    @Bob check', ['bot-bob']],
    ['- Review\n\n    @Bob check', ['bot-bob']],
    ['See:\n    ```js\n    a\n\n    @Alice\n    ```\n@Bob check', ['bot-bob']],
    // The send trims these first spaces, so the room shows these words as prose.
    ['    @everyone\n\n@Bob check', both],
    ['    @Alice\n    @Bob', both],
    [`Compare\n\n${chip.repeat(4)}@Bob check`, ['bot-bob']]
  ]
  for (const [draft, ids] of reached) {
    const sent = draft.trim().replaceAll(chip, '[Image #1] ')
    expect(botGroupDraftAudience(draft, room, bots), draft).toEqual({ ids, addressed: true })
    expect(botGroupPostReach(sent, 1, room, bots).audience, draft).toEqual(ids)
  }
  // A quoted reply is sent below its quote, which the draft's preview never sees.
  expect(botGroupDraftAudience('    @Bob look', room, bots)).toEqual({
    ids: ['bot-bob'],
    addressed: true
  })
  for (const sent of [
    '> Replying to the earlier message from Alice:\n> hi\n\n    @Bob look',
    '> Replying to my earlier message:\n> hi\n\nSee:\n\n    @everyone\n\n@Bob check'
  ]) {
    expect(botGroupPostReach(sent, 0, room, bots).audience, sent).toEqual(['bot-bob'])
  }
  // A reply's blanked code leaves spaces that are no indent.
  expect(botGroupReplyMentions('Done.\n\n     @Alice check', group, bots, 'bot-bob')).toEqual([
    { id: 'bot-alice', start: 12 }
  ])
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

it('reads a double-backtick span as code and names beside it as mentions', async () => {
  const room = { ...group, replyMode: { kind: 'all' as const } }
  const reached = {
    'Heads up ``@everyone`` x, @Bob y': ['bot-bob'],
    'Ask @Bob about ``run `git status` with @Alice please``': ['bot-bob'],
    '`x ``y` @Alice `` @Bob': ['bot-alice', 'bot-bob'],
    '@"/a ``b/x.txt" @Alice see ``y``': ['bot-alice']
  }
  for (const [text, ids] of Object.entries(reached)) {
    expect(botGroupAudience(text, room, bots), text).toEqual(ids)
    expect(botGroupDraftAudience(text, room, bots), text).toEqual({ ids, addressed: true })
  }
  const reply = await blankMarkdown('`x` @Alice please check')
  expect(botGroupReplyMentions(reply, room, bots, 'bot-bob')).toEqual([
    { id: 'bot-alice', start: 4 }
  ])
})

it.each([
  '````\nrun this:\n```\n@everyone hi\n````\n@Alice over to you',
  '````md\n```js\ncode\n```\n@everyone takes this\n````\n@Alice over to you',
  '````\n```\n@everyone\n`````\n@Alice over to you',
  '@Alice\r````\r@everyone\r`x`\r`````',
  '- item\n    ````\n    ```\n    @everyone\n    ````\n@Alice check',
  'See ```one\n@everyone\nend``` and @Alice check',
  'See ```one\n2. @everyone\nend``` and @Alice check',
  'See ```one\n* \n@everyone\nend``` and @Alice check',
  'See ```one\n01. @everyone\nend``` and @Alice check',
  '@Alice\n2. ```one\n@everyone\nend``` and check',
  '- item\n\n      ````\n  @Alice check',
  '- item\n\n      ````\n  @Alice check\n\n    ````\n    @everyone\n    ````',
  'See ````one ``` @everyone ``` two```` and ```@everyone``` then @Alice check'
])('ignores mentions inside backtick fences and spans: %j', (text) => {
  const room = { ...group, replyMode: { kind: 'all' as const } }
  expect(botGroupAudience(text, room, bots)).toEqual(['bot-alice'])
  expect(botGroupDraftAudience(text, room, bots)).toEqual({ ids: ['bot-alice'], addressed: true })
})

it.each(['See ```one\n2. ```\n@Alice check'])(
  'keeps mentions after an inline span closed on a later numbered line: %j',
  (text) => {
    const room = { ...group, replyMode: { kind: 'all' as const } }
    expect(botGroupAudience(text, room, bots)).toEqual(['bot-alice'])
    expect(botGroupDraftAudience(text, room, bots)).toEqual({ ids: ['bot-alice'], addressed: true })
  }
)

it.each(['- item\n      @Bob check\n\n```x``` @Alice check'])(
  'preserves mentions in indented list paragraph continuations: %j',
  (text) => {
    const ids = ['bot-bob', 'bot-alice']
    const room = { ...group, replyMode: { kind: 'all' as const } }
    expect(botGroupAudience(text, room, bots)).toEqual(ids)
    expect(botGroupDraftAudience(text, room, bots)).toEqual({ ids, addressed: true })
  }
)

it.each(['@Alice\n\n    ````\n    ```\n\n@Bob check', '@Alice\n- ````\n  ```\n@Bob check'])(
  'keeps mentions after indented code and outdented list fences: %j',
  (text) => {
    const ids = ['bot-alice', 'bot-bob']
    expect(botGroupAudience(text, group, bots)).toEqual(ids)
    expect(botGroupDraftAudience(text, group, bots)).toEqual({ ids, addressed: true })
  }
)

describe('botGroupQuotedReplyDraft', () => {
  it('leaves a draft that mentions someone as typed', () => {
    expect(botGroupQuotedReplyDraft('bot-alice', '@Bob take this one', group, bots)).toBe(
      '@Bob take this one'
    )
  })

  it('addresses an unaddressed draft to the quoted member', () => {
    expect(botGroupQuotedReplyDraft('bot-alice', 'why?', group, bots)).toBe('@Alice why?')
  })

  it('keeps a draft that opens with a heading, fence or quote reaching only the quoted member', () => {
    for (const [draft, reply] of [
      ['# Title\n    @Bob x', '@Alice\n\n# Title\n    @Bob x'],
      ['    # T\n    @everyone', '@Alice\n\n# T\n    @everyone'],
      ['```\nx\n```\n\n    @everyone', '@Alice\n\n```\nx\n```\n\n    @everyone'],
      ['> ask @Bob', '@Alice\n\n> ask @Bob']
    ]) {
      expect(botGroupQuotedReplyDraft('bot-alice', draft, group, bots)).toBe(reply)
      expect(botGroupPostReach(reply, 0, group, bots).audience).toEqual(['bot-alice'])
    }
  })

  it('sends a draft whose mention continues the quote it opens with as typed', () => {
    const draft = '> q\n    # T\n    @Bob'
    expect(botGroupQuotedReplyDraft('bot-alice', draft, group, bots)).toBe(draft)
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
