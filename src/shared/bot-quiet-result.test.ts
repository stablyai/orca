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
    'NO_REPLYX'
  ]) {
    expect(isQuietBotResult(text)).toBe(false)
  }
})

it.each([
  ['Checked it.\n\nNO_REPLY', 'Checked it.'],
  ['Done. **NO_REPLY**', 'Done.'],
  ['NO_REPLY Checked it.', 'Checked it.'],
  ['NO_REPLY\r\nChecked it.\r\n**NO_REPLY**', 'Checked it.'],
  ['NO_REPLY\r\n\r\n**NO_REPLY**\r\n  Done.\r\n\r\nNO_REPLY\r\n**NO_REPLY**', '  Done.'],
  ['NO_REPLY\n  **NO_REPLY**\r\n\tNO_REPLY\n  Done.', '  Done.'],
  ['`NO_REPLY` is broken', '`NO_REPLY` is broken'],
  ['Use NO_REPLY when nothing needs a reply.', 'Use NO_REPLY when nothing needs a reply.'],
  ['Use NO_REPLY', 'Use NO_REPLY'],
  ['````\nNO_REPLY\n````', '````\nNO_REPLY\n````'],
  ['NO_REPLYitems', 'NO_REPLYitems'],
  ['NO_REPLY NO_REPLY', 'NO_REPLY NO_REPLY']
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
  }
  expect(quietBotAnswer('Done. NO_REPLYitems', row).words).toBe('Done. NO_REPLYitems')
  expect(quietBotAnswer('Use NO_REPLY', row).words).toBe('Use NO_REPLY')
})

it('shows partial-looking tokens after their streamed line ends', () => {
  const row = {
    botAnswer: true,
    streaming: true,
    inAutomationTurn: false,
    inActingTurn: false
  }
  for (const text of ['Done.\nNO_RE\n', 'Done. NO_RE\r\n', 'Done.\nNO_RE\n  ']) {
    expect(quietBotAnswer(text, row).words).toBe(text)
  }
  expect(quietBotAnswer('Done.\nNO_RE', row).words).toBe('Done.')
  expect(quietBotAnswer('Done.\nNO_REPLY\n', row).words).toBe('Done.')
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
  expect(isQuietBotResult('NO_REPLY\nNO_REPLY')).toBe(false)
})
