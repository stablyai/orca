import { expect, it } from 'vitest'
import { structuredQuestionAnswers } from './structured-agent-question-card'
import { isValidAgentSessionQuestionAnswers } from '../../../agent-session/requests/prompts/agent-session-question-answer'
import type { AgentJournalQuestion } from '../../../agent-session/journal/agent-session-journal-types'

const question: AgentJournalQuestion = {
  id: 'q1',
  question: 'Which?',
  multiSelect: false,
  options: [{ id: 'o1', label: 'Tabs (Recommended)' }],
  freeTextQuestionId: 'q1'
}

it('keeps a single-select pick and its note as separate fields, as for multi-select', () => {
  const selection = [{ indices: [0], other: 'but wider' }]

  for (const multiSelect of [false, true]) {
    const asked = { ...question, multiSelect }
    const answers = structuredQuestionAnswers([asked], selection)
    expect(answers).toEqual([{ questionId: 'q1', optionIds: ['o1'], other: 'but wider' }])
    expect(isValidAgentSessionQuestionAnswers([asked], answers!)).toBe(true)
  }
})
