import { expect, it } from 'vitest'
import { ANTIGRAVITY_ACP_DIALECT } from '../../../../main/acp/acp-dialects/antigravity-dialect'
import { antigravityExecutorErrorWords } from '../../../../main/acp/acp-dialects/antigravity-executor-error'
import { AcpTurnFailures } from '../../../../main/acp/timeline/acp-turn-failures'
import { createClaudeJournalTranslator } from '../../../../main/claude/structured/journal/claude-structured-journal-translation'
import { CodexTurnFailures } from '../../../../main/codex/structured/journal/codex-turn-failures'
import {
  agentSessionFailureFact,
  type AgentSessionFailureKind
} from '../../../agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../agent-session/failures/agent-session-failure-words'
import type { AgentJournalRenderItem } from '../../../agent-session/journal/agent-session-journal-types'
import { latestNativeChatTransientNetworkCut } from './native-chat-transient-network-cut'

const now = 1_800_000_000_000
const turn: AgentJournalRenderItem = {
  itemId: 'turn',
  sequence: 1,
  revision: 0,
  observedAt: now,
  body: { kind: 'turn', turnId: 'turn', state: 'completed', outcome: 'failure', completedAt: now }
}

function diagnostic(body: AgentJournalRenderItem['body']): AgentJournalRenderItem {
  return {
    itemId: 'diagnostic',
    sequence: 2,
    revision: 0,
    observedAt: now,
    turnScope: { kind: 'turn', turnItemId: 'turn' },
    body
  }
}

function error(text: string, kind?: AgentSessionFailureKind): AgentJournalRenderItem {
  return diagnostic(
    kind
      ? {
          kind: 'status',
          ...agentSessionFailureWords(
            agentSessionFailureFact(kind, { detail: { text, audience: 'log' } }),
            { surface: 'row' }
          )
        }
      : { kind: 'status', tone: 'error', text }
  )
}

it('honors Claude result status codes even when the displayed error quotes an MCP network failure', () => {
  function claudeCut(fields: Record<string, unknown>) {
    const rows: AgentJournalRenderItem[] = []
    const journal = createClaudeJournalTranslator({
      sink: {
        appendItem: (_, body) => {
          if (body.kind === 'status' && body.providerFrame?.kind === 'message:result:success') {
            rows.push(diagnostic(body))
          }
        },
        appendTombstone: () => {},
        publish: () => {}
      }
    })
    const send = (message: Record<string, unknown>, startsTurn?: true) =>
      journal.handle({
        type: 'message',
        sessionId: 'orca',
        observedAt: now,
        message: { session_id: 'claude-session', parent_tool_use_id: null, ...message },
        ...(startsTurn ? { startsTurn } : {})
      })
    send(
      {
        type: 'user',
        uuid: 'prompt-1',
        message: { role: 'user', content: [{ type: 'text', text: 'hi' }] }
      },
      true
    )
    send({
      type: 'result',
      subtype: 'success',
      is_error: true,
      terminal_reason: 'api_error',
      result: 'MCP fetch failed',
      user_message_uuid: 'prompt-1',
      num_turns: 1,
      ...fields
    })
    expect(rows).toHaveLength(1)
    return latestNativeChatTransientNetworkCut([turn, ...rows], [], null, now)
  }

  expect(claudeCut({ result: "API Error: Can't reach the API server (ENOTFOUND)" })).toEqual({
    turnItemId: 'turn',
    turnEndedAt: now
  })
  for (const status of [400, 401, 403, 404, 422]) {
    expect.soft(claudeCut({ api_error_status: status }), String(status)).toBeNull()
  }
  expect.soft(claudeCut({ apiErrorStatus: 403 })).toBeNull()
  expect.soft(claudeCut({ api_error_status: 400, extra: 'x'.repeat(20_000) })).toBeNull()
})

it('reads terminal Codex errors from either notification without matching tool output', () => {
  const rows: AgentJournalRenderItem[] = []
  const failures = new CodexTurnFailures({
    activeTurn: () => 'turn',
    receivedAt: () => now,
    append: (_, __, frame) => {
      rows.push(diagnostic(frame.body))
      return { accepted: true }
    }
  })
  const message = 'stream idle timeout: ECONNRESET'
  const payload = { turnId: 'turn', error: { message }, willRetry: false }
  failures.appendTerminal('notification:error', payload, payload, 'thread')
  const complete = (error: object) =>
    failures.appendCompletion(
      {
        turn: {
          id: 'turn',
          status: 'failed',
          error,
          items: [{ type: 'commandExecution', aggregatedOutput: message }]
        }
      },
      'thread',
      () => {}
    )
  complete({ message })
  complete({ message, additionalDetails: 'x'.repeat(20_000) })
  complete({ message: 'provider rejected the request' })
  const codexErrorInfo = { responseTooManyFailedAttempts: { httpStatusCode: 400 } }
  complete({ message, codexErrorInfo })
  complete({ message, codexErrorInfo, additionalDetails: 'x'.repeat(20_000) })
  complete({ message: 'PERMISSION_DENIED', additionalDetails: message })
  const cut = { turnItemId: 'turn', turnEndedAt: now }
  expect(
    rows.map((row) => latestNativeChatTransientNetworkCut([turn, row], [], null, now))
  ).toEqual([cut, cut, cut, null, null, null, null])
})

it('honors a Google rejection even when the displayed Antigravity message quotes a failed MCP fetch', () => {
  const words = antigravityExecutorErrorWords(
    '\u26a0 agent executor error: generating and executing: Error 400, Message: MCP fetch failed, Status: INVALID_ARGUMENT'
  )
  const failures = new AcpTurnFailures(
    'thread',
    ANTIGRAVITY_ACP_DIALECT,
    'Antigravity',
    () => 'turn'
  )
  const [event] = failures.ended('turn', { stopReason: 'error', at: now, ...words })
  if (event?.type !== 'item.update' || event.body.kind !== 'status') {
    throw new Error('Expected an Antigravity failure row')
  }
  expect(event.body.text).toContain('MCP fetch failed')
  expect(
    latestNativeChatTransientNetworkCut([turn, diagnostic(event.body)], [], null, now)
  ).toBeNull()
})

it('recognizes transport failures even when only the structured provider detail identifies the outage', () => {
  for (const row of [
    error('There was a network issue connecting to the server, please try again.'),
    error("Can't reach the API server"),
    error('fetch failed: getaddrinfo ENOTFOUND', 'providerResponseFailed'),
    error('proxyconnect tcp: net/http: TLS handshake timeout', 'providerUnavailable'),
    error('failed to construct executor: plan model not specified', 'providerExited'),
    error('UNAVAILABLE (code 14)'),
    error('proxyconnect tcp: 407 connection error'),
    error('connect ECONNREFUSED 127.0.0.1:443'),
    error('sign-in service unreachable', 'antigravityAuthUnreachable')
  ]) {
    expect(latestNativeChatTransientNetworkCut([turn, row], [], null, now)).toEqual({
      turnItemId: 'turn',
      turnEndedAt: now
    })
  }
})

it('never overrides a final refusal, stop or child failure with an earlier network error', () => {
  for (const row of [
    error('HTTP 400 invalid_request: fetch failed'),
    error('HTTP 403 connection error'),
    ...[400, 401, 403, 404, 422].map((code) => error(`${code} MCP tool returned ECONNREFUSED`)),
    error('INVALID_ARGUMENT: MCP fetch failed'),
    error('UNAUTHENTICATED: ECONNRESET'),
    error('invalid_request_error: ECONNREFUSED'),
    error('HTTP 401', 'antigravityAuthUnreachable'),
    error('ECONNRESET', 'usageLimitReached'),
    error('ECONNRESET', 'notSignedIn'),
    error('ECONNRESET', 'cancelled'),
    error('ECONNRESET', 'hostStopped'),
    {
      ...error(''),
      body: {
        kind: 'status' as const,
        text: 'fetch failed',
        tone: 'error',
        orcaStop: { cause: 'shutdown' }
      }
    }
  ]) {
    expect(
      latestNativeChatTransientNetworkCut([turn, error('fetch failed'), row], [], null, now)
    ).toBeNull()
  }
  expect(
    latestNativeChatTransientNetworkCut(
      [turn, { ...error('fetch failed'), agentId: 'child' }],
      [],
      null,
      now
    )
  ).toBeNull()
})

it('leaves stale or superseded failures alone even before a pending send has a user row', () => {
  const items = [turn, error('stream idle timeout: context deadline exceeded')]
  const user: AgentJournalRenderItem = {
    ...turn,
    itemId: 'new',
    sequence: 3,
    body: { kind: 'message', role: 'user', blocks: [] }
  }
  expect(latestNativeChatTransientNetworkCut([...items, user], [], null, now)).toBeNull()
  expect(
    latestNativeChatTransientNetworkCut(
      items,
      [{ clientMessageId: 'new', dispatchState: 'pending' }],
      null,
      now
    )
  ).toBeNull()
  expect(latestNativeChatTransientNetworkCut(items, [], null, now + 86_400_001)).toBeNull()
})
