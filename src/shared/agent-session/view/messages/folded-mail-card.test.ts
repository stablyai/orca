import { expect, it } from 'vitest'
import type { AgentMessageSender } from '../../journal/agent-session-message-source'
import {
  AUTOMATION_RUN_OWNER_NOTICE_SENDER,
  BOT_SIDE_CHAT_NOTICE_SENDER
} from '../../../orchestration/mailbox/background-wake-sender'
import { foldedMailSenderLabel, isSelfNamedScriptSender } from './folded-mail-card'

function systemSender(address: string): AgentMessageSender {
  return {
    party: {
      address,
      terminalHandle: null,
      orcaSessionId: null
    },
    name: null
  }
}

it('treats automation and side-chat notices as system senders', () => {
  const senders = [
    systemSender(AUTOMATION_RUN_OWNER_NOTICE_SENDER),
    systemSender(BOT_SIDE_CHAT_NOTICE_SENDER)
  ]

  expect(senders.map(isSelfNamedScriptSender)).toEqual([false, false])
  expect(senders.map((sender) => foldedMailSenderLabel(sender, null, 'an agent'))).toEqual([
    'an agent',
    'an agent'
  ])
})
