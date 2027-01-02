import { describe, expect, it } from 'vitest'
import type {
  AgentJournalRenderItem,
  AgentJournalToolCallItem
} from '../journal/agent-session-journal-types'
import { projectStructuredItemsToNativeChat } from './structured-agent-session-projection'

const toolRow = (body: Partial<AgentJournalToolCallItem>): AgentJournalRenderItem => ({
  itemId: 'orca:claude-tool:session:toolu_1',
  revision: 2,
  sequence: 1,
  observedAt: 1_000,
  body: {
    kind: 'tool-call',
    name: 'Bash',
    input: { command: 'ls' },
    callId: 'toolu_1',
    state: 'completed',
    ...body
  }
})

describe('structured projection of a tool call end', () => {
  it('carries the host completion time onto the row while timestamp stays the start', () => {
    const [row] = projectStructuredItemsToNativeChat([toolRow({ completedAt: 4_500 })])
    expect(row?.timestamp).toBe(1_000)
    expect(row?.completedAt).toBe(4_500)
  })

  it('leaves completedAt absent when the tool call has no host end time', () => {
    const [row] = projectStructuredItemsToNativeChat([toolRow({})])
    expect(row?.completedAt).toBeUndefined()
  })
})
