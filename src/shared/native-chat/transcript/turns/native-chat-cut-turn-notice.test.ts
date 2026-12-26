import { expect, it } from 'vitest'
import { STALE_SESSION_ROW_PREFIX } from '../../../agent-session/lifecycle/stopping/agent-session-stop-row-identity'
import { agentJournalItemKey } from '../../../agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../agent-session/journal/agent-session-journal-types'
import { withNativeChatCutTurnNotices } from './native-chat-cut-turn-notice'

const key = (clientMessageId: string) => agentJournalItemKey({ provider: 'orca', clientMessageId })
const history = (rows: [string, AgentJournalItemBody][]): AgentJournalRenderItem[] =>
  rows.map(([id, body], sequence) => ({
    itemId: key(id),
    revision: 0,
    sequence,
    observedAt: sequence,
    body
  }))
const turn = (
  turnId: string,
  state: 'interrupted' | 'running',
  userItemId?: string
): AgentJournalItemBody => ({ kind: 'turn', turnId, state, userItemId })
const go = (accountMove?: true): AgentJournalItemBody => ({
  kind: 'message',
  role: 'user',
  origin: 'restart-continuation',
  accountMove,
  blocks: [{ type: 'text', text: 'go on' }]
})
const added = (rows: [string, AgentJournalItemBody][]) => {
  const items = history(rows)
  return withNativeChatCutTurnNotices(items).length - items.length
}

it('explains only the cut directly before the turn an account move opened', () => {
  const moved: [string, AgentJournalItemBody][] = [
    ['cut', turn('cut', 'interrupted')],
    ['go', go(true)],
    ['next', turn('next', 'running', key('go'))]
  ]
  expect(added(moved)).toBe(0)
  expect(added([['older', turn('older', 'interrupted')], ...moved])).toBe(1)
})

it('leaves the turn a plain restart cut as it was, with and without its stored row', () => {
  const stopped: AgentJournalItemBody = { kind: 'status', text: 'stopped', tone: 'error' }
  const next: [string, AgentJournalItemBody][] = [
    ['go', go()],
    ['next', turn('next', 'running', key('go'))]
  ]
  expect(added([['cut', turn('cut', 'interrupted')], ...next])).toBe(1)
  expect(
    added([
      ['cut', turn('cut', 'interrupted')],
      [`${STALE_SESSION_ROW_PREFIX}chat:shutdown-1-a`, stopped],
      ...next
    ])
  ).toBe(0)
})
