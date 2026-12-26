import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../native-chat-types'
import {
  aggregateAsyncQuestionsWithSteps,
  asyncQuestionOccurrenceId,
  scanPendingAsks
} from './native-chat-ask'
import { CODEX_ASYNC_QUESTION_TOOL } from './questions/codex-async-question-input'

function asyncAsk(id: string, titles: string[]): NativeChatMessage {
  return {
    id,
    role: 'assistant',
    timestamp: 1,
    source: 'transcript',
    blocks: [
      {
        type: 'tool-call',
        name: CODEX_ASYNC_QUESTION_TOOL,
        callId: `call-${id}`,
        input: { questions: titles.map((title) => ({ title })) }
      }
    ]
  }
}

describe('aggregateAsyncQuestionsWithSteps', () => {
  it('locates the clicked row by its own question object, past filtered rows and duplicate text', () => {
    const messages = [
      asyncAsk('row-a', ['Ship it?', 'Which build?']),
      asyncAsk('row-x', ['Hidden question?']),
      asyncAsk('row-b', ['Ship it?', 'Which channel?'])
    ]
    const scan = scanPendingAsks(messages)
    const scope = 'scope'
    const hiddenRow = scan.contributors.find((row) => row.sourceRowId === 'row-x')!
    const { prompt, stepForRow } = aggregateAsyncQuestionsWithSteps(
      scan.contributors,
      scope,
      new Set([asyncQuestionOccurrenceId(scope, hiddenRow)])
    )

    expect(prompt?.questions.map((question) => question.question)).toEqual([
      'Ship it?',
      'Which build?',
      'Ship it?',
      'Which channel?'
    ])
    expect(stepForRow('row-b')).toBe(2)
    expect(stepForRow('row-a')).toBe(0)
    expect(stepForRow('row-x')).toBeNull()
    expect(stepForRow('missing-row')).toBeNull()
  })
})
