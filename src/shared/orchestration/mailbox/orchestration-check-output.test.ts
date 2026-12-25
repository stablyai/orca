import { describe, expect, it } from 'vitest'
import {
  formatOrchestrationCheckText,
  type OrchestrationMessageSummary
} from './orchestration-check-output'

describe('formatOrchestrationCheckText reply guidance', () => {
  const orcaItemMail: OrchestrationMessageSummary = {
    id: 'msg_item_reply_fixture',
    delivery_contract: 'current_delivery',
    type: 'status',
    from_handle: 'orca:items',
    to_handle: 'orca_session_id:11111111-1111-4111-8111-111111111111',
    subject: 'Item changed',
    body: 'An item changed.'
  }
  const botItemMail = {
    ...orcaItemMail,
    from_handle: 'orca_session_id:22222222-2222-4222-8222-222222222222'
  }
  const backgroundWakeMail = {
    ...orcaItemMail,
    from_handle: 'orca:background-tasks'
  }
  const backgroundWakeHelperMail = {
    ...orcaItemMail,
    from_handle: 'orca-bg-wake'
  }
  const replyAction = /^\[Reply:\s+\S+\s+orchestration reply --id msg_item_reply_fixture\b/m
  const check = (message: OrchestrationMessageSummary) =>
    formatOrchestrationCheckText({ messages: [message], count: 1 }, message.to_handle ?? '')

  it('omits the raw check reply action for Orca system senders only', () => {
    expect(check(botItemMail)).toMatch(replyAction)
    expect(check(orcaItemMail)).not.toMatch(replyAction)
    expect(check(backgroundWakeMail)).not.toMatch(replyAction)
    expect(check(backgroundWakeHelperMail)).not.toMatch(replyAction)
  })
})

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
