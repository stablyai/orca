import { afterEach, describe, expect, it, vi } from 'vitest'
import { blankMarkdown } from '../../markdown/blank-markdown'
import {
  botGroupAudience,
  botGroupDraftAudience,
  botGroupQuotedReplyDraft,
  botGroupReplyDraft,
  botGroupReplyMentions
} from './bot-group-mentions'
import { botGroupPostReach } from './bot-group-post-reach'
import { BotFailureError } from '../core/bot-failure-copy'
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
  ['@[Alice](https://example.org) added a label', 'bot-bob', false],
  ['@[Alice](https://example.org "Profile") added a label', 'bot-bob', false],
  ["@[Alice](http://example.org 'Profile') added a label", 'bot-bob', false],
  ['@[Bob](https://example.org/a(b) (Profile)) ask @Alice', 'bot-alice', true],
  ['@[Bob](https://example.org/a(b)) ask @Alice', 'bot-alice', true]
])('treats an @ before a Markdown profile link as prose: %j', (text, recipient, addressed) => {
  expect(botGroupDraftAudience(text, group, bots)).toEqual({ ids: [recipient], addressed })
  expect(botGroupPostReach(text, 0, group, bots).audience).toEqual([recipient])
})

it.each([
  [
    '@[Alice](https://example.org\n"Profile") added a label',
    { ids: ['bot-bob'], addressed: false }
  ],
  [
    '@[Alice](https://example.org\r\n"Profile") added a label',
    { ids: ['bot-bob'], addressed: false }
  ],
  ['@[Alice](https://example.org\n\n) added a label', 'invalid'],
  ['@[Alice](https://example.org\r\n \r\n) added a label', 'invalid'],
  ['@[Alice](<https://example.org>\n\n"Profile") added a label', 'invalid'],
  ['@[Alice](https://example.org "Pro\n\nfile") added a label', 'invalid']
])('ends a Markdown profile link at a blank line: %j', (text, audience) => {
  expect(botGroupDraftAudience(text, group, bots)).toEqual(audience)
})

it.each([
  ['https://x.org/@Alice', false],
  ['@Bob check https://x.org/issue-@everyone', false],
  ['https://x.org/search?q=assignee:@Alice', false],
  ['**https://x.org**@Alice check', true],
  ['~~https://x.org~~@Alice check', true],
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
  '```\n@everyone\n``` @Alice over to you',
  '@Alice please check this sample\n```js\nconst fence = "```";\n// @everyone hi\n```',
  '```js\n// ```\n```\n@Alice check',
  '```js\r\n// ```\r\n```\r\n@Alice check',
  // The room renders these as code or a quote, but people type them and mean the name.
  '```js\nconst x = 1``` @Alice go\n```js\n@Bob\n```',
  '```js\nconst x = 1```\n@Alice go\n```js\n@Bob\n```',
  '```js\nconst x = 1```@Alice go\n```js\n@Bob\n```',
  '````js\nconst x = "````";\n@Alice go\n```',
  '```js\nfoo()```, @Alice please fix\n\n```js\n@Bob\n```',
  '```js\nfoo()```: broken\n\n```\n@Bob\n```\n@Alice please fix',
  '```js\nfoo()```\n```\n@Bob\n```\n@Alice please fix',
  '```js\nconst fence = "```";\n```\n```md\nUse ``` to open a block\n```\n@Alice please fix',
  '```\nfoo()```\n```\nbar()```\n@Alice please fix',
  '```\nfoo()```\n```\n// @everyone hi```\n@Alice go',
  '```js\nfoo()```\n```\nx\n```\n```\nbar()```\n@Alice go',
  '> the build is red\n@Alice please look',
  '~~~ @Bob ~~~\n@Alice go',
  'it`s broken @Alice\nisn`t it',
  '- > log line\n@Alice check',
  '@Alice review these examples:\n\n- > @everyone please reply',
  '1. > @Bob check this\n2. @Alice review',
  '@Alice review\n- > @Bob “example\n@everyone please reply\n”',
  '<!-- @Bob --> @Alice check',
  '<!--\n@everyone\n--> @Alice check',
  '<!-- " @Bob --> @Alice check',
  '<code>@Bob here</code> @Alice check',
  '<pre class="log">@everyone here</pre> @Alice check',
  '<code>" @Bob here</code> @Alice check',
  '<code title="a<b">@Bob check</code> @Alice check',
  '<code title="/>">@Bob check</code> @Alice check',
  '<code><!-- </code> --> @Bob check</code> @Alice check',
  '<code>outer <code>inner</code> @Bob check</code> @Alice check',
  '<code> unclosed @Alice <code>@Bob here</code>',
  'Wrap it in <code> and ping @Alice, then close with `</code>`',
  '- > <!--\n\n@Alice check\n\n-->',
  'Example:\n\n    <!--\n\n@Alice why a --> b',
  'Example:\n\n    <code>\n\n@Alice check\n\n</code>'
])('reaches only Alice beside code and quotes that name others: %j', (text) => {
  const room = { ...group, replyMode: { kind: 'all' as const } }
  expect(botGroupAudience(text, room, bots)).toEqual(['bot-alice'])
  expect(botGroupDraftAudience(text, room, bots)).toEqual({ ids: ['bot-alice'], addressed: true })
})

it('ignores HTML comments and code tags in reply handoffs while keeping later mentions and unclosed tags', () => {
  const reply =
    'Skip <code>@Alice</code>, <code title="a<b">@Alice</code>, <code title="/>">@Alice</code>, <code><!-- </code> --> @Alice</code>, <code>outer <code>inner</code> @Alice</code>, <pre>@Alice</pre> and <!-- @Alice -->; ask @Alice'
  expect(botGroupReplyMentions(reply, group, bots, 'bot-bob')).toEqual([
    { id: 'bot-alice', start: reply.lastIndexOf('@Alice') }
  ])
  for (const text of [
    '<!-- @Alice',
    '<code>@Alice',
    '<code/> @Alice',
    '<code /> @Alice',
    '\\<!-- @Alice -->'
  ]) {
    expect(botGroupAudience(text, group, bots)).toEqual(['bot-alice'])
  }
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

describe('mentions followed by closing punctuation or emphasis', () => {
  it.each([
    '**@Alice** please check',
    '*@Alice* please check',
    '***@Alice*** please check',
    '__ask @Alice__ please check',
    '**ask @Alice**',
    '**ask @Alice.**',
    '**ask @Alice...**',
    '_**@Alice**_ please check',
    '[@Alice] please check',
    '[@Alice](https://example.com) please check',
    "@Alice's turn",
    '@Alice\u2019s turn',
    'Ask @Alice...',
    'Ask @Alice\u2026',
    '@Alice\u2014please check',
    '@Alice\u2013please check'
  ])('addresses Alice in %j', (text) => {
    expect(botGroupAudience(text, group, bots)).toEqual(['bot-alice'])
    expect(botGroupDraftAudience(text, group, bots)).toEqual({
      ids: ['bot-alice'],
      addressed: true
    })
  })

  it('shows the default bot when an older host would not read the mention', () => {
    const older = { ...group, legacyMentionEnds: true }
    expect(botGroupDraftAudience('**@Alice** check', older, bots)).toEqual({
      ids: ['bot-bob'],
      addressed: false
    })
    expect(botGroupDraftAudience('@Alice. check', older, bots)).toEqual({
      ids: ['bot-alice'],
      addressed: true
    })
  })

  it.each(['**@everyone** heads up', 'Ping @everyone...'])('addresses the room in %j', (text) => {
    expect(botGroupAudience(text, group, bots)).toEqual(['bot-alice', 'bot-bob'])
  })

  it('addresses both recipients in formatted mentions', () => {
    expect(botGroupAudience('**@Alice** and **@Bob**', group, bots)).toEqual([
      'bot-alice',
      'bot-bob'
    ])
    expect(botGroupDraftAudience('**@Alice** and **@Bob**', group, bots)).toEqual({
      ids: ['bot-alice', 'bot-bob'],
      addressed: true
    })
  })

  it.each([
    'Ask @Alice**x',
    'Ask @everyone**x',
    'Ask @Alice...js',
    'Ask @Alice\u2026js',
    'Ask @everyone\u2026js',
    '**@Alice**...js',
    '**@Alice**.js',
    'logs/**@everyone**',
    'Ask @Alice.com',
    "Ask @Alice'sfoo",
    '~~@Alice~~ please check',
    '~~**@Alice**~~ please check',
    '~~@everyone~~ please check',
    "I read @everyone's notes",
    'foo[@everyone] = 1',
    'arr[@Alice] = 1',
    '[@Alice]: https://example.com',
    '{@Alice}',
    'Ask @everyone**',
    '**ask @everyone** please',
    '**@everyone**\u2014note',
    'Ask @everyone\u2014note',
    '[@everyone]',
    "what do you think of @Alice's plan"
  ])('ignores non-mention boundary in %j', (text) => {
    expect(botGroupAudience(text, group, bots)).toEqual(['bot-bob'])
    expect(botGroupDraftAudience(text, group, bots)).toEqual({
      ids: ['bot-bob'],
      addressed: false
    })
  })
})
