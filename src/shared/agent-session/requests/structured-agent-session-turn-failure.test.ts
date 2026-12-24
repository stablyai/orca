import { expect, it } from 'vitest'
import { CODEX_JOURNAL_ADMITTED } from '../../../main/codex/structured/journal/codex-structured-journal-contracts'
import { CodexTurnFailures } from '../../../main/codex/structured/journal/codex-turn-failures'
import { agentSessionFailureFact } from '../failures/agent-session-failure'
import { agentSessionFailureWords } from '../failures/agent-session-failure-words'
import type {
  AgentJournalRenderItem,
  AgentJournalStatusItem
} from '../journal/agent-session-journal-types'
import {
  structuredAgentSessionFailureDetail,
  structuredAgentSessionRefusalLine,
  structuredAgentSessionTurnFailureDetail,
  structuredAgentSessionTurnFailureLine
} from './structured-agent-session-turn-failure'

it('names the provider detail once, whether or not the sentence already quotes it', () => {
  const line = (fact: ReturnType<typeof agentSessionFailureFact>) =>
    structuredAgentSessionRefusalLine(fact, 'Codex')
  expect(
    line(
      agentSessionFailureFact('providerRejected', {
        detail: { text: 'Model gpt-x is not available.', audience: 'person' }
      })
    )
  ).toBe("Codex didn't accept this message: Model gpt-x is not available.")
  expect(
    line(
      agentSessionFailureFact('providerRejected', {
        detail: { text: 'Provider error:\nmodel gpt-x is not available', audience: 'person' }
      })
    )
  ).toBe("Codex didn't accept this message: Provider error: model gpt-x is not available.")
  expect(
    line(
      agentSessionFailureFact('modelUnavailable', { detail: { text: 'gpt-9', audience: 'log' } })
    )
  ).toBe("Codex couldn't use gpt-9. Pick another model and send again.")
  expect(
    line(
      agentSessionFailureFact('startFailed', {
        detail: { text: 'boot failed: NOTION_TOKEN=ntn_abc123', audience: 'log' }
      })
    )
  ).toBe("Codex couldn't start: boot failed: NOTION_TOKEN=[redacted]")
  expect(
    line(
      agentSessionFailureFact('startFailed', {
        failedMcpServer: 'feishu-docs',
        detail: {
          text: 'mcp-client(feishu-docs): initial connection or tool synchronization failed',
          audience: 'log'
        }
      })
    )
  ).toBe(
    "The feishu-docs MCP server failed to connect. Reconnect it or remove it. Codex couldn't start: mcp-client(feishu-docs): initial connection or tool synchronization failed"
  )
})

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

it('reads provider error text from Codex providerFrame, not a rejected model name, and keeps notSignedIn detail-free', () => {
  const codexRow = (
    kind: 'notification:error' | 'notification:turn/completed',
    error: Record<string, unknown>,
    factDetail?: string
  ): AgentJournalRenderItem[] => {
    const rows: AgentJournalStatusItem[] = []
    const failures = new CodexTurnFailures({
      activeTurn: () => 'turn-1',
      append: (_threadId, _payload, frame) => {
        rows.push(frame.body)
        return CODEX_JOURNAL_ADMITTED
      }
    })
    if (kind === 'notification:turn/completed') {
      failures.appendCompletion(
        { threadId: 'thread-1', turn: { id: 'turn-1', status: 'failed', error } },
        'thread-1',
        () => {}
      )
    } else {
      const payload = { threadId: 'thread-1', turnId: 'turn-1', willRetry: false, error }
      failures.appendTerminal(kind, payload, payload, 'thread-1')
    }
    expect(rows).toHaveLength(1)
    expect(rows[0].failure?.detail?.text).toBe(factDetail)
    return turnStatus(rows[0])
  }

  expect(
    structuredAgentSessionTurnFailureDetail(
      codexRow('notification:error', {
        message: 'Selected model is at capacity. Please try a different model.',
        codexErrorInfo: 'serverOverloaded',
        additionalDetails: null
      }),
      'turn-1'
    )
  ).toBe('Selected model is at capacity. Please try a different model.')

  expect(
    structuredAgentSessionTurnFailureDetail(
      codexRow('notification:turn/completed', {
        message: 'Request failed:\n  OPENAI_API_KEY=sk-live123 at /Users/ada/work/app.ts',
        codexErrorInfo: 'other',
        additionalDetails: null
      }),
      'turn-1'
    )
  ).toBe('Request failed: OPENAI_API_KEY=[redacted] at [redacted-path]')

  expect(
    structuredAgentSessionTurnFailureDetail(
      codexRow('notification:error', {
        message: 'Policy refusal',
        codexErrorInfo: 'cyberPolicy',
        additionalDetails: 'Request blocked by safety policy'
      }),
      'turn-1'
    )
  ).toBe('Request blocked by safety policy')

  expect(
    structuredAgentSessionTurnFailureDetail(
      codexRow('notification:error', {
        message: 'Invalid token sk-secret',
        codexErrorInfo: 'unauthorized',
        additionalDetails: null
      }),
      'turn-1'
    )
  ).toBeUndefined()

  const missingModel = 'The model `gpt-6` does not exist or you do not have access to it.'
  expect(
    structuredAgentSessionTurnFailureDetail(
      codexRow(
        'notification:error',
        { message: missingModel, codexErrorInfo: 'modelNotFound', additionalDetails: null },
        'gpt-6'
      ),
      'turn-1'
    )
  ).toBe(missingModel)

  const bearerToken = 'a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6'
  expect(
    structuredAgentSessionTurnFailureDetail(
      turnStatus({
        kind: 'status',
        tone: 'error',
        ...agentSessionFailureWords(
          agentSessionFailureFact('providerResponseFailed', {
            detail: { text: `Request failed: access_token: Bearer ${bearerToken}`, audience: 'log' }
          }),
          { agentName: 'Codex', provider: 'codex', surface: 'row' }
        )
      }),
      'turn-1'
    )
  ).toBe('Request failed: access_token=[redacted]')

  const notSignedInFact = agentSessionFailureFact('notSignedIn', {
    detail: { text: 'OAuth token has expired.', audience: 'log' }
  })
  expect(structuredAgentSessionFailureDetail(notSignedInFact)).toBeUndefined()
  expect(
    structuredAgentSessionFailureDetail(
      agentSessionFailureFact('providerRejected', {
        detail: { text: 'Model gpt-x is not available.', audience: 'person' }
      })
    )
  ).toBe('Model gpt-x is not available.')
  expect(
    structuredAgentSessionTurnFailureDetail(
      [
        ...turnStatus({
          kind: 'status',
          tone: 'error',
          ...agentSessionFailureWords(
            agentSessionFailureFact('providerResponseFailed', {
              detail: { text: 'Earlier provider error', audience: 'log' }
            }),
            { agentName: 'Claude', provider: 'claude', surface: 'row' }
          )
        }),
        ...turnStatus({
          kind: 'status',
          tone: 'error',
          ...agentSessionFailureWords(notSignedInFact, {
            agentName: 'Claude',
            provider: 'claude',
            surface: 'row'
          })
        })
      ],
      'turn-1'
    )
  ).toBeUndefined()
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
