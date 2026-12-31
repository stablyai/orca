import { describe, expect, it } from 'vitest'
import {
  formatOrchestrationCheckText,
  workerQuestionHoldCommand
} from './orchestration-check-output'

describe('formatOrchestrationCheckText message text', () => {
  it('gives back code as it was sent, tabs included, and still spells out terminal controls', () => {
    const output = formatOrchestrationCheckText(
      {
        messages: [
          {
            id: 'msg_code_fixture',
            delivery_contract: 'current_delivery',
            type: 'worker_done',
            from_handle: 'term_worker',
            subject: 'patch',
            body: 'func main() {\n\tif ok {\n\t\trun()\u001b[2J\u0007\u009b31m\n\t}\n}\nkey\tvalue'
          }
        ],
        count: 1
      },
      'term_lead'
    )
    expect(output).toContain(
      [
        '[body]',
        '  func main() {',
        '  \tif ok {',
        '  \t\trun()\\x1b[2J\\x07\\x9b31m',
        '  \t}',
        '  }',
        '  key\tvalue'
      ].join('\n')
    )
  })

  it('shows the hold command only for open Run worker questions', () => {
    const question = {
      id: 'msg_q1',
      delivery_contract: 'current_delivery' as const,
      type: 'question',
      from_handle: 'dispatch:ctx_1',
      to_handle: 'run:run_1',
      subject: 'Question',
      body: 'Option A or B?'
    }
    const hold =
      "orca orchestration send --to dispatch:ctx_1 --thread-id msg_q1 --subject 'Asking the user' --body '...'"
    expect(workerQuestionHoldCommand(question, 'run:run_1')).toBe(hold)
    expect(
      workerQuestionHoldCommand({ ...question, question_status: 'answered' }, 'run:run_1')
    ).toBeUndefined()
    expect(
      workerQuestionHoldCommand({ ...question, from_handle: 'term_peer' }, 'run:run_1')
    ).toBeUndefined()
    expect(workerQuestionHoldCommand(question, 'term_coord')).toBeUndefined()

    const output = formatOrchestrationCheckText({ messages: [question], count: 1 }, 'run:run_1')
    expect(output).toContain(`[Hold while asking the user: ${hold}]`)
    const closed = formatOrchestrationCheckText(
      { messages: [{ ...question, question_status: 'closed' }], count: 1 },
      'run:run_1'
    )
    expect(closed).not.toContain('[Hold while asking the user:')
  })
})
