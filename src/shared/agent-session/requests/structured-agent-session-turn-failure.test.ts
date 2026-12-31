import { expect, it } from 'vitest'
import { agentSessionFailureFact } from '../failures/agent-session-failure'
import { agentSessionFailureWords } from '../failures/agent-session-failure-words'
import type {
  AgentJournalRenderItem,
  AgentJournalStatusItem
} from '../journal/agent-session-journal-types'
import {
  structuredAgentSessionTurnFailureDetail,
  structuredAgentSessionTurnFailureEvidence,
  structuredAgentSessionTurnFailureLine
} from './structured-agent-session-turn-failure'

const EMPTY_PAYLOAD = { head: '', byteLength: 0, digest: '', truncated: false }

function turnStatus(body: AgentJournalStatusItem): AgentJournalRenderItem[] {
  return [
    {
      itemId: 'err-1',
      revision: 1,
      sequence: 1,
      observedAt: 0,
      turnScope: { kind: 'turn', turnItemId: 'turn-1' },
      body
    }
  ]
}

it("gives a failed turn's provider words on one redacted, bounded line, apart from its sentence", () => {
  const items = turnStatus({
    kind: 'status',
    tone: 'error',
    ...agentSessionFailureWords(
      agentSessionFailureFact('providerResponseFailed', {
        detail: {
          text: 'Request failed:\n  OPENAI_API_KEY=sk-live123 at /Users/ada/work/app.ts',
          audience: 'log'
        }
      }),
      { agentName: 'Codex', provider: 'codex', surface: 'row' }
    )
  })
  expect(structuredAgentSessionTurnFailureDetail(items, 'turn-1')).toBe(
    'Request failed: OPENAI_API_KEY=[redacted] at [redacted-path]'
  )
  expect(structuredAgentSessionTurnFailureLine(items, 'turn-1')).not.toContain('Request failed')
  expect(structuredAgentSessionTurnFailureEvidence(items, 'turn-1')).toMatchObject({
    factKind: 'providerResponseFailed'
  })

  const longFrame = turnStatus({
    kind: 'status',
    tone: 'error',
    providerFrame: { provider: 'codex', kind: 'error', payload: EMPTY_PAYLOAD },
    text: 'x'.repeat(900)
  })
  expect(structuredAgentSessionTurnFailureDetail(longFrame, 'turn-1')).toBe(`${'x'.repeat(512)}...`)

  const leadingNewline = turnStatus({
    kind: 'status',
    tone: 'error',
    providerFrame: { provider: 'codex', kind: 'error', payload: EMPTY_PAYLOAD },
    text: '\nProvider error'
  })
  expect(structuredAgentSessionTurnFailureLine(leadingNewline, 'turn-1')).toBe('Provider error')
  expect(structuredAgentSessionTurnFailureEvidence(leadingNewline, 'turn-1')).toEqual({
    line: 'Provider error',
    rawProviderError: true
  })
  expect(structuredAgentSessionTurnFailureDetail(leadingNewline, 'turn-1')).toBe('Provider error')

  const blankTextWithFrame = turnStatus({
    kind: 'status',
    tone: 'error',
    providerFrame: {
      provider: 'codex',
      kind: 'notification:error',
      payload: {
        head: JSON.stringify({ error: { message: 'Upstream gateway error' } }),
        byteLength: 42,
        digest: 'abc',
        truncated: false
      }
    },
    text: '   '
  })
  expect(structuredAgentSessionTurnFailureLine(blankTextWithFrame, 'turn-1')).toBe(
    'Upstream gateway error'
  )
  expect(structuredAgentSessionTurnFailureDetail(blankTextWithFrame, 'turn-1')).toBe(
    'Upstream gateway error'
  )
})

it('extracts readable error text from truncated providerFrame JSON while ignoring malformed untruncated JSON', () => {
  const frameItems = (head: string, truncated: boolean): AgentJournalRenderItem[] =>
    turnStatus({
      kind: 'status',
      tone: 'error',
      providerFrame: {
        provider: 'codex',
        kind: 'notification:error',
        payload: {
          head,
          byteLength: head.length + (truncated ? 1024 : 0),
          digest: 'abc',
          truncated
        }
      },
      ...agentSessionFailureWords(agentSessionFailureFact('providerResponseFailed'), {
        agentName: 'Codex',
        provider: 'codex',
        surface: 'row'
      })
    })

  const oversized = `{"message":"${'x'.repeat(17_000)}`
  expect(structuredAgentSessionTurnFailureDetail(frameItems(oversized, true), 'turn-1')).toBe(
    `${'x'.repeat(512)}...`
  )

  const nested =
    '{"threadId":"t1","meta":["\\"message\\":\\"fake\\""],"error":{"message":"Selected model is at capacity'
  expect(structuredAgentSessionTurnFailureDetail(frameItems(nested, true), 'turn-1')).toBe(
    'Selected model is at capacity'
  )

  const escaped =
    '{"error":{"message":"Provider said \\"quota exceeded\\"","additionalDetails":"Blocked \\"policy\\"\\nRetry\\u0021\\'
  expect(structuredAgentSessionTurnFailureDetail(frameItems(escaped, true), 'turn-1')).toBe(
    'Blocked "policy" Retry!'
  )

  const turnNested =
    '{"threadId":"t1","turn":{"id":"turn-1","status":"failed","error":{"message":"Turn error over limit'
  expect(structuredAgentSessionTurnFailureDetail(frameItems(turnNested, true), 'turn-1')).toBe(
    'Turn error over limit'
  )

  const longPathBeforeSecret = JSON.stringify({
    error: {
      message: `failed at /home/ada/${'a/'.repeat(1000)} PASSWORD="first second secret"`,
      extra: 'x'.repeat(14_000)
    }
  }).slice(0, 16_000)
  expect(
    structuredAgentSessionTurnFailureDetail(frameItems(longPathBeforeSecret, true), 'turn-1')
  ).toBe('failed at [redacted-path] PASSWORD=[redacted]')

  const truncatedCredential = '{"message":"failed: PASSWORD=\\"first second secr'
  expect(
    structuredAgentSessionTurnFailureDetail(frameItems(truncatedCredential, true), 'turn-1')
  ).toBe('failed: PASSWORD=[redacted]')

  expect(
    structuredAgentSessionTurnFailureDetail(frameItems(nested, false), 'turn-1')
  ).toBeUndefined()
})
