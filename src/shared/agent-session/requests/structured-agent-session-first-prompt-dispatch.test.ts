import { expect, it } from 'vitest'
import {
  firstStructuredAgentSessionPrompt,
  STRUCTURED_CHAT_NAME_PROMPT_LIMIT
} from './structured-agent-session-first-prompt'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'

const PREAMBLE_HEAD =
  'You are working inside Orca, a multi-agent IDE. You are a dispatched worker.\nOrchestration instructions follow.\n\n=== CLI COMMANDS ===\n'
const PREAMBLE_FILL = 'x'
const PREAMBLE_TAIL = '\n\n=== TASK ===\n'
const TASK = 'Fix CSV export for empty rows and list the columns you kept.'

const item = (text: string): AgentJournalRenderItem =>
  ({
    itemId: 'legacy:session:step%3A1',
    revision: 1,
    sequence: 1,
    observedAt: 0,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
  }) satisfies AgentJournalRenderItem

it('names a recognized worker dispatch from its task body, while ordinary prompts and non-dispatch lookalikes keep the plain truncation path', () => {
  const dispatch = `${PREAMBLE_HEAD}${PREAMBLE_FILL.repeat(STRUCTURED_CHAT_NAME_PROMPT_LIMIT + 200)}${PREAMBLE_TAIL}${TASK}`
  expect(firstStructuredAgentSessionPrompt([item(dispatch)])).toBe(TASK)
  expect(firstStructuredAgentSessionPrompt([item('Ship now')])).toBe('Ship now')
  const lookalike = `${'z'.repeat(STRUCTURED_CHAT_NAME_PROMPT_LIMIT)}\n\n=== TASK ===\n${TASK}`
  expect(firstStructuredAgentSessionPrompt([item(lookalike)])).not.toContain('Fix CSV export')
})
