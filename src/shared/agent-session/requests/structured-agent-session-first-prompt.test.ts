import { expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../journal/agent-session-journal-types'
import { firstStructuredAgentSessionPrompt } from './structured-agent-session-first-prompt'

it('spends the naming budget on the task only for an attributed worker dispatch', () => {
  const preamble = 'You are working inside Orca, a multi-agent IDE.\nquote === TASK === decoy'
  const task = `Fix CSV export\n${'文'.repeat(3984)}`
  const text = `${preamble}\n=== TASK ===\n${task}🚀tail`
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }]
  }
  const item = { itemId: 'request', sequence: 1, revision: 1, observedAt: 1, body }
  expect(firstStructuredAgentSessionPrompt([item])).toBe(text.slice(0, 4000))

  body.from = {
    kind: 'agent',
    senders: [],
    orchestration: {
      message: 'task',
      runId: 'run_cccccccccccc',
      taskId: 'task_aaaaaaaaaaaa',
      dispatchId: 'ctx_bbbbbbbbbbbb'
    }
  }
  expect(firstStructuredAgentSessionPrompt([item])).toBe(task)
})
