import { describe, expect, it } from 'vitest'
import { formatOrchestrationCheckText } from './orchestration-check-output'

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
})
