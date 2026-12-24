import { expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../journal/agent-session-journal-types'
import { firstStructuredAgentSessionPrompt } from '../../requests/structured-agent-session-first-prompt'
import { latestStructuredAgentSessionPrompt } from '../../requests/structured-agent-session-latest-request'
import { projectStructuredItemToNativeChat } from '../structured-agent-session-projection'

function savedPrompt(...texts: string[]): AgentJournalRenderItem {
  return {
    itemId: 'claude:session:prompt',
    sequence: 1,
    revision: 1,
    observedAt: 1,
    body: { kind: 'message', role: 'user', blocks: texts.map((text) => ({ type: 'text', text })) }
  }
}

it('recovers a prompt after a clipped Claude reminder without stripping a later paste', () => {
  const item = savedPrompt(
    '<system-reminder>\nGuidance\n[Orca: output truncated — 23413 bytes total, digest 123456abcdef]',
    'Explain this log',
    '<system-reminder>example</system-reminder>'
  )
  expect(projectStructuredItemToNativeChat(item)?.blocks).toEqual([
    { type: 'text', text: 'Explain this log' },
    { type: 'text', text: '<system-reminder>example</system-reminder>' }
  ])
  expect(latestStructuredAgentSessionPrompt([item])).toBe(
    'Explain this log\n<system-reminder>example</system-reminder>'
  )
})

it('keeps text after a complete reminder in the same saved block', () => {
  const item = savedPrompt('<system-reminder>Linked sessions</system-reminder>\n\n31-40')
  expect(firstStructuredAgentSessionPrompt([item])).toBe('31-40')
  expect(projectStructuredItemToNativeChat(item)?.blocks).toEqual([{ type: 'text', text: '31-40' }])
})
