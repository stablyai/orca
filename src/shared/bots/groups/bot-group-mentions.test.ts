import { describe, expect, it } from 'vitest'
import { blankMarkdown } from '../../markdown/blank-markdown'
import {
  botGroupAudience,
  botGroupDraftAudience,
  botGroupReplyMentions
} from './bot-group-mentions'
import { smartReplyPlan, smartReplyText } from './bot-group-smart-replies'
import { botGroupPostReach } from './bot-group-post-reach'
import { BotFailureError } from '../core/bot-failure-copy'
import type { BotGroup, BotGroupMessage } from './bot-group-schema'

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
  '````\n```\n@everyone\n`````\n@Alice over to you',
  '```\n@everyone\n``` @Alice over to you'
])('ends a backtick fence only at a run as long as its opener: %j', (text) => {
  const room = { ...group, replyMode: { kind: 'all' as const } }
  expect(botGroupAudience(text, room, bots)).toEqual(['bot-alice'])
  expect(botGroupDraftAudience(text, room, bots)).toEqual({ ids: ['bot-alice'], addressed: true })
})

it.each([
  'Use ```` to wrap a block that has ``` inside, @Bob',
  'Use ```` to wrap a block that has ``` inside, @Bob:\n````md\n```\n@everyone\n```\n````',
  '- ```` wraps a block that has ``` inside, @Bob:\n````md\n@everyone\n````'
])('never hides a mention behind a backtick run that opens no fence: %j', (text) => {
  const room = { ...group, replyMode: { kind: 'all' as const } }
  expect(botGroupAudience(text, room, bots)).toEqual(['bot-bob'])
  expect(botGroupDraftAudience(text, room, bots)).toEqual({ ids: ['bot-bob'], addressed: true })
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

describe('smart group replies', () => {
  const room: BotGroup = {
    ...group,
    id: 'crew',
    name: 'Crew',
    hostId: 'local',
    revision: 1,
    createdAt: 1,
    folder: 'crew',
    folderWorkspaceId: 'home',
    replyMode: { kind: 'mentions', smart: { 'bot-alice': 'hi, disk, 文件' } }
  }
  const members = [
    { ...bots[0], paused: false },
    { ...bots[1], name: 'Art', paused: false }
  ]
  it('preserves explicit addresses and avoids sending incidental word fragments to a bot', async () => {
    const route = (text: string) => smartReplyText(room, members, [], text, async () => null)
    expect(await route('this will start')).toBeNull()
    expect(await route('Check disk @work')).toBe('@Alice Check disk @work')
    expect(await route('打开文件夹')).toBe('@Alice 打开文件夹')
    expect(await route('Ask Art!')).toBe('@Art Ask Art!')
    expect(await route('@Art check disk')).toBe('@Art check disk')
    expect(await route('@unknown disk')).toBe('@unknown disk')
  })

  it('ranks only local candidates for attachments, including in the preview', async () => {
    const mixed: BotGroup = {
      ...room,
      remoteMembers: [
        {
          environmentId: 'host',
          botId: 'atlas',
          chatSessionId: 'remote',
          name: 'Atlas',
          computer: 'Build',
          joinedAfter: 0,
          avatar: null,
          agent: 'claude'
        }
      ],
      replyMode: {
        kind: 'mentions',
        smart: { 'bot-alice': 'build', 'remote:host:atlas': 'build, status' }
      }
    }
    const choose = async (): Promise<null> => {
      throw new Error('unexpected disclosure')
    }
    expect(smartReplyPlan(mixed, members, [], 'build status', 0)?.pick?.name).toBe('Atlas')
    expect(smartReplyPlan(mixed, members, [], 'build status', 0, true)?.pick?.name).toBe('Alice')
    const file = 'build @/agent-session-attachments/01234567-1234-4567-89ab-123456789012/file'
    expect(smartReplyPlan(mixed, members, [], file, 0)?.pick?.name).toBe('Alice')
    expect(
      await smartReplyText(mixed, members, [], 'build status', choose, {
        localOnly: true,
        expectedRecipient: 'bot-alice'
      })
    ).toBe('@Alice build status')
    expect(
      await smartReplyText(mixed, members, [], 'status', choose, { localOnly: true })
    ).toBeNull()
    expect(
      await smartReplyText(mixed, members, [], '@Atlas build', choose, { localOnly: true })
    ).toBe('@Atlas build')
  })

  it('keeps attachment exchanges local without losing the short follow-up', () => {
    const post: BotGroupMessage = {
      groupId: 'crew',
      id: 'post',
      sequence: 1,
      createdAt: 100,
      author: { kind: 'owner' },
      text: '@Alice status?',
      turns: [
        {
          ...room.members[0],
          botName: 'Alice',
          operationId: 'op',
          agent: 'claude',
          avatar: null,
          reply: 'OK'
        }
      ]
    }
    const plan = (message: BotGroupMessage, now = 900099) =>
      smartReplyPlan(room, members, [message], 'next?', now)
    expect(plan(post)?.previous?.reply).toBe('OK')
    expect(plan(post, 900100)?.pick).toBeUndefined()
    const path = 'C:\\agent-session-attachments\\01234567-1234-4567-89ab-123456789012\\file'
    for (const message of [
      { ...post, images: [{ path, name: 'file', bytes: 5 }] },
      { ...post, text: post.text + path },
      { ...post, turns: [{ ...post.turns[0], reply: path }] }
    ]) {
      expect(plan(message)?.pick?.id).toBe('bot-alice')
      expect(plan(message)?.previous).toBeUndefined()
    }
  })

  it('withholds a draft if any possible address exceeds the send limit', async () => {
    const choose = async () => 'bot-bob'
    expect(await smartReplyText(room, members, [], 'x'.repeat(99994), choose)).toBeNull()
    expect(await smartReplyText(room, members, [], 'x'.repeat(99993), choose)).toHaveLength(99998)
  })
})
