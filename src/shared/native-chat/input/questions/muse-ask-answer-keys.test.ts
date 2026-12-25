import { expect, it } from 'vitest'
import { buildMuseAskAnswerKeys } from './muse-ask-answer-keys'
import type { AskAnswerSelection } from './native-chat-ask-answer'
import type { AskQuestion } from './native-chat-ask-types'

const color: AskQuestion = {
  question: 'Color?',
  multiSelect: false,
  options: [{ label: 'Red' }, { label: 'Blue' }, { label: 'Green' }]
}
const size: AskQuestion = {
  question: 'Size?',
  multiSelect: false,
  options: [{ label: 'Small' }, { label: 'Large' }]
}
const colors: AskQuestion = { ...color, multiSelect: true }

// Every sequence was typed into a Muse Code 1.5.5 picker and gave the named answer.
it.each<[string, AskQuestion[], AskAnswerSelection[], string]>([
  ['one pick', [color], [{ indices: [1] }], '2 <enter>'],
  ['pick with a note', [color], [{ indices: [1], other: 'navy' }], '2 <tab> navy <enter> <enter>'],
  ['free text', [color], [{ indices: [], other: 'teal' }], '4 <tab> teal <enter> <enter>'],
  [
    'two questions',
    [color, size],
    [{ indices: [2] }, { indices: [1] }],
    '3 <enter> 2 <enter> <enter>'
  ],
  [
    'skipped question',
    [color, size],
    [{ indices: [] }, { indices: [1] }],
    '4 <enter> 2 <enter> <enter>'
  ],
  ['multi-select', [colors], [{ indices: [0, 2] }], '1 <enter> 3 <enter> 5 <enter> <enter>'],
  [
    'multi-select with a note',
    [colors],
    [{ indices: [0, 1], other: 'teal' }],
    '1 <enter> 2 <enter> 2 <tab> teal <enter> <enter>'
  ]
])('answers %s', (_name, questions, selections, keys) => {
  expect(
    buildMuseAskAnswerKeys({ questions }, selections)
      .map((group) => ('raw' in group ? group.raw : group.text))
      .join(' ')
      .replaceAll('\r', '<enter>')
      .replaceAll('\t', '<tab>')
  ).toBe(keys)
})
