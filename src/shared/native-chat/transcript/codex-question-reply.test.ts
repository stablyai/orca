import { expect, it } from 'vitest'
import { formatCodexQuestionReplyText } from './codex-question-reply'

const REPLY = `<send_user_message_question_reply>
[{"questionItemId":"[\\"request_user_input_async\\",\\"call_demo\\",0]","question":"Which branch should I use?","answer":"Use the release branch."},{"questionItemId":"[\\"request_user_input_async\\",\\"call_demo\\",1]","question":"Which tests should I run?","answer":"Run the unit tests first."}]
</send_user_message_question_reply>`

it('turns each Codex question reply into a quote above its answer', () => {
  expect(formatCodexQuestionReplyText(REPLY)).toBe(
    '> Which branch should I use?\n\nUse the release branch.\n\n> Which tests should I run?\n\nRun the unit tests first.'
  )
})

it('quotes every line of a question split by a bare carriage return', () => {
  const reply = `<send_user_message_question_reply>
${JSON.stringify([{ question: 'First line\rSecond line', answer: 'Answer' }])}
</send_user_message_question_reply>`
  expect(formatCodexQuestionReplyText(reply)).toBe('> First line\n> Second line\n\nAnswer')
})

it('closes an answer\'s unclosed code fence before the next question', () => {
  const reply = `<send_user_message_question_reply>
${JSON.stringify([
  { question: 'First?', answer: '```ts\nconst value = 1' },
  { question: 'Second?', answer: 'Second answer' }
])}
</send_user_message_question_reply>`
  expect(formatCodexQuestionReplyText(reply)).toBe(
    '> First?\n\n```ts\nconst value = 1\n```\n\n> Second?\n\nSecond answer'
  )
})

it('preserves a balanced list-prefixed code fence without adding another closer', () => {
  const answer = '- ```ts\n  const value = 1\n  ```'
  const reply = `<send_user_message_question_reply>
${JSON.stringify([{ question: 'List code?', answer }])}
</send_user_message_question_reply>`
  expect(formatCodexQuestionReplyText(reply)).toBe(`> List code?\n\n${answer}`)
})

it.each([
  ['plain text', 'just a normal message'],
  ['incomplete wrapper', `<send_user_message_question_reply>\n[{"question":"Q"}]`],
  ['malformed JSON', '<send_user_message_question_reply>{oops}</send_user_message_question_reply>'],
  [
    'missing answer',
    '<send_user_message_question_reply>[{"question":"Q","answer":""}]</send_user_message_question_reply>'
  ]
])('keeps %s unchanged', (_name, text) => {
  expect(formatCodexQuestionReplyText(text)).toBe(text)
})
