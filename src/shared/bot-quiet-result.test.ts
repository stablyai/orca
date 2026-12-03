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
  ['NO_REPLY Checked it.', 'Checked it.'],
  ['NO_REPLY\r\nChecked it.\r\n**NO_REPLY**', 'Checked it.'],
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

it('keeps text and attachment blocks between standalone markers', () => {
  const marker = { type: 'text', text: 'NO_REPLY' } as const
  const attachment = { type: 'image-ref', path: '/tmp/report.png' } as const
  const answer = { type: 'text', text: 'Checked it.' } as const
  expect(
    quietBotAnswerBlocks([marker, attachment, answer, marker], {
      botAnswer: true,
      streaming: false,
      inAutomationTurn: false,
      inActingTurn: false
    })
  ).toEqual({ blocks: [attachment, answer], nothingToReport: false })
})
