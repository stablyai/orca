import { expect, it } from 'vitest'
import { latestStructuredAgentSessionAssistantMessage } from '../requests/structured-agent-session-latest-request'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import { projectStructuredItemsToNativeChat } from './structured-agent-session-projection'

it('hides only complete standalone Codex browser lifecycle messages', () => {
  const marker = '::browser-complete{title="Checked the browser settings"}'
  const quoted = `\`\`\`text\n${marker}\n\`\`\``
  const items = [
    ['codex:thread:turn:0', 'assistant', marker],
    ['legacy:codex:session:record', 'assistant', marker],
    ['codex:thread:turn:1', 'assistant', 'The browser settings are available.'],
    ['codex:thread:turn:2', 'assistant', quoted],
    ['codex:thread:turn:3', 'assistant', `${marker}\nExample shown above.`],
    ['codex:thread:turn:4', 'assistant', `${marker} I checked the settings.`],
    ['codex:thread:turn:5', 'user', marker],
    ['claude:session:item', 'assistant', marker]
  ] as const
  const rows: AgentJournalRenderItem[] = items.map(([itemId, role, text], index) => ({
    itemId,
    body: { kind: 'message', role, blocks: [{ type: 'text', text }] },
    revision: 1,
    sequence: index + 1,
    observedAt: 0
  }))

  expect(
    projectStructuredItemsToNativeChat(rows).map(({ id, role, blocks }) => ({ id, role, blocks }))
  ).toEqual(
    items.slice(2).map(([id, role, text]) => ({ id, role, blocks: [{ type: 'text', text }] }))
  )
  expect(latestStructuredAgentSessionAssistantMessage([rows[2]!, rows[0]!, rows[1]!])).toBe(
    'The browser settings are available.'
  )
  expect(latestStructuredAgentSessionAssistantMessage(rows.slice(0, 2))).toBe('')
})
