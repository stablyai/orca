import { describe, expect, it } from 'vitest'
import type { AgentMessageSender } from '../../journal/agent-session-message-source'
import { BOT_ITEM_MAIL_SENDER } from '../../../bots/items/bot-item-mail-sender'
import {
  AUTOMATION_RUN_OWNER_NOTICE_SENDER,
  BACKGROUND_WAKE_SENDER,
  BOT_SIDE_CHAT_NOTICE_SENDER
} from '../../../orchestration/mailbox/background-wake-sender'
import { UNNAMED_SENDER } from '../../../orchestration/mailbox/sender-address-name'
import { foldedMailSenderLabel, isSelfNamedScriptSender } from './folded-mail-card'

function plainSender(address: string): AgentMessageSender {
  return {
    party: {
      address,
      terminalHandle: null,
      orcaSessionId: null
    },
    name: null
  }
}

describe('isSelfNamedScriptSender', () => {
  it('returns false for unnamed senders and Orca system senders', () => {
    for (const address of [
      UNNAMED_SENDER,
      BOT_ITEM_MAIL_SENDER,
      BACKGROUND_WAKE_SENDER,
      AUTOMATION_RUN_OWNER_NOTICE_SENDER,
      BOT_SIDE_CHAT_NOTICE_SENDER
    ]) {
      expect(isSelfNamedScriptSender(plainSender(address))).toBe(false)
    }
  })

  it('returns false for Orca-minted addresses and true for self-named script handles', () => {
    for (const address of [
      'dispatch:abc123',
      'run:run_123',
      'orca_session_id:12345678-1234-1234-1234-1234567890ab',
      'term_1'
    ]) {
      expect(isSelfNamedScriptSender(plainSender(address))).toBe(false)
    }
    expect(isSelfNamedScriptSender(plainSender('qa-gate'))).toBe(true)
  })
})

describe('foldedMailSenderLabel', () => {
  it('falls back instead of displaying raw unnamed or system sender addresses', () => {
    expect(foldedMailSenderLabel(plainSender(UNNAMED_SENDER), null, 'an agent')).toBe('an agent')
    expect(
      foldedMailSenderLabel(plainSender(AUTOMATION_RUN_OWNER_NOTICE_SENDER), null, 'an agent')
    ).toBe('an agent')
    expect(
      foldedMailSenderLabel(plainSender(BOT_SIDE_CHAT_NOTICE_SENDER), null, 'an agent')
    ).toBe('an agent')
  })

  it('keeps self-named script handles when no resolved name is present', () => {
    expect(foldedMailSenderLabel(plainSender('qa-gate'), null, 'an agent')).toBe('qa-gate')
  })
})
