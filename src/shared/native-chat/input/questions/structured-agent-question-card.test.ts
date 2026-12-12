import { expect, it } from 'vitest'
import { structuredQuestionAnswers } from './structured-agent-question-card'
import type { AgentJournalQuestion } from '../../../agent-session/journal/agent-session-journal-types'

const question: AgentJournalQuestion = {
  id: 'q1',
  question: 'Which?',
  multiSelect: false,
  options: [{ id: 'o1', label: 'Tabs (Recommended)' }],
  freeTextQuestionId: 'q1'
}

// Hosts refuse a single-select answer that carries both a pick and typed text.
it('sends a single-select pick and its note as one typed answer, and keeps them apart for multi-select', () => {
  const selection = [{ indices: [0], other: 'but wider' }]

  expect(structuredQuestionAnswers([question], selection)).toEqual([
    { questionId: 'q1', optionIds: [], other: 'Tabs, but wider' }
  ])
  expect(structuredQuestionAnswers([{ ...question, multiSelect: true }], selection)).toEqual([
    { questionId: 'q1', optionIds: ['o1'], other: 'but wider' }
  ])
})

it('keeps the picked option description in the combined answer, as a plain pick sends it', () => {
  const described = {
    ...question,
    options: [{ id: 'o1', label: 'Tabs (Recommended)', description: ' Indent with tabs. ' }]
  }

  expect(structuredQuestionAnswers([described], [{ indices: [0], other: 'but wider' }])).toEqual([
    { questionId: 'q1', optionIds: [], other: 'Tabs — Indent with tabs, but wider' }
  ])
})
