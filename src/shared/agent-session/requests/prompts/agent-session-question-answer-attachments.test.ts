import { expect, it } from 'vitest'
import { agentSessionProviderQuestionAnswers } from './agent-session-question-answer'

const question = {
  id: 'q1',
  question: 'Which branch?',
  options: [{ id: 'm', label: 'main' }],
  multiSelect: false,
  freeTextQuestionId: 'q1'
}

it('keeps a pick picked when it has both a note and a file', () => {
  const answer = { questionId: 'q1', optionIds: ['m'], other: 'wider', attachments: ['/tmp/a.txt'] }
  expect(agentSessionProviderQuestionAnswers([question], [answer])).toEqual([
    { questionId: 'q1', optionIds: ['m'], other: 'wider\n\nAttached file: "/tmp/a.txt"' }
  ])
})

it('writes a pick with only a file as one typed answer', () => {
  const answer = { questionId: 'q1', optionIds: ['m'], attachments: ['/tmp/a.txt'] }
  expect(agentSessionProviderQuestionAnswers([question], [answer])).toEqual([
    { questionId: 'q1', optionIds: [], other: 'main\n\nAttached file: "/tmp/a.txt"' }
  ])
})
