import { describe, expect, it } from 'vitest'
import { isQuietBotResult, quietBotAnswer } from './bot-quiet-result'
import type { NativeChatMessage } from './native-chat/native-chat-types'
import { nativeChatQuietAnswers } from './native-chat/transcript/turns/native-chat-acting-turns'
import {
  nativeChatTurnFold,
  nativeChatTurnFoldRow
} from './native-chat/transcript/folding/native-chat-turn-fold'
import {
  nativeChatQuietTurns,
  nativeChatUndrawnQuietAnswers
} from './native-chat/transcript/turns/native-chat-quiet-turns'
import { AGENT_SESSION_REPLY_BOUNDARY_FRAME } from './agent-session/journal/agent-session-reply-boundary'
import { assistantReplyProse } from './agent-session/view/messages/agent-session-conversation-outline'

it('reads a message as only the marker however the model dressed it', () => {
  for (const text of ['NO_REPLY', '\n\nNO_REPLY\n', '**NO_REPLY.**', '`NO_REPLY`!']) {
    expect(isQuietBotResult(text)).toBe(true)
  }
  for (const text of [
    '',
    '  ',
    'Done.\n\nNO_REPLY',
    'NO_REPLY NO_REPLY',
    'XNO_REPLY',
    'NO_REPLY is a marker',
    'NO_REPLYgm, nothing new here',
    'NO_REPLY\ngm',
    'NO_REPLYseventeenCharsXXX',
    'NO_REPLY_TOKEN'
  ]) {
    expect(isQuietBotResult(text)).toBe(false)
  }
})

it.each([
  ['Checked it.\n\nNO_REPLY', 'Checked it.'],
  ['Checked it.\n\nNO_REPLYgm', 'Checked it.'],
  ['Done. NO_REPLYitems', 'Done.'],
  ['NO_REPLYgm\nChecked it.', 'Checked it.'],
  ['NO_REPLYgm Checked it.', 'Checked it.'],
  ['NO_REPLY_TOKEN is set.', 'NO_REPLY_TOKEN is set.'],
  ['NO_REPLYseventeenCharsXXX Checked it.', 'NO_REPLYseventeenCharsXXX Checked it.'],
  ['See **Done. NO_REPLY**', 'See **Done. NO_REPLY**'],
  ['See _Done. NO_REPLY_', 'See _Done. NO_REPLY_'],
  ['See **first\n2. Done. NO_REPLY**', 'See **first\n2. Done. NO_REPLY**'],
  [
    '10. Example\n\n    Check `first\n    NO_REPLY`.NO_REPLY\nNO_REPLY',
    '10. Example\n\n    Check `first\n    NO_REPLY`.'
  ],
  ['Checked *file*. NO_REPLY*', 'Checked *file*.'],
  ['Done. **NO_REPLYgm_**', 'Done.'],
  ['Done. **_NO_REPLY_.**', 'Done.'],
  ['Done. **NO_REPLY**', 'Done.'],
  ['NO_REPLY Checked it.', 'Checked it.'],
  ['NO_REPLY\r\nChecked it.\r\n**NO_REPLY**', 'Checked it.'],
  ['NO_REPLY\r\n\r\n**NO_REPLY**\r\n  Done.\r\n\r\nNO_REPLY\r\n**NO_REPLY**', '  Done.'],
  ['NO_REPLY\n  **NO_REPLY**\r\n\tNO_REPLY\n  Done.', '  Done.'],
  ['`NO_REPLY` is broken', '`NO_REPLY` is broken'],
  ['Use NO_REPLY when nothing needs a reply.', 'Use NO_REPLY when nothing needs a reply.'],
  ['Use NO_REPLY', 'Use NO_REPLY'],
  ['````\nNO_REPLY\n````', '````\nNO_REPLY\n````'],
  ['The NO_REPLYgm reply leaked.', 'The NO_REPLYgm reply leaked.'],
  ['NO_REPLY NO_REPLY', 'NO_REPLY NO_REPLY'],
  [
    "Wait — that's just my thought. Outputting strictly NO_REPLY now.NO_REPLY",
    "Wait — that's just my thought. Outputting strictly NO_REPLY now."
  ],
  ["Let's just output NO_REPLY.NO_REPLY", "Let's just output NO_REPLY."],
  ['Outputting **NO_REPLY**.NO_REPLY', 'Outputting **NO_REPLY**.'],
  ['Outputting "NO_REPLY".NO_REPLY', 'Outputting "NO_REPLY".'],
  ['Got it. Noted.NO_REPLY', 'Got it. Noted.'],
  ['Is a reply needed? No.NO_REPLY', 'Is a reply needed? No.'],
  ['Done!NO_REPLY', 'Done!'],
  ['完成。NO_REPLY', '完成。'],
  ['请注意。NO_REPLY是静默标记', '请注意。NO_REPLY是静默标记'],
  ['説明！ NO_REPLYは制御用', '説明！ NO_REPLYは制御用'],
  ['確認！ **NO_REPLY**', '確認！'],
  ['確認？NO_REPLY', '確認？'],
  ['查看 `完成。NO_REPLY`。NO_REPLY', '查看 `完成。NO_REPLY`。'],
  ['Ready?NO_REPLY', 'Ready?'],
  ['Wait...NO_REPLY', 'Wait...'],
  ['Done.**NO_REPLY**', 'Done.'],
  ['Done.`NO_REPLY`', 'Done.'],
  ['Done.NO_REPLYgm', 'Done.'],
  ['Done.NO_REPLY\nNO_REPLY', 'Done.'],
  ['Updated `src/foo.ts`.NO_REPLY', 'Updated `src/foo.ts`.'],
  ['Updated `src/foo.ts``.NO_REPLY', 'Updated `src/foo.ts``.NO_REPLY'],
  ['See *foo**.NO_REPLY', 'See *foo**.NO_REPLY'],
  ['Use ` as the delimiter. Done.NO_REPLY', 'Use ` as the delimiter. Done.'],
  ['Check `a` and done.NO_REPLY', 'Check `a` and done.'],
  ['Done.NO_REPLY_TOKEN', 'Done.NO_REPLY_TOKEN'],
  ['Check `foo.NO_REPLY`', 'Check `foo.NO_REPLY`'],
  ['Check `foo.NO_REPLY`.', 'Check `foo.NO_REPLY`.'],
  ['Use `` as delimiter, then `a b.`NO_REPLY`', 'Use `` as delimiter, then `a b.`NO_REPLY`'],
  ['See "foo.NO_REPLY"', 'See "foo.NO_REPLY"'],
  ['See (foo.NO_REPLY)', 'See (foo.NO_REPLY)'],
  ['See **foo.NO_REPLY**', 'See **foo.NO_REPLY**'],
  ['See _foo.NO_REPLY_', 'See _foo.NO_REPLY_'],
  ['See a.b.NO_REPLY', 'See a.b.NO_REPLY'],
  ['See foo_bar.NO_REPLY', 'See foo_bar.NO_REPLY'],
  ['See src/foo.NO_REPLY', 'See src/foo.NO_REPLY'],
  ['See https://example.com/a.NO_REPLY', 'See https://example.com/a.NO_REPLY'],
  ['See getBot().NO_REPLY', 'See getBot().NO_REPLY'],
  ['Use obj?.NO_REPLY', 'Use obj?.NO_REPLY'],
  ['Use obj!.NO_REPLY', 'Use obj!.NO_REPLY'],
  ['Check .NO_REPLY', 'Check .NO_REPLY'],
  ['See foo.NO_REPLY.ts', 'See foo.NO_REPLY.ts'],
  ['    Done.NO_REPLY', '    Done.NO_REPLY'],
  ['Answer\n\n    Done.NO_REPLY', 'Answer\n\n    Done.NO_REPLY'],
  ['Answer\n    Done.NO_REPLY', 'Answer\n    Done.'],
  ['\tDone.NO_REPLY', '\tDone.NO_REPLY'],
  ['```ts\nDone.NO_REPLY', '```ts\nDone.NO_REPLY'],
  ['```ts\nconst x = 1\n```\nDone.NO_REPLY', '```ts\nconst x = 1\n```\nDone.'],
  ['Done.**NO_REPLY', 'Done.**NO_REPLY'],
  ['Check `Done. NO_REPLY`', 'Check `Done. NO_REPLY`'],
  ['Answer\n\n    Done. NO_REPLY', 'Answer\n\n    Done. NO_REPLY'],
  ['Answer\n    Done. NO_REPLY', 'Answer\n    Done.'],
  ['Answer\n\n    NO_REPLY', 'Answer\n\n    NO_REPLY'],
  ['Answer\n\n    NO_REPLY\n\nNO_REPLY', 'Answer\n\n    NO_REPLY'],
  ['- Example\n  ~~~\n  NO_REPLY\n\nNO_REPLY', '- Example\n  ~~~\n  NO_REPLY'],
  ['-     # Title\n    NO_REPLY', '-     # Title'],
  ['- Item\n===\n    NO_REPLY', '- Item\n==='],
  ['> Item\n===\n    NO_REPLY', '> Item\n==='],
  ['- Item\n<!-- end -->\n\n    NO_REPLY\n\nNO_REPLY', '- Item\n<!-- end -->\n\n    NO_REPLY'],
  ['Answer\n2. # Title\n       NO_REPLY', 'Answer\n2. # Title'],
  ['> # Intro\n    NO_REPLY', '> # Intro\n    NO_REPLY'],
  ['> Item\n> ===\n    NO_REPLY', '> Item\n> ===\n    NO_REPLY'],
  ['>\n> ===\n    NO_REPLY', '>\n> ==='],
  ['> - Item\n> ===\n    NO_REPLY', '> - Item\n> ==='],
  ['<pre>\nfoo\n\n    NO_REPLY', '<pre>\nfoo'],
  ['<?x\n# H\n    NO_REPLY', '<?x\n# H'],
  ['<?x?>\n    NO_REPLY', '<?x?>\n    NO_REPLY'],
  ['```\nx\n```~\nDone.NO_REPLY', '```\nx\n```~\nDone.NO_REPLY'],
  ['~~~\nx\n~~~\t\nDone.NO_REPLY', '~~~\nx\n~~~\t\nDone.'],
  ['<!-- a\n\n    NO_REPLY', '<!-- a'],
  ['<div>\n> # Intro\n    NO_REPLY', '<div>\n> # Intro'],
  [
    '> quoted\n<div\tclass="test">\n# Heading\n    NO_REPLY',
    '> quoted\n<div\tclass="test">\n# Heading'
  ],
  ['>  <span>\n    NO_REPLY', '>  <span>\n    NO_REPLY'],
  ['1. Item\n  2. ~~~\n    NO_REPLY', '1. Item\n  2. ~~~\n    NO_REPLY'],
  ['> <div>\n# H\n> # H\n    NO_REPLY', '> <div>\n# H\n> # H\n    NO_REPLY'],
  ['<pre>\n</style>\n> # H\n    NO_REPLY', '<pre>\n</style>\n> # H\n    NO_REPLY'],
  ['<span title=">">\n# H\n    NO_REPLY', '<span title=">">\n# H'],
  ['# Title\n    NO_REPLY', '# Title\n    NO_REPLY'],
  ['Title\n===\n    NO_REPLY\n\nNO_REPLY', 'Title\n===\n    NO_REPLY'],
  ['~~~\nx\n~~~\n    NO_REPLY', '~~~\nx\n~~~\n    NO_REPLY'],
  ['Answer\n    NO_REPLY', 'Answer'],
  ['- Answer\n\n    NO_REPLY', '- Answer'],
  ['- Answer\n\n      NO_REPLY', '- Answer\n\n      NO_REPLY'],
  ['```ts\nDone. NO_REPLY', '```ts\nDone. NO_REPLY'],
  ['```ts\nNO_REPLY', '```ts\nNO_REPLY'],
  ['```ts\nNO_REPLY\n```\nNO_REPLY', '```ts\nNO_REPLY\n```'],
  ['- ```bash\n  npm test\n  ```\n\nNO_REPLY', '- ```bash\n  npm test\n  ```'],
  ['- x\n  ```\n  code\n\nNO_REPLY', '- x\n  ```\n  code'],
  ['Fixed.\n```NO_REPLY', 'Fixed.']
])('keeps the words of a non-quiet bot answer (%j)', (input, expected) => {
  expect(
    quietBotAnswer(input, {
      botAnswer: true,
      streaming: false,
      inAutomationTurn: false,
      inActingTurn: false
    })
  ).toEqual({ words: expected, quiet: false, nothingToReport: false })
})

it('holds back only the reply still being written, while it may be exactly the marker', () => {
  const leftOut = (
    texts: string[],
    working = true,
    thought = false,
    botAnswers = false
  ): number[] => {
    const rows = texts.map((text, at): NativeChatMessage => {
      const blocks = ['', text].map((each) => ({ type: 'text' as const, text: each }))
      return { id: `${at}`, role: 'assistant', blocks, timestamp: at, source: 'hook' }
    })
    if (thought) {
      rows.push({ ...rows.at(-1)!, id: 'thought', role: 'reasoning' })
    }
    const none = new Set<string>()
    const keys = rows.map(() => 't')
    const turns = { ...nativeChatQuietAnswers(rows, keys, { botAnswers }), automationTurns: none }
    return [...nativeChatUndrawnQuietAnswers(rows, keys, { ...turns, working: () => working })]
  }
  // A finished reply shows as soon as a newer one starts.
  expect(leftOut(['NO', 'N'])).toEqual([1])
  // The marker never shows on its way in; a settled turn hides it on its own.
  expect([leftOut(['NO_']), leftOut(['NO_REPLY\n'])]).toEqual([[0], [0]])
  // A bot's may be dressed or stacked.
  expect(leftOut(['**NO_'], true, false, true)).toEqual([0])
  expect(leftOut(['NO_REPLY\n  NO_'], true, false, true)).toEqual([0])
  // A thought after it ends the reply: the whole marker stays out, a real reply shows.
  expect([leftOut(['NO_REPLY'], true, true), leftOut(['NO'], true, true)]).toEqual([[0], []])
  // A real reply shows once its words or its turn's end rule the marker out.
  expect([leftOut(['NO, one is open.']), leftOut(['NO'], false)]).toEqual([[], []])
  expect(leftOut(['```\nNO_REPLY'])).toEqual([])
})

describe('outside a bot chat', () => {
  const undrawn = (texts: string[], turnKey: string | undefined, botAnswers = false): number[] => {
    const rows = texts.map((text, at): NativeChatMessage => ({
      id: `${at}`,
      role: 'assistant',
      blocks: [{ type: 'text', text }],
      timestamp: at,
      source: 'transcript'
    }))
    const keys = rows.map(() => turnKey)
    const turns = {
      ...nativeChatQuietAnswers(rows, keys, { botAnswers }),
      automationTurns: new Set<string>()
    }
    return [...nativeChatUndrawnQuietAnswers(rows, keys, { ...turns, working: () => false })]
  }

  it('never loses a real answer that starts with the marker', () => {
    const row = { botAnswer: false, streaming: false, inAutomationTurn: false, inActingTurn: true }
    expect(quietBotAnswer('NO_REPLY.md', row).words).toBe('NO_REPLY.md')
    expect(undrawn(['NO_REPLY.md', 'NO_REPLY=false'], 't')).toEqual([])
  })

  it('keeps a real answer that starts with the marker in a turn nobody typed', () => {
    const mail: NativeChatMessage = {
      id: 'mail',
      role: 'user',
      blocks: [{ type: 'text', text: 'Which file?' }],
      timestamp: 0,
      source: 'transcript',
      orcaNotice: 'card-answer'
    }
    const answer: NativeChatMessage = {
      ...mail,
      id: 'answer',
      role: 'assistant',
      orcaNotice: undefined,
      blocks: [{ type: 'text', text: 'NO_REPLY.md' }]
    }
    const status = { startedAt: 0, thinking: false, workedSeconds: 1 }
    const quiet = nativeChatQuietTurns(
      [mail, answer],
      ['mail', 'mail'],
      { mail: status },
      () => false
    )
    expect(quiet.turns.size).toBe(0)
  })

  it('keeps the answer each reply of a closed turn gave before a hidden marker', () => {
    const say = (
      id: string,
      blocks: NativeChatMessage['blocks'],
      role: NativeChatMessage['role'] = 'assistant'
    ): NativeChatMessage => ({ id, role, blocks, timestamp: 0, source: 'transcript' })
    const boundary = {
      type: 'text',
      text: '',
      providerFrame: {
        ...AGENT_SESSION_REPLY_BOUNDARY_FRAME,
        payload: { head: '', byteLength: 0, digest: '', truncated: false }
      }
    } as const
    const rows = [
      say('file', [
        { type: 'text', text: 'NO_REPLY.md' },
        { type: 'tool-call', name: 'TaskStop', input: {}, state: 'completed' }
      ]),
      say('marker-1', [{ type: 'text', text: 'NO_REPLY' }]),
      say('wakeup', [boundary], 'system'),
      say('picture', [{ type: 'image-ref', path: '/chart.png' }]),
      say('marker-2', [{ type: 'text', text: 'NO_REPLY' }])
    ]
    const keys = rows.map(() => 't')
    const quiet = nativeChatQuietAnswers(rows, keys, {})
    const turns = { ...quiet, automationTurns: new Set<string>(), working: () => false }
    const undrawn = nativeChatUndrawnQuietAnswers(rows, keys, turns)
    const { foldedRows } = nativeChatTurnFold({
      rows: rows.map((row) => nativeChatTurnFoldRow(row, 't', undefined)),
      markerAnswers: quiet.markerAnswers,
      settledTurnKeys: new Set(['t']),
      expandedTurnKeys: new Set()
    })
    expect(
      rows.flatMap(({ id }, at) => (undrawn.has(at) || foldedRows.has(at) ? [] : [id]))
    ).toEqual(['file', 'wakeup', 'picture'])
  })

  it('never drops an answer whose turn is unknown for a later one', () => {
    expect(undrawn(['NO_REPLY', 'NO_REPLY'], undefined)).toEqual([])
    // A bot's chat says it once.
    expect(undrawn(['NO_REPLY', 'NO_REPLY'], undefined, true)).toEqual([0])
  })
})

it('keeps NO_REPLY inside unclosed code blocks and inline code while streaming', () => {
  const streamingRow = {
    botAnswer: true,
    streaming: true,
    inAutomationTurn: false,
    inActingTurn: false
  }
  expect(quietBotAnswer('完成。NO_RE', streamingRow).words).toBe('完成。')
  const explanation = '请注意。NO_REPLY是静默标记'
  expect(quietBotAnswer(explanation, streamingRow).words).toBe(explanation)
  expect(quietBotAnswer('```ts\nNO_REPLY', streamingRow)).toEqual({
    words: '```ts\nNO_REPLY',
    quiet: false,
    nothingToReport: false
  })
  expect(quietBotAnswer('Answer\n\n    NO_REPLY\n\nNO_RE', streamingRow).words).toBe(
    'Answer\n\n    NO_REPLY'
  )
  expect(quietBotAnswer('Check `Done. NO_REPLY', streamingRow)).toEqual({
    words: 'Check `Done. NO_REPLY',
    quiet: false,
    nothingToReport: false
  })
})

it('never leaves a real answer that starts with the marker out of a preview', () => {
  expect(assistantReplyProse([{ type: 'text', text: 'NO_REPLY=false' }])).toBe('NO_REPLY=false')
})
