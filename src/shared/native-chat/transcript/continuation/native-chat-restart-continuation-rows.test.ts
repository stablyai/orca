import { expect, it } from 'vitest'
import { agentSessionFailureFact } from '../../../agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../agent-session/failures/agent-session-failure-words'
import { structuredAgentSessionStartFailureRowIdentity } from '../../../agent-session/failures/structured-agent-session-start-failure-row-key'
import { agentJournalItemKey } from '../../../agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../../../agent-session/journal/agent-session-journal-types'
import { projectAgentSessionConversationOutline } from '../../../agent-session/view/messages/agent-session-conversation-outline'
import { withNativeChatCutTurnNotices } from '../turns/native-chat-cut-turn-notice'
import { withNativeChatRestartContinuationRows } from './native-chat-restart-continuation-rows'

let sequence = 0
const row = (itemId: string, body: AgentJournalRenderItem['body']): AgentJournalRenderItem => ({
  itemId,
  revision: 1,
  sequence: ++sequence,
  observedAt: sequence,
  body
})
const user = (id: string, text: string) =>
  row(id, { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] })
const note = (at: number, text: string, tone?: string) =>
  row(agentJournalItemKey({ provider: 'orca', clientMessageId: `restart-continuation:s:${at}` }), {
    kind: 'status',
    text,
    ...(tone ? { tone } : {})
  })
const startFailure = (key: string) =>
  row(agentJournalItemKey(structuredAgentSessionStartFailureRowIdentity(key)), {
    kind: 'status',
    ...agentSessionFailureWords(agentSessionFailureFact('providerStartFailed'), { surface: 'row' }),
    tone: 'error'
  })

// Saved by an older build: its resume wording, the success note it wrote, and a failed try before it.
const OLD_RESUME =
  "Orca restarted, which stopped what you were doing: a reply in progress, any subagents or background commands you had running, and any request waiting on the user. Before continuing, check what finished before the restart and don't repeat it. Restart anything still needed, ask again for anything still waiting on the user, then carry on."
const REFUSED = "Orca couldn't continue this chat after the restart. Send a message to continue it."

it('shows one row per restart, with the latest outcome, and leaves user messages alone', () => {
  const asked = user('u1', 'Draft the release notes.')
  const firstTry = user('r1', OLD_RESUME)
  const reply = user('u2', 'Run the fixtures again.')
  const items = withNativeChatCutTurnNotices([
    asked,
    firstTry,
    startFailure('a'),
    note(1, REFUSED, 'error'),
    user('r2', `${OLD_RESUME}\n\nYour question was still waiting.`),
    note(2, 'Orca asked this agent to continue after a restart. Your own prompt was not re-sent.'),
    reply,
    user('r3', OLD_RESUME),
    startFailure('b'),
    note(3, REFUSED, 'error')
  ])

  const shown = withNativeChatRestartContinuationRows(items)

  expect(shown.map((item) => (item.body.kind === 'status' ? item.body.tone : item.itemId))).toEqual(
    ['u1', 'notice', 'u2', 'error']
  )
  const [, retried, , failed] = shown
  expect(retried!.body).toEqual({
    kind: 'status',
    text: 'Orca asked the agent to continue after the restart.',
    tone: 'notice'
  })
  expect(failed!.body).toMatchObject({ text: REFUSED, failure: { kind: 'providerStartFailed' } })
  // Retries update the same row rather than adding one.
  expect(retried!.itemId).toContain(firstTry.itemId)
  // This journal states no turn scopes, so the row adds none that would regroup every other row.
  expect(retried!.turnScope).toBeUndefined()
  expect(withNativeChatRestartContinuationRows([asked, reply])).toEqual([asked, reply])
  // The message rail's outline, served for history not loaded yet, ticks only the user's own messages.
  expect(projectAgentSessionConversationOutline(items, []).map((entry) => entry.itemId)).toEqual([
    'u1',
    'u2'
  ])
})
