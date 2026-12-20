import { expect, it } from 'vitest'
import { isQuietBotResult, quietBotAnswer, quietBotAnswerBlocks } from './bot-quiet-result'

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

it('reads a marker with junk glued to its end as only the marker', () => {
  // Some models end a silent turn with stray characters fused onto the marker.
  for (const text of [
    'NO_REPLYgm',
    'NO_REPLYgm\n',
    'NO_REPLY志',
    'NO_REPLYitems',
    'NO_REPLYdone.',
    'NO_REPLYPUBLICATION',
    '**NO_REPLYgm**',
    '__NO_REPLY__',
    'NO_REPLYX'
  ]) {
    expect(isQuietBotResult(text)).toBe(true)
  }
  expect(
    quietBotAnswer('NO_REPLYgm\n', {
      botAnswer: true,
      streaming: false,
      inAutomationTurn: false,
      inActingTurn: false
    })
  ).toEqual({ quiet: true, words: '', nothingToReport: true })
})

it('reads a marker stacked over its glued variant as only the marker', () => {
  // High-throughput bots fuse a stray token onto one line and repeat the bare marker on the next.
  for (const text of [
    'NO_REPLYrefresh_thought\nNO_REPLY',
    'NO_REPLYqc\n\nNO_REPLY\n',
    '**NO_REPLY**\nNO_REPLY志\n',
    'NO_REPLY\nNO_REPLY'
  ]) {
    expect(isQuietBotResult(text)).toBe(true)
  }
  expect(
    quietBotAnswer('NO_REPLYrefresh_thought\nNO_REPLY', {
      botAnswer: true,
      streaming: false,
      inAutomationTurn: false,
      inActingTurn: false
    })
  ).toEqual({ quiet: true, words: '', nothingToReport: true })
  expect(
    quietBotAnswer('NO_REPLYrefresh_thought\nNO_REPLY', {
      botAnswer: true,
      streaming: true,
      inAutomationTurn: false,
      inActingTurn: false
    })
  ).toEqual({ quiet: false, words: '', nothingToReport: false })
})

it('reads NO_REPLY-sandwiched self-correction leaks as quiet without catching real replies', () => {
  const leaks = [
    "NO_REPLY минимал Wait — NEVER append any text to NO_REPLY! Let me make sure my entire final message is strictly `NO_REPLY`. Oops, I'm still in thinking block, so let me output strictly `NO_REPLY`.NO_REPLY",
    'NO_REPLY минимал Wait — watch out for stray text after NO_REPLY! Output strictly `NO_REPLY`.NO_REPLY минимал Wait — I accidentally wrote NO_REPLY inside thinking, let me make sure the actual final response block has strictly `NO_REPLY` and zero other characters!NO_REPLY',
    '\n\nNO_REPLY brutal wait - NO! Just NO_REPLY! Wait - let me output strictly NO_REPLY!NO_REPLY',
    "NO_REPLY — STOP!! ONLY `NO_REPLY`!NO_REPLYを進めないで！ Let's output literally ONLY `NO_REPLY`!NO_REPLYを進めます ← wait, my thought already ended before the visible message — let's make sure the visible response is literally ONLY `NO_REPLY`!NO_REPLYを進めます — oops! No, that's still in thought? Wait, check my delimiter: I'm inside thought right now. Everything after the thought tag is the visible output. Let me output literally ONLY `NO_REPLY` with zero extra characters.NO_REPLY",
    'NO_REPLY минимал Wait — output strictly NO_REPLY.\nNO_REPLY',
    'NO_REPLY минимал Wait — output strictly NO_REPLY.\r\nNO_REPLY',
    'NO_REPLY Oops, let me output NO_REPLY.NO_REPLY',
    'NO_REPLYを進めないで！ あっ、NO_REPLYだけ出力しないと。NO_REPLY'
  ]
  for (const text of leaks) {
    expect(isQuietBotResult(text), text).toBe(true)
    expect(
      quietBotAnswer(text, {
        botAnswer: true,
        streaming: false,
        inAutomationTurn: false,
        inActingTurn: false
      }),
      text
    ).toEqual({ quiet: true, words: '', nothingToReport: true })
  }

  const realReplies: [string, string][] = [
    ['Build results are recorded.\n\nNO_REPLY', 'Build results are recorded.'],
    [
      "`NO_REPLY` is Orca's silent-turn marker.\n\n- Bullet 1\n- Terminate on `NO_REPLY`",
      "`NO_REPLY` is Orca's silent-turn marker.\n\n- Bullet 1\n- Terminate on `NO_REPLY`"
    ],
    [
      'NO_REPLY is the marker bots use when no reply is needed.',
      'is the marker bots use when no reply is needed.'
    ],
    [
      'Use NO_REPLY when nothing needs a reply; otherwise skip NO_REPLY.',
      'Use NO_REPLY when nothing needs a reply; otherwise skip NO_REPLY.'
    ],
    [
      'NO_REPLY is the quiet marker; reply NO_REPLY when no message is needed.\nNO_REPLY',
      'is the quiet marker; reply NO_REPLY when no message is needed.'
    ],
    ['NO_REPLY suppresses output; only emit NO_REPLY', 'suppresses output; only emit NO_REPLY'],
    ['NO_REPLY Checked it. Done.NO_REPLY', 'Checked it. Done.'],
    [
      'NO_REPLY output rules:\n1) Emit NO_REPLY when nothing changed.\nNO_REPLY',
      'output rules:\n1) Emit NO_REPLY when nothing changed.'
    ],
    [
      'NO_REPLY rules\n---\nEmit NO_REPLY when idle.\nNO_REPLY',
      'rules\n---\nEmit NO_REPLY when idle.'
    ],
    [
      '    NO_REPLY Wait — strictly output NO_REPLY.NO_REPLY',
      '    NO_REPLY Wait — strictly output NO_REPLY.NO_REPLY'
    ],
    [
      '\tNO_REPLY Wait — strictly output NO_REPLY.NO_REPLY',
      '\tNO_REPLY Wait — strictly output NO_REPLY.NO_REPLY'
    ],
    ['    NO_REPLY output NO_REPLY.NO_REPLY', '    NO_REPLY output NO_REPLY.NO_REPLY'],
    ['NO_REPLY output NO_REPLY.NO_REPLY', 'output NO_REPLY.'],
    [
      'NO_REPLY means stay silent when nothing changed.NO_REPLY',
      'means stay silent when nothing changed.'
    ],
    [
      'NO_REPLY output rules: emit NO_REPLY when idle.NO_REPLY',
      'output rules: emit NO_REPLY when idle.'
    ],
    [
      'NO_REPLY Wait for a status change before sending NO_REPLY.\n\nNO_REPLY',
      'Wait for a status change before sending NO_REPLY.'
    ],
    [
      'NO_REPLY Wait — output strictly `NO_REPLY`.\n\nNO_REPLY',
      'Wait — output strictly `NO_REPLY`.'
    ],
    [
      'NO_REPLY output rules: only NO_REPLY is allowed when idle.NO_REPLY',
      'output rules: only NO_REPLY is allowed when idle.'
    ],
    [
      'NO_REPLY Wait for a status change before sending NO_REPLY.NO_REPLY',
      'Wait for a status change before sending NO_REPLY.'
    ],
    [
      'NO_REPLY means stay silent; never emit NO_REPLY when a user is waiting.NO_REPLY',
      'means stay silent; never emit NO_REPLY when a user is waiting.'
    ],
    [
      'NO_REPLY Wait for a status change; never emit NO_REPLY while a user is waiting.NO_REPLY',
      'Wait for a status change; never emit NO_REPLY while a user is waiting.'
    ],
    [
      'Example:\n\n    NO_REPLY Wait — output strictly `NO_REPLY`.NO_REPLY',
      'Example:\n\n    NO_REPLY Wait — output strictly `NO_REPLY`.NO_REPLY'
    ],
    ['Example:\n\n    NO_REPLY', 'Example:\n\n    NO_REPLY'],
    [
      `NO_REPLY минимал Wait — ${'x'.repeat(600)} NO_REPLY.NO_REPLY`,
      `минимал Wait — ${'x'.repeat(600)} NO_REPLY.`
    ]
  ]
  for (const [input, expected] of realReplies) {
    expect(isQuietBotResult(input), input).toBe(false)
    expect(
      quietBotAnswer(input, {
        botAnswer: true,
        streaming: false,
        inAutomationTurn: false,
        inActingTurn: false
      }),
      input
    ).toEqual({ quiet: false, words: expected, nothingToReport: false })
  }
})

it('reads a message as quiet exactly when every non-blank line is only a marker', () => {
  const onlyMarker = /^[`*_]*NO_REPLY(?:[`*_.!]*|[^\s_]\S{0,15})$/u
  const lineByLine = (message: string) => {
    const lines = message
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
    return lines.length > 0 && lines.every((line) => onlyMarker.test(line))
  }
  const pieces = ['NO_REPLY', '**', '_', 'gm', '志', ' ', '\t', '\r', '\n', '\n\n', 'x y', '.']
  let seed = 68678
  const nextPiece = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
    return pieces[(seed >>> 16) % pieces.length]!
  }
  for (let sample = 0; sample < 5000; sample++) {
    let message = ''
    for (let piece = sample % 9; piece > 0; piece--) {
      message += nextPiece()
    }
    expect(isQuietBotResult(message), JSON.stringify(message)).toBe(lineByLine(message))
  }
  expect(isQuietBotResult(`${'NO_REPLY**\n'.repeat(40)}Done.`)).toBe(false)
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
  ['Done.**NO_REPLY', 'Done.**NO_REPLY']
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

it('holds a possible inline marker while a reply is streaming', () => {
  const row = {
    botAnswer: true,
    streaming: true,
    inAutomationTurn: false,
    inActingTurn: false
  }
  for (const tail of ['NO_', 'NO_REPLY', '**NO_RE', '**NO_REPLY**']) {
    expect(quietBotAnswer(`Done. ${tail}`, row).words).toBe('Done.')
    expect(quietBotAnswer(`Done.${tail}`, row).words).toBe('Done.')
  }
  expect(quietBotAnswer('Done. NO_REPLYgm', row).words).toBe('Done.')
  expect(quietBotAnswer('Done.NO_REPLYgm', row).words).toBe('Done.')
  expect(quietBotAnswer('NO_REPLYg', row).words).toBe('')
  expect(quietBotAnswer('Done. NO_REPLY is', row).words).toBe('Done. NO_REPLY is')
  expect(quietBotAnswer('Use NO_REPLY', row).words).toBe('Use NO_REPLY')
  for (const kept of ['Check `foo.NO_', 'See "foo.NO_', 'See (foo.NO_', 'Done.NO_REPLY_']) {
    expect(quietBotAnswer(kept, row).words).toBe(kept)
  }
})

it('shows partial-looking tokens after their streamed line ends', () => {
  const row = {
    botAnswer: true,
    streaming: true,
    inAutomationTurn: false,
    inActingTurn: false
  }
  for (const text of ['Done.\nNO_RE\n', 'Done. NO_RE\r\n', 'Done.NO_RE\n', 'Done.\nNO_RE\n  ']) {
    expect(quietBotAnswer(text, row).words).toBe(text)
  }
  expect(quietBotAnswer('Done.\nNO_RE', row).words).toBe('Done.')
  expect(quietBotAnswer('Done.\nNO_REPLY\n', row).words).toBe('Done.')
  expect(quietBotAnswer('Done.NO_REPLY\n', row).words).toBe('Done.')
})

it('keeps text and attachment blocks between standalone markers', () => {
  const marker = { type: 'text', text: 'NO_REPLY' } as const
  const attachment = { type: 'image-ref', path: '/tmp/report.png' } as const
  const answer = { type: 'text', text: 'Checked it.' } as const
  expect(
    quietBotAnswerBlocks([marker, attachment, marker, answer, marker, marker], {
      botAnswer: true,
      streaming: false,
      inAutomationTurn: false,
      inActingTurn: false
    })
  ).toEqual({ blocks: [attachment, answer], nothingToReport: false })
})

it('renders repeated marker-only blocks like one marker block', () => {
  const marker = { type: 'text', text: 'NO_REPLY' } as const
  const attachment = { type: 'image-ref', path: '/tmp/report.png' } as const
  const row = {
    botAnswer: true,
    streaming: false,
    inAutomationTurn: false,
    inActingTurn: false
  }
  expect(quietBotAnswerBlocks([marker, attachment, marker], row)).toEqual({
    blocks: [attachment],
    nothingToReport: true
  })
  expect(quietBotAnswerBlocks([marker, marker], { ...row, inActingTurn: true })).toEqual({
    blocks: [],
    nothingToReport: false
  })
  expect(quietBotAnswerBlocks([marker, marker], { ...row, streaming: true })).toEqual({
    blocks: [],
    nothingToReport: false
  })
})
