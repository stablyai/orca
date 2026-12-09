import { describe, expect, it } from 'vitest'
import type {
  AgentJournalApprovalItem,
  AgentJournalRenderItem,
  AgentJournalResolution
} from '../../journal/agent-session-journal-types'
import { agentPendingApproval } from './agent-session-pending-approval'

const pending: AgentJournalResolution = {
  state: 'pending',
  selectedOptionId: null,
  resolvedBy: null,
  resolvedAt: null
}

function approval(
  itemId: string,
  observedAt: number,
  body: Partial<AgentJournalApprovalItem>
): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence: observedAt,
    observedAt,
    body: {
      kind: 'approval',
      title: 'Run a command?',
      detail: null,
      options: [],
      resolution: pending,
      ...body
    }
  }
}

describe('agentPendingApproval', () => {
  it("reads a Claude shell call as its command alone, without the call's other arguments", () => {
    const detail = JSON.stringify({
      command: 'pnpm   test\n  --run',
      env: { GH_TOKEN: 'ghp_secret' },
      description: 'Run tests'
    })
    expect(
      agentPendingApproval([approval('a1', 1_700, { toolName: 'Bash', title: 'Bash', detail })])
    ).toEqual({ tool: 'Bash', summary: 'pnpm test --run', requestedAt: 1_700 })
  })

  it("names a Codex command by the prompt's title when the provider gives no tool", () => {
    expect(agentPendingApproval([approval('a1', 5, { detail: 'git push origin HEAD' })])).toEqual({
      tool: 'Run a command?',
      summary: 'git push origin HEAD',
      requestedAt: 5
    })
  })

  it('cuts a long summary to one 240-character line', () => {
    const summary = agentPendingApproval([
      approval('a1', 1, { description: `${'x'.repeat(200)}\n${'y'.repeat(100)}` })
    ])?.summary
    expect(summary).toBe(`${'x'.repeat(200)} ${'y'.repeat(38)}…`)
  })

  it('picks the earliest-recorded pending approval, keeping list order on a tie', () => {
    expect(
      agentPendingApproval([
        approval('a1', 9, { detail: 'newer' }),
        approval('a2', 3, { detail: 'older' }),
        approval('a3', 3, { detail: 'same time, later' })
      ])?.summary
    ).toBe('older')
  })

  it('skips questions and settled approvals, and is null when no approval waits', () => {
    const question: AgentJournalRenderItem = {
      itemId: 'q1',
      revision: 1,
      sequence: 1,
      observedAt: 1,
      body: { kind: 'question', question: 'Which one?', options: [], resolution: pending }
    }
    const settled = approval('a1', 2, {
      detail: 'rm -rf build',
      resolution: { ...pending, state: 'resolved', selectedOptionId: 'allow', resolvedAt: 3 }
    })
    expect(agentPendingApproval([question, settled])).toBeNull()
    expect(
      agentPendingApproval([question, settled, approval('a2', 4, { detail: 'make' })])
    ).toEqual({ tool: 'Run a command?', summary: 'make', requestedAt: 4 })
  })
})
