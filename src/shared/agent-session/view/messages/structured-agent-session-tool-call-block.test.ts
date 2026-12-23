import { describe, expect, it } from 'vitest'
import { AgentJournalItemBodySchema } from '../../journal/agent-session-journal-schemas'
import type { AgentJournalRenderItem } from '../../journal/agent-session-journal-types'
import { itemBlocks } from '../structured-agent-session-item-blocks'
import { structuredAgentSessionToolCallBlock } from './structured-agent-session-tool-call-block'

const codemode = {
  calls: [
    {
      id: 'cm/1',
      name: 'read',
      args: { path: '/tmp/a' },
      status: 'ok',
      durationMs: 4
    }
  ],
  complete: true,
  fullOutputPath: '/tmp/out.txt',
  durationMs: 42
}

it('projects codemode metadata through the journal body and paired blocks', () => {
  const body = {
    kind: 'tool-call' as const,
    name: 'codemode',
    callId: 'cm',
    input: { code: 'return 1' },
    state: 'completed' as const,
    durationMs: 42,
    codemode,
    output: { head: 'hello', byteLength: 5, digest: 'digest', truncated: false }
  }
  expect(AgentJournalItemBodySchema.parse(body)).toMatchObject({ codemode, durationMs: 42 })

  const call = structuredAgentSessionToolCallBlock(body, 'item-1')
  expect(call).toMatchObject({
    type: 'tool-call',
    name: 'codemode',
    callId: 'cm',
    state: 'completed',
    durationMs: 42,
    codemode
  })

  const item: AgentJournalRenderItem = {
    itemId: 'item-1',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body
  }
  expect(itemBlocks(item)?.blocks).toMatchObject([
    { type: 'tool-call', name: 'codemode', callId: 'cm', codemode },
    { type: 'tool-result', output: 'hello', callId: 'cm', codemode }
  ])
})

describe('codemode journal schema', () => {
  it('keeps codemode metadata on message tool-result blocks from history imports', () => {
    const parsed = AgentJournalItemBodySchema.parse({
      kind: 'message',
      role: 'tool',
      blocks: [
        {
          type: 'tool-result',
          callId: 'cm',
          output: 'hello',
          isError: true,
          codemode
        }
      ]
    })
    expect(parsed).toMatchObject({
      blocks: [{ type: 'tool-result', output: 'hello', isError: true, codemode }]
    })
  })
})
