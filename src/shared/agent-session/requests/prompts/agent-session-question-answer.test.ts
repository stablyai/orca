import { describe, expect, it } from 'vitest'
import type { AgentJournalQuestion } from '../../journal/agent-session-journal-types'
import {
  isAgentSessionQuestionAnswered,
  isValidAgentSessionQuestionAnswers
} from './agent-session-question-answer'

const MULTI_SELECT_QUESTION: AgentJournalQuestion = {
  id: 'q1',
  question: 'Select targets',
  options: [
    { id: 'a', label: 'A' },
    { id: 'b', label: 'B' }
  ],
  multiSelect: true,
  freeTextQuestionId: 'q1'
}

describe('agent-session-question-answer validation', () => {
  it('rejects duplicate optionIds in multi-select answers', () => {
    expect(
      isValidAgentSessionQuestionAnswers(
        [MULTI_SELECT_QUESTION],
        [{ questionId: 'q1', optionIds: ['a', 'a'] }]
      )
    ).toBe(false)

    expect(
      isValidAgentSessionQuestionAnswers(
        [MULTI_SELECT_QUESTION],
        [{ questionId: 'q1', optionIds: ['a', 'b'] }]
      )
    ).toBe(true)
  })

  it('rejects empty or whitespace-only attachment paths and does not count them as answered', () => {
    expect(
      isAgentSessionQuestionAnswered(MULTI_SELECT_QUESTION, {
        questionId: 'q1',
        optionIds: [],
        attachments: ['   ']
      })
    ).toBe(false)

    expect(
      isValidAgentSessionQuestionAnswers(
        [MULTI_SELECT_QUESTION],
        [{ questionId: 'q1', optionIds: [], attachments: [''] }]
      )
    ).toBe(false)

    expect(
      isValidAgentSessionQuestionAnswers(
        [MULTI_SELECT_QUESTION],
        [{ questionId: 'q1', optionIds: [], attachments: ['   '] }]
      )
    ).toBe(false)

    expect(
      isValidAgentSessionQuestionAnswers(
        [MULTI_SELECT_QUESTION],
        [{ questionId: 'q1', optionIds: [], attachments: ['/tmp/report.txt'] }]
      )
    ).toBe(true)
  })
})
