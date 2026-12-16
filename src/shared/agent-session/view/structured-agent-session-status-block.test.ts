import { expect, it } from 'vitest'
import {
  CLAUDE_UNCHECKED_REPLY,
  CLAUDE_UNCHECKED_RESULT,
  CLAUDE_UNCHECKED_SENTENCE,
  claudeResultStatusRow
} from '../../native-chat/transcript/notices/claude-unchecked-actions-result.test-fixture'
import { structuredAgentSessionStatusBlock } from './structured-agent-session-status-block'

// Older hosts wrote the result frame's own text, the reply, as the error row.
function legacyRow(result: Record<string, unknown>) {
  return structuredAgentSessionStatusBlock(
    claudeResultStatusRow(result, { text: String(result.result) })
  )
}

it('reads a stored unchecked-actions row as that failure, not the reply', () => {
  const block = legacyRow(CLAUDE_UNCHECKED_RESULT)
  expect(block.text).toBe(CLAUDE_UNCHECKED_SENTENCE)
  expect(block.failure?.kind).toBe('permissionCheckUnavailable')
  expect(block.providerFrame?.payload.head).toContain(CLAUDE_UNCHECKED_REPLY)
})

it('leaves a stored API error row as written', () => {
  const block = legacyRow({
    ...CLAUDE_UNCHECKED_RESULT,
    result: 'API Error: 529 Overloaded',
    errors: []
  })
  expect(block.text).toBe('API Error: 529 Overloaded')
  expect(block.failure).toBeUndefined()
})
