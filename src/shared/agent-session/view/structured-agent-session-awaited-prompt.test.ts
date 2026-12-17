import { describe, expect, it } from 'vitest'
import { structuredAgentSessionAwaitedPrompt } from './structured-agent-session-awaited-prompt'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'

const item = (body: AgentJournalRenderItem['body']): AgentJournalRenderItem => ({
  itemId: 'i1',
  revision: 1,
  sequence: 0,
  observedAt: 0,
  body
})

const approval = (overrides: Record<string, unknown>) =>
  item({
    kind: 'approval',
    title: 'Allow Bash?',
    detail: null,
    options: [],
    resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null },
    ...overrides
  })

describe('structuredAgentSessionAwaitedPrompt', () => {
  it('keeps a Bash sh preview whose title does not repeat it', () => {
    const status = structuredAgentSessionAwaitedPrompt([
      approval({ title: 'Allow Bash?', toolName: 'Bash', detail: 'sh -c "make check"' })
    ])
    expect(status.awaitsApproval).toEqual({ tool: 'Bash', input: 'make check' })
  })

  it('drops an input the title already names, with or without the tool prefix', () => {
    for (const [title, tool] of [
      ['bash', 'bash'],
      ['Bash pwd', 'Bash']
    ] as const) {
      const status = structuredAgentSessionAwaitedPrompt([
        approval({ title, toolName: tool, detail: 'pwd' })
      ])
      expect(status.awaitsApproval).toEqual({ tool })
    }
  })

  it('does not drop a Bash sh preview because a Grep rep row shares the tail', () => {
    // The old substring check dropped `sh` from "Allow Bash?" rows because `rep`
    // shares the tail; an exact title match never fires here.
    const status = structuredAgentSessionAwaitedPrompt([
      approval({ title: 'Allow Bash?', toolName: 'Bash', detail: 'sh -c "true"' }),
      approval({ title: 'Allow Grep?', toolName: 'Grep', detail: 'rep -n "x" src' })
    ])
    expect(status.awaitsApproval).toEqual({ tool: 'Bash', input: 'true' })
  })
})
