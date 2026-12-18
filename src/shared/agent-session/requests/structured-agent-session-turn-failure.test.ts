import { expect, it } from 'vitest'
import { agentSessionFailureFact } from '../failures/agent-session-failure'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import {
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

it("gives a failed turn's provider words on one redacted, bounded line, apart from its sentence", () => {
  const failedTurn = (text: string): AgentJournalRenderItem[] => [
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the turn's status rows read
    {
      itemId: 'err-1',
      turnScope: { kind: 'turn', turnItemId: 'turn-1' },
      body: {
        kind: 'status',
        tone: 'error',
        text: "Codex couldn't respond.",
        failure: agentSessionFailureFact('providerResponseFailed', {
          detail: { text, audience: 'log' }
        })
      }
    } as unknown as AgentJournalRenderItem
  ]
  const items = failedTurn('Request failed:\n  OPENAI_API_KEY=sk-live123 at /Users/ada/work/app.ts')
  expect(structuredAgentSessionTurnFailureDetail(items, 'turn-1')).toBe(
    'Request failed: OPENAI_API_KEY=[redacted] at [redacted-path]'
  )
  expect(structuredAgentSessionTurnFailureLine(items, 'turn-1')).not.toContain('Request failed')
  const providerFrame = [
    {
      ...items[0],
      body: {
        kind: 'status',
        tone: 'error',
        providerFrame: { provider: 'codex', kind: 'error', payload: {} },
        text: 'x'.repeat(900)
      }
    }
  ]
  expect(
    structuredAgentSessionTurnFailureDetail(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a raw provider error row
      providerFrame as unknown as AgentJournalRenderItem[],
      'turn-1'
    )
  ).toBe(`${'x'.repeat(512)}...`)
})
