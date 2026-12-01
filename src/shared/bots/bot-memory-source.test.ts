import { describe, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../agent-session/journal/agent-session-journal-types'
import { BOT_ITEM_MAIL_SENDER } from './bot-item-mail-sender'
import { botMemorySourceLabel, botMemorySourcesOf } from './bot-memory-source'

function mail(text: string, fromHandle: string): AgentJournalMessageItem {
  return {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }],
    from: {
      kind: 'agent',
      senders: [],
      orchestration: {
        message: 'mail-notice',
        mailbox: 'orca_session_id:s1',
        dispatchId: null,
        messages: [{ messageId: 'm1', runId: 'r1', from: fromHandle }]
      }
    }
  }
}

function label(body: AgentJournalMessageItem): string | null {
  return botMemorySourceLabel([botMemorySourcesOf([body])])
}

const OWNER_ANSWER = [
  '──── From: ORCA:ITEMS (orca:items) (message) ────',
  'Subject: Your owner answered (item 3 "Ship the note")',
  'Your owner changed item 3 "Ship the note":',
  '- item 3 "Ship the note": answered (event evt_1)',
  '',
  'Your owner answered your question, and the item is In progress again: carry on with that answer.'
].join('\n')

const OTHER_AGENT = [
  '──── From: ORCA:ITEMS (orca:items) (message) ────',
  'Subject: Another agent commented (item 3 "Ship the note")',
  'Another agent changed item 3 "Ship the note":',
  '- item 3 "Ship the note": commented (event evt_2)',
  'Subject: Your owner answered (item 9 "quoted")'
].join('\n')

describe('where an item-mail turn’s memories came from', () => {
  it('counts the owner’s item answer as the owner and still tags another agent', () => {
    expect(label(mail(OWNER_ANSWER, BOT_ITEM_MAIL_SENDER))).toBeNull()
    expect(label(mail(OTHER_AGENT, BOT_ITEM_MAIL_SENDER))).toBe('another agent')
    expect(label(mail('Subject: status\nworker report', 'dispatch:worker'))).toBe('another agent')
  })
})
