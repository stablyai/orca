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

it('hides web-search citations, but keeps code examples and unknown refs', () => {
  const one = '\uE200cite\uE202turn3search0\uE201'
  const several = '\uE200cite\uE202turn3search0\uE202turn12view1\uE201'
  const kept = `\`${one}\`\n\n\`\`\`\n${one}\n\`\`\`\n\n\uE200cite\uE202notes.md\uE201`
  expect(
    withoutCodexAutomationCardBlocks(
      message(codexKey(), `Answer.${one} More${several}.\n${several}\n${kept}`)
    )
  ).toMatchObject({ body: { blocks: [{ text: `Answer. More.\n${kept}` }] } })
})

it('holds a citation at every point while it streams', () => {
  const citation = '\uE200cite\uE202turn3search0\uE202turn12view1'
  for (let end = 1; end <= citation.length; end++) {
    expect(withoutPendingCodexAutomationCard(`Answer.${citation.slice(0, end)}`)).toBe('Answer.')
  }
  expect(withoutPendingCodexAutomationCard(`\`${citation}`)).toBe('`')
  expect(withoutPendingCodexAutomationCard('Answer.\uE200cited')).toBe('Answer.\uE200cited')
})

it('hides the DisplayAutomation widget as it streams and finishes, preserving other widgets', () => {
  const widget = '\uE200genui\uE202{"widget":"DisplayAutomation"}\uE201'
  const other = '\uE200genui\uE202{"widget":"DisplayAutomationPreview"}\uE201'
  expect(
    withoutCodexAutomationCardBlocks(message(codexKey(), `Done.\n${widget}\n${other}`))
  ).toMatchObject({ body: { blocks: [{ text: `Done.\n${other}` }] } })
  for (let end = 1; end < widget.length; end++) {
    expect(withoutPendingCodexAutomationCard(`Done.\n${widget.slice(0, end)}`)).toBe('Done.\n')
  }
})
