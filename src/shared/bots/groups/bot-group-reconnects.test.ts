import { expect, it } from 'vitest'
import { agentSessionFailureFact } from '../../agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../agent-session/failures/agent-session-failure-words'
import type {
  AgentJournalRenderItem,
  AgentJournalStatusItem
} from '../../agent-session/journal/agent-session-journal-types'
import { createStructuredQuestionProjection } from '../../native-chat/transcript/messages/structured-agent-question-projection'
import { withLatestBotGroupReconnects } from './bot-group-reconnects'

const transcript = createStructuredQuestionProjection()
const shown = (items: AgentJournalRenderItem[]) =>
  withLatestBotGroupReconnects(transcript.messages(items), items, 'codex')
const shownIds = (items: AgentJournalRenderItem[]) => shown(items).map((row) => row.id)

const payload = { head: '{}', byteLength: 2, digest: '', truncated: false }
const fallback: AgentJournalStatusItem = {
  kind: 'status',
  tone: 'warning',
  text: 'Falling back from WebSockets to HTTPS transport. request timed out',
  providerFrame: { provider: 'codex', kind: 'notification:warning', payload }
}

function retry(progress: string): AgentJournalStatusItem {
  const failure = agentSessionFailureFact('providerRetrying', {
    detail: { audience: 'person', text: `Reconnecting... ${progress}` },
    retry: { cause: 'request timed out' }
  })
  return {
    kind: 'status',
    tone: 'warning',
    liveRetryShown: true,
    ...agentSessionFailureWords(failure, { surface: 'row', agentName: 'Codex' }),
    providerFrame: { provider: 'codex', kind: 'notification:error', payload }
  }
}

function journal(bodies: AgentJournalRenderItem['body'][]): AgentJournalRenderItem[] {
  return bodies.map((body, index) => ({
    body,
    itemId: String(index),
    revision: 1,
    observedAt: index,
    sequence: index + 1,
    turnScope: { kind: 'turn', turnItemId: 'first' }
  }))
}

it('keeps the newest Codex diagnostic in a continuous run without concealing the terminal error', () => {
  const offline = retry('waiting for network')
  const closed = {
    ...fallback,
    text: 'Falling back from WebSockets to HTTPS transport. stream disconnected before completion: closed'
  }
  const items = journal([
    offline,
    offline,
    offline,
    retry('2/5'),
    retry('5/5'),
    closed,
    offline,
    retry('2/5'),
    fallback,
    offline,
    closed,
    { kind: 'status', tone: 'error', text: 'request timed out' }
  ])
  expect(shownIds(items.slice(0, 3))).toEqual(['2'])
  expect(shownIds(items)).toEqual(['10', '11'])
  expect(shown(items)[0]?.blocks[0]).toMatchObject({
    text: closed.text,
    providerFrame: fallback.providerFrame
  })
})

it('keeps lookalikes separate and never attributes a fallback to another run, agent or turn', () => {
  const items = journal([
    fallback,
    retry('2/5'),
    retry('3/5'),
    fallback,
    retry('2/5'),
    fallback,
    retry('2/5'),
    fallback,
    { ...fallback, text: 'A separate warning' },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: fallback.text }] },
    retry('2/5'),
    fallback
  ])
  items[3]!.agentId = 'child'
  items[5]!.attempt = 2
  items[7]!.turnScope = { kind: 'turn', turnItemId: 'second' }
  expect(shownIds(items)).toEqual(['0', '2', '3', '4', '5', '6', '7', '8', '9', '11'])
})
