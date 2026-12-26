import { expect, it } from 'vitest'
import { isQuietBotResult, quietBotAnswer, quietBotAnswerBlocks } from './bot-quiet-result'
import type { NativeChatMessage } from './native-chat/native-chat-types'
import { nativeChatUndrawnQuietAnswers } from './native-chat/transcript/turns/native-chat-quiet-turns'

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

it('holds a streaming reply in any chat only while it may be exactly the marker', () => {
  const blank = { type: 'text' as const, text: '' }
  const draws = (text: string, streaming = true): string => {
    const row = { botAnswer: false, streaming, inAutomationTurn: false, inActingTurn: false }
    const { words } = quietBotAnswer(text, row)
    const { blocks } = quietBotAnswerBlocks([blank, { type: 'text', text }], row)
    expect(blocks).toEqual(words ? [blank, { type: 'text', text: words }] : [blank])
    return words
  }
  // The settled turn hides its marker; its text is left alone.
  const silent = [draws('**NO_'), draws('**NO_REPLY**'), draws('**NO_REPLY**', false)]
  expect(silent).toEqual(['', '', '**NO_REPLY**'])
  expect([draws('NO'), draws('NO, one is open.')]).toEqual(['', 'NO, one is open.'])
  const leftOut = (text: string, working = true): number[] => {
    const rows: NativeChatMessage[] = [
      {
        id: 'r',
        role: 'assistant',
        blocks: [blank, { type: 'text', text }],
        timestamp: 1,
        source: 'hook'
      }
    ]
    const none = new Set<string>()
    const turns = { automationTurns: none, actingTurns: none, botAnswers: false }
    return [...nativeChatUndrawnQuietAnswers(rows, ['t'], { ...turns, working: () => working })]
  }
  // Only a reply still held back takes no row; a real one always gets its own.
  expect([leftOut('**NO_REPLY**'), leftOut('NO')]).toEqual([[0], [0]])
  expect([leftOut('NO', false), leftOut('NO, one is open.')]).toEqual([[], []])
})

it('keeps NO_REPLY inside unclosed code blocks and inline code while streaming', () => {
  const streamingRow = {
    botAnswer: true,
    streaming: true,
    inAutomationTurn: false,
    inActingTurn: false
  }
  expect(quietBotAnswer('```ts\nNO_REPLY', streamingRow)).toEqual({
    words: '```ts\nNO_REPLY',
    quiet: false,
    nothingToReport: false
  })
  expect(quietBotAnswer('Check `Done. NO_REPLY', streamingRow)).toEqual({
    words: 'Check `Done. NO_REPLY',
    quiet: false,
    nothingToReport: false
  })
})
