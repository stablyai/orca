import { afterEach, describe, expect, it, vi } from 'vitest'
import { blankMarkdown } from '../../markdown/blank-markdown'
import { findMarkdownCodeBlocks } from '../../markdown/blank-markdown-sync'
import { botGroupMentionDisplayText } from './bot-group-mention-prose'
import { removedGroupMentionSpaces } from './bot-group-mention-spaces'
import {
  botGroupAudience as resolveBotGroupAudience,
  botGroupDraftAudience as resolveBotGroupDraftAudience,
  botGroupQuotedReplyDraft as resolveBotGroupQuotedReplyDraft,
  botGroupReplyDraft,
  botGroupReplyMentions
} from './bot-group-mentions'

import { botGroupPostReach } from './bot-group-post-reach'
import { BotFailureError } from '../core/bot-failure-copy'
import type { BotGroup } from './bot-group-schema'

const botGroupAudience = (
  text: string,
  room: Parameters<typeof resolveBotGroupAudience>[1],
  named: Parameters<typeof resolveBotGroupAudience>[2]
) => resolveBotGroupAudience(text, room, named, findMarkdownCodeBlocks)

const botGroupDraftAudience = (
  draft: string,
  room: Parameters<typeof resolveBotGroupDraftAudience>[1],
  named: Parameters<typeof resolveBotGroupDraftAudience>[2],
  noCommand?: boolean
) => resolveBotGroupDraftAudience(draft, room, named, findMarkdownCodeBlocks, noCommand)

const botGroupQuotedReplyDraft = (
  botId: string,
  draft: string,
  room: Parameters<typeof resolveBotGroupQuotedReplyDraft>[2],
  named: Parameters<typeof resolveBotGroupQuotedReplyDraft>[3]
) => resolveBotGroupQuotedReplyDraft(botId, draft, room, named, findMarkdownCodeBlocks)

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
  ['https://x.org/search?q=ping+@Alice', false],
  [String.raw`@Bob check {"message":"Say \"@everyone hello\" now"}`, false],
  [String.raw`{"message":"Say \"@Alice hello\""} @Alice check`, true],
  [String.raw`He said "C:\dir\" @Alice please "now"`, true],
  ['https://x.org/?reviewers=@Bob,@everyone', false],
  ['https://x.org/?q=+@everyone then @Alice', true],
  ['[docs](https://x.org),@Alice review', true],
  ['<https://x.org>,@Alice review', true],
  ['https://x.org/a(详情，请@Alice检查)', true],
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
  // Unindented @Alice closes the list-nested fence in CommonMark and renders as prose; indented stays code.
  ['1. - ~~~\n@Alice\n~~~\nplease check', 'bot-alice'],
  ['1. - ~~~\n     @Alice\n     ~~~\nplease check', 'bot-bob'],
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
  '```\n@everyone\n```\n@Alice over to you'
])('ends a backtick fence only at a run as long as its opener: %j', (text) => {
  const room = { ...group, replyMode: { kind: 'all' as const } }
  expect(botGroupAudience(text, room, bots)).toEqual(['bot-alice'])
  expect(botGroupDraftAudience(text, room, bots)).toEqual({ ids: ['bot-alice'], addressed: true })
})

it('keeps trailing prose on a non-closing fence line inside the code block as CommonMark renders it', () => {
  const room = { ...group, replyMode: { kind: 'mentions' as const } }
  const text = '```\n@everyone\n``` @Alice over to you'
  expect(botGroupAudience(text, room, bots)).toEqual([])
  expect(botGroupDraftAudience(text, room, bots)).toEqual({ ids: [], addressed: false })
  expect(botGroupPostReach(text, 0, room, bots).audience).toEqual([])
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
    // The words before the `@` run straight into it too; in Latin text that is an email or a handle.
    [['Sage'], '请@Sage看一下', ['Sage'], ['Sage']],
    [['Sage'], '확인은@Sage님', ['Sage'], ['Sage']],
    [['Sage'], 'レビュー@Sageさん', ['Sage'], ['Sage']],
    [['Sage', 'Bob'], '@Sage和@Bob一起看', ['Bob', 'Sage'], ['Sage', 'Bob']],
    [['Sage', 'Bob'], '请@everyone看', ['Bob', 'Sage'], []],
    [['Sage'], '图标@2x和bob@Sage https://example.com/目录@Sage', [], []],
    [['Sage'], '前端/后端看https://example.com/目录，请@Sage改', ['Sage'], ['Sage']],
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

describe.each(['tr-TR', 'en-US'])('bot names on a %s system', (systemLocale) => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const useSystemLocale = () => {
    const lower = String.prototype.toLocaleLowerCase
    vi.spyOn(String.prototype, 'toLocaleLowerCase').mockImplementation(function (
      this: string,
      locales?: Intl.LocalesArgument
    ) {
      return lower.call(this, locales ?? systemLocale)
    })
  }
  const roomOf = (names: string[]) => ({
    members: names.map((name) => ({ botId: name, sessionId: name })),
    replyMode: { kind: 'all' as const }
  })
  const named = (names: string[]) => names.map((name) => ({ id: name, name }))

  it.each([
    ['IssueBot', '@issuebot'],
    ['İstanbul', '@istanbul'],
    ['Işık', '@ışık'],
    ['IŞIK', '@ışık'],
    ['Bob', 'I\u0307zmir and I\u0307stanbul: @Bob'],
    ['\u0130pek', 'Ask @I\u0307pek'],
    ['I\u0307pek', 'Ask @\u0130pek']
  ])('%s is reached by %s', (name, mention) => {
    useSystemLocale()
    const names = [name, 'Helper']
    expect(botGroupAudience(`${mention} check`, roomOf(names), named(names))).toEqual([name])
  })

  it('keeps a reply from completing a longer name that differs only in case', () => {
    useSystemLocale()
    const names = ['IssueBot', 'issuebot helper']
    const draft = botGroupReplyDraft('IssueBot', 'helper check', roomOf(names), named(names))
    expect(botGroupAudience(draft, roomOf(names), named(names))).toEqual(['IssueBot'])
  })
})

it('keeps a picked reply on Alice when the draft quotes another recipient', () => {
  for (const text of [
    "Rewrite '@everyone please review' for me",
    'Reformule « @everyone merci de vérifier »',
    'Übersetze „@everyone bitte prüfen“',
    '请翻译「@Bob 看一下」',
    '引用『@everyone 明天开会』',
    '帮我润色‘@Bob 先别提交’',
    'Rewrite ‘@Bob it’s fine’ for me',
    "Translate 's’il vous plaît @everyone, vérifiez' for me"
  ]) {
    const reply = botGroupQuotedReplyDraft('bot-alice', text, group, bots) ?? ''
    expect(botGroupPostReach(reply, 0, group, bots).audience, text).toEqual(['bot-alice'])
  }
})

it.each([
  "Don't copy '@Alice please review' when you're asking @Bob instead",
  'This ‘ is unmatched; ask @Bob if it’s ready',
  '‘Tis ready\n\n@Bob, check the users’ list',
  'Ersetze »Hallo« @Bob durch »Tschüss«',
  "Зроби п'ять тестів, @Bob, і перевір об'єкт",
  "Fix `parse()`'s output, @Bob, so '--json' works",
  "**Alice**'s patch, @Bob, breaks the tests' output"
])('keeps the real mention and its offset in %s', (text) => {
  expect(botGroupDraftAudience(text, group, bots)).toEqual({ ids: ['bot-bob'], addressed: true })
  expect(botGroupReplyMentions(text, group, bots, 'speaker')).toEqual([
    { id: 'bot-bob', start: text.indexOf('@Bob') }
  ])
})

it('keeps a picked reply on its recipient after a longer paired name joins', () => {
  const draft = botGroupReplyDraft('bot-alice', 'review this with @Bob', group, bots)
  const quoted = botGroupQuotedReplyDraft('bot-alice', 'review this', group, bots)
  const room = {
    ...group,
    remoteMembers: [{ environmentId: 'host', botId: 'review', name: 'Alice Review' }]
  }
  const ids = ['bot-alice', 'bot-bob']
  expect(botGroupDraftAudience(draft, room, bots)).toEqual({ ids, addressed: true })
  expect(botGroupPostReach(draft, 0, room, bots).audience).toEqual(ids)
  expect(botGroupPostReach(quoted ?? '', 1, room, bots).audience).toEqual(['bot-alice'])
  expect(botGroupPostReach('@Alice Review this', 0, room, bots).audience).toEqual([
    'remote:host:review'
  ])
})

describe('Markdown code-block parsing for group mentions (#92600)', () => {
  const allRoom = { ...group, replyMode: { kind: 'all' as const } }
  const mentionsRoom = { ...group, replyMode: { kind: 'mentions' as const } }

  it('ignores mentions after triple backticks inside a fenced code sample', () => {
    const text = '@Bob please check this sample\n```js\nconst fence = "```";\n// @everyone hi\n```'
    expect(botGroupAudience(text, allRoom, bots)).toEqual(['bot-bob'])
    expect(botGroupDraftAudience(text, allRoom, bots)).toEqual({
      ids: ['bot-bob'],
      addressed: true
    })
    expect(botGroupPostReach(text, 0, allRoom, bots).audience).toEqual(['bot-bob'])
  })

  it('keeps a real mention visible after a fenced code sample containing commented triple backticks', () => {
    const text = '```js\n// ```\n```\n@Bob check'
    for (const room of [allRoom, mentionsRoom]) {
      expect(botGroupAudience(text, room, bots)).toEqual(['bot-bob'])
      expect(botGroupDraftAudience(text, room, bots)).toEqual({ ids: ['bot-bob'], addressed: true })
      expect(botGroupPostReach(text, 0, room, bots).audience).toEqual(['bot-bob'])
    }
  })

  it('keeps unclosed inline triple backticks across a blank line from swallowing a later mention', () => {
    const text = 'Fix this ```def f():\n    x = 1\n\n    return x```\n\n@Alice please'
    expect(botGroupAudience(text, allRoom, bots)).toEqual(['bot-alice'])
    expect(botGroupDraftAudience(text, allRoom, bots)).toEqual({
      ids: ['bot-alice'],
      addressed: true
    })
    expect(botGroupPostReach(text, 0, allRoom, bots).audience).toEqual(['bot-alice'])
  })

  it.each([
    ['quote line followed by mention on the next line', '> the build is red\n@Alice please look'],
    ['single-line tilde span followed by mention on the next line', '~~~ @Bob ~~~\n@Alice go'],
    ['backtick apostrophes across lines do not swallow a mention', 'it`s broken @Alice\nisn`t it'],
    ['list item with quote line followed by mention on the next line', '- > log line\n@Alice check']
  ])('keeps ordinary messages reaching only Alice: %s', (_label, text) => {
    for (const room of [allRoom, mentionsRoom]) {
      expect(botGroupAudience(text, room, bots)).toEqual(['bot-alice'])
      expect(botGroupDraftAudience(text, room, bots)).toEqual({
        ids: ['bot-alice'],
        addressed: true
      })
      expect(botGroupPostReach(text, 0, room, bots).audience).toEqual(['bot-alice'])
    }
  })

  it.each([
    [
      'multiline inline triple-backtick span with double backslash or lone CR',
      'path \\\\```def f():\r    @everyone\r    return x```\r\r@Alice please',
      ['bot-alice']
    ],
    ['escaped fence opener does not hide a mention', '\\```\n@Bob\n\\```', ['bot-bob']],
    [
      'four-backtick fence containing inner triple-backtick code sample',
      '````md\n```js\nconst s = "```";\n// @everyone\n```\n````\n@Bob',
      ['bot-bob']
    ],
    [
      'tilde fence containing inner triple-backtick code sample',
      '~~~md\n```js\n@everyone\n```\n~~~\n@Bob',
      ['bot-bob']
    ],
    [
      'single-line tilde span before a real fenced code block',
      '~~~ @Bob ~~~\n```js\n// @everyone\n```\n@Alice go',
      ['bot-alice']
    ],
    ['list-nested quote with single-line tilde span', '- > ~~~ @Bob ~~~\n@Alice go', ['bot-alice']],
    [
      'quote line with nested fenced code block followed by a mention',
      '> @everyone\n> ```js\n> // @Bob\n> ```\n@Alice check',
      ['bot-alice']
    ],
    [
      'closed HTML block inside a list before fenced code',
      '- <pre>\n  foo </pre>\n  ```js\n  const x = 1\n\n  // @everyone\n  ```\n@Bob',
      ['bot-bob']
    ],
    [
      'multiline link reference definition inside a list before setext-like line',
      '- [a\n  b]: /url\n  ===\n      @Alice',
      ['bot-alice']
    ],
    ['leading UTF-8 BOM keeps offsets intact', '\uFEFF```js\n@everyone\n```\n@Bob', ['bot-bob']],
    [
      'lone CR line breaks with indented code',
      'Example:\r\r    @everyone\r@Bob check',
      ['bot-bob']
    ],
    [
      'C# verbatim string inside fenced code does not break closing fence',
      '@Bob check:\n```cs\nvar a = @"foo\n```\nsay "ok"\n```\n// @everyone\n```',
      ['bot-bob']
    ],
    [
      'newline-bearing quoted file path stays data without failing leading mention check',
      '@"/tmp/a\nb.txt" @Alice',
      ['bot-alice']
    ]
  ])('%s', (_label, text, expected) => {
    expect(botGroupAudience(text, allRoom, bots)).toEqual(expected)
    expect(botGroupDraftAudience(text, allRoom, bots)).toEqual({ ids: expected, addressed: true })
    expect(botGroupPostReach(text, 0, allRoom, bots).audience).toEqual(expected)
  })

  it('parses /compact from original text so code blocks stay in instructions and cannot trigger commands', () => {
    const withFence = botGroupPostReach(
      '@Alice /compact keep:\n```js\nconst x = 1\n```',
      0,
      allRoom,
      bots
    )
    expect(withFence.audience).toEqual(['bot-alice'])
    expect(withFence.command).toEqual({
      name: 'compact',
      instructions: 'keep:\n```js\nconst x = 1\n```'
    })

    const afterFence = '```js\nconst x = 1\n```\n/compact keep @Bob'
    expect(botGroupPostReach(afterFence, 0, allRoom, bots)).toEqual({ audience: ['bot-bob'] })
    expect(botGroupDraftAudience(afterFence, allRoom, bots)).toEqual({
      ids: ['bot-bob'],
      addressed: true
    })

    const afterReplyQuote =
      '> Replying to the earlier message from Bob:\n>     code\n\n/compact keep @Bob'
    expect(botGroupPostReach(afterReplyQuote, 0, allRoom, bots)).toEqual({
      audience: ['bot-bob']
    })
  })

  it('restores orphan mention tabs outside fences without touching tabs inside fenced code', () => {
    const members = [{ name: 'Alice' }, { name: 'Bob' }]
    expect(
      removedGroupMentionSpaces(
        'hi\n\n@Bob\t@Alice',
        'hi\n\n\t@Alice',
        4,
        findMarkdownCodeBlocks,
        members
      )
    ).toEqual({ spaces: [{ from: 4, to: 5 }], caretOffset: 0 })
    expect(
      removedGroupMentionSpaces(
        'hi\n```js\nconst fence = "```";\n@Bob\t@Alice\n```',
        'hi\n```js\nconst fence = "```";\n\t@Alice\n```',
        31,
        findMarkdownCodeBlocks,
        members
      )
    ).toBeNull()
    expect(
      removedGroupMentionSpaces(
        'x```\n\t@Alice\n\t@Bob',
        '```\n\t@Alice\n\t@Bob',
        0,
        findMarkdownCodeBlocks,
        members
      )
    ).toBeNull()
    expect(
      botGroupMentionDisplayText('```js\n// ```\n```\n@Bob\tcheck', findMarkdownCodeBlocks)
    ).toBe('```js\n// ```\n```\n@Bob check')
  })
})
