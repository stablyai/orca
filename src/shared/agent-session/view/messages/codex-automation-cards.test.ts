import { expect, it } from 'vitest'
import { agentJournalItemKey } from '../../journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../../journal/agent-session-journal-types'
import {
  withoutCodexAutomationCardBlocks,
  withoutPendingCodexAutomationCard
} from './codex-automation-cards'

let ordinal = 0
function codexKey(): string {
  return agentJournalItemKey({
    provider: 'codex',
    threadId: 'thread-1',
    turnId: 'turn-1',
    ordinal: ++ordinal
  })
}

function message(itemId: string, text: string): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence: 1,
    observedAt: 0,
    body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] }
  }
}

const idCard = '\uE200genui\uE202{"display_automation":{"id":"Automation_example"}}\uE201'
const automationIdCard =
  '\uE200genui\uE202{"display_automation":{"automation_id":"Automation_example"}}\uE201'

it('hides finished cards keyed by id or automation_id, but keeps fenced examples', () => {
  const fenced = ['~~~text', idCard, '~~~'].join('\n')
  expect(withoutCodexAutomationCardBlocks(message(codexKey(), idCard))).toBeNull()
  expect(
    withoutCodexAutomationCardBlocks(message(codexKey(), `Reminder scheduled.\n${idCard}`))
  ).toMatchObject({ body: { blocks: [{ text: 'Reminder scheduled.' }] } })
  expect(
    withoutCodexAutomationCardBlocks(
      message(codexKey(), `Reminder scheduled.\n${automationIdCard}`)
    )
  ).toMatchObject({ body: { blocks: [{ text: 'Reminder scheduled.' }] } })
  expect(withoutCodexAutomationCardBlocks(message(codexKey(), fenced))).toMatchObject({
    body: { blocks: [{ text: fenced }] }
  })
})

it('holds a streaming pending card regardless of the payload key', () => {
  expect(withoutPendingCodexAutomationCard(`Done.\n${idCard.slice(0, 24)}`)).toBe('Done.\n')
  expect(withoutPendingCodexAutomationCard(`Done.\n${automationIdCard.slice(0, 24)}`)).toBe(
    'Done.\n'
  )
})
