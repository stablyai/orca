import { expect, it } from 'vitest'
import { agentSessionFailureFact } from '../failures/agent-session-failure'
import type {
  AgentJournalRenderItem,
  AgentJournalStatusItem
} from '../journal/agent-session-journal-types'
import { CodexTurnFailures } from '../../../main/codex/structured/journal/codex-turn-failures'
import { createClaudeJournalTranslator } from '../../../main/claude/structured/journal/claude-structured-journal-translation'
import {
  structuredAgentSessionRefusalLine,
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

it('names Codex, includes capacity detail, and redacts secrets from a real Codex serverOverloaded frame', () => {
  const appended: AgentJournalStatusItem[] = []
  const failures = new CodexTurnFailures({
    activeTurn: () => 'turn-1',
    append: (_threadId, _payload, frame) => {
      appended.push(frame.body)
      return { accepted: true }
    }
  })
  const payload = {
    turnId: 'turn-1',
    willRetry: false,
    error: {
      message:
        'Selected model is at capacity. Please try a different model. OPENAI_API_KEY=sk-proj-secret123 at /Users/alice/secret/config.json',
      codexErrorInfo: 'serverOverloaded'
    }
  }
  failures.appendTerminal('notification:error', payload, payload, 'thread-1')
  expect(appended).toHaveLength(1)
  // Chat row sentence itself stays unchanged because detail audience is 'log'.
  expect(appended[0]?.text).toBe(
    "Codex couldn't respond because the service is busy. Pick another model, or wait a little and send again."
  )
  expect(appended[0]?.failure?.detail?.audience).toBe('log')
  const items: AgentJournalRenderItem[] = [
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields structuredAgentSessionTurnFailureLine reads
    {
      itemId: 'status-1',
      turnScope: { kind: 'turn', turnItemId: 'turn-1' },
      body: appended[0]
    } as unknown as AgentJournalRenderItem
  ]
  const line = structuredAgentSessionTurnFailureLine(items, 'turn-1', 'Codex')
  expect(line).toContain('Codex')
  expect(line).toContain('Codex said: Selected model is at capacity. Please try a different model.')
  expect(line).not.toContain('sk-proj-secret123')
  expect(line).not.toContain('/Users/alice/secret')
})

it('preserves Claude api_error detail as log audience without changing the Chat row sentence', () => {
  const appended: AgentJournalStatusItem[] = []
  const translator = createClaudeJournalTranslator({
    sink: {
      appendItem: (_identity, body) => {
        if (body.kind === 'status' && body.tone === 'error') {
          appended.push(body)
        }
      },
      appendTombstone: () => {},
      publish: () => {}
    }
  })
  translator.handle({
    type: 'message',
    sessionId: 'claude-session-1',
    message: {
      type: 'assistant',
      session_id: 'claude-session-1',
      uuid: 'err-uuid-1',
      api_error: 'API Error: 529 overloaded_error',
      message: {
        role: 'assistant',
        content: []
      }
    }
  })
  translator.dispose()
  expect(appended).toHaveLength(1)
  expect(appended[0]?.text).toBe("Claude didn't accept this message.")
  expect(appended[0]?.failure?.detail).toEqual({
    text: 'API Error: 529 overloaded_error',
    audience: 'log'
  })
  const items: AgentJournalRenderItem[] = [
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields structuredAgentSessionTurnFailureLine reads
    {
      itemId: 'status-claude-1',
      turnScope: { kind: 'turn', turnItemId: 'turn-c1' },
      body: appended[0]
    } as unknown as AgentJournalRenderItem
  ]
  expect(structuredAgentSessionTurnFailureLine(items, 'turn-c1', 'Claude')).toBe(
    "Claude didn't accept this message. Claude said: API Error: 529 overloaded_error"
  )
})

it('prefers the providerRejected failure row over messageBody when a Claude api_error carries text', () => {
  const appended: AgentJournalRenderItem['body'][] = []
  const translator = createClaudeJournalTranslator({
    sink: {
      appendItem: (_identity, body) => {
        appended.push(body)
      },
      appendTombstone: () => {},
      publish: () => {}
    }
  })
  const errorText =
    'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}'
  translator.handle({
    type: 'message',
    sessionId: 'claude-session-2',
    message: {
      type: 'assistant',
      session_id: 'claude-session-2',
      uuid: 'err-uuid-2',
      api_error: 'overloaded_error',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: errorText }]
      }
    }
  })
  translator.dispose()
  expect(appended.filter((body) => body.kind === 'message')).toHaveLength(0)
  const statuses = appended.filter((body): body is AgentJournalStatusItem => body.kind === 'status')
  expect(statuses).toHaveLength(1)
  const status = statuses[0]
  expect(status?.tone).toBe('error')
  expect(status?.text).toBe("Claude didn't accept this message.")
  expect(status?.failure?.kind).toBe('providerRejected')
  expect(status?.failure?.detail).toEqual({
    text: errorText,
    audience: 'log'
  })
  const items: AgentJournalRenderItem[] = [
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields structuredAgentSessionTurnFailureLine reads
    {
      itemId: 'status-claude-2',
      turnScope: { kind: 'turn', turnItemId: 'turn-c2' },
      body: status
    } as unknown as AgentJournalRenderItem
  ]
  expect(structuredAgentSessionTurnFailureLine(items, 'turn-c2', 'Claude')).toBe(
    `Claude didn't accept this message. Claude said: ${errorText}`
  )
})
