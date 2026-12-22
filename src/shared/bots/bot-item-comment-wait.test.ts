import { expect, it } from 'vitest'
import type { AgentSessionStatusSummary } from '../agent-session/agent-session-wire'
import {
  botItemAnswerTo,
  botItemCommentMailOf,
  botItemCommentWaitText,
  botItemUnansweredComment
} from './bot-item-comment-wait'

const NOW = 100_000
const SENT = 50_000
const waiting = { eventId: 'e3', sessionId: 'home' }
const joined = { ...waiting, read: true, turnAt: 40_000 } as const
const read = { ...waiting, read: true } as const
const opened = { openedByItemEvents: ['e2', 'e3'] }

function text(
  mail: Parameters<typeof botItemCommentWaitText>[0],
  chat: Partial<AgentSessionStatusSummary> | undefined
): string | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rule reads only the fields given here.
  const summary = chat as AgentSessionStatusSummary | undefined
  return botItemCommentWaitText(mail, SENT, summary, NOW, (_key, fallback) => fallback)
}
const running = (statusStartedAt: number, rest: Partial<AgentSessionStatusSummary> = {}) =>
  ({ status: 'working', hostExecutionOwned: true, statusStartedAt, ...rest }) as const

it('says only what the host knows about the chat that has the comment', () => {
  expect(text(waiting, running(40_000))).toBe('Finishing something else…')
  expect(text(waiting, running(40_000, { compacting: true }))).toBe('Compacting the chat…')
  // An idle chat can compact before the reply to this comment starts.
  expect(text(waiting, running(60_000, { compacting: true }))).toBe('Compacting the chat…')
  // The reply has it: joined midway, or opened by it, even before the item's next read says so.
  expect(text(joined, running(40_000))).toBe('Working on this…')
  expect(text(joined, running(40_000, { compacting: true }))).toBe('Compacting the chat…')
  expect(text(waiting, running(60_000, opened))).toBe('Working on this…')
  expect(text(read, running(60_000, opened))).toBe('Working on this…')
  const asks = { status: 'attention', hostExecutionOwned: true } as const
  expect(text(waiting, asks)).toBe('Waiting for you in the chat')
  expect(text(read, { ...asks, ...opened })).toBe('Waiting for you in the chat')
  const starting = { hostExecutionOwned: true, hostExecutionPhase: 'starting' } as const
  expect(text(waiting, { status: 'working', ...starting })).toBe('Starting up…')
  const usageLimitContinue = { turnItemId: 't', resetsAt: NOW + 1, state: 'off' } as const
  expect(text(waiting, { status: 'idle', usageLimitContinue })).toMatch(/^Hit limit/)
})

it('says nothing when the host does not know', () => {
  // A reply begun after the comment, about something else.
  expect(text(waiting, running(60_000))).toBeNull()
  expect(text(waiting, running(40_000, { statusStartedAt: undefined }))).toBeNull()
  // The reply that had it ended, and another runs, compacts, starts or asks.
  for (const later of [
    running(70_000),
    running(70_000, { compacting: true }),
    { status: 'idle' },
    { status: 'attention', hostExecutionOwned: true },
    { status: 'working', hostExecutionOwned: true, hostExecutionPhase: 'starting' }
  ] as const) {
    expect(text(joined, later)).toBeNull()
    expect(text(read, later)).toBeNull()
  }
  // Orca restarted or lost contact: the saved status has no live owner.
  expect(text(read, { status: 'working', ...opened })).toBeNull()
  expect(text(waiting, { status: 'attention' })).toBeNull()
  expect(text(waiting, undefined)).toBeNull()
  // An older host sends no `commentMail`; an earlier read still names the comment before this one.
  expect(text(botItemCommentMailOf({}, { id: 'e3' }), running(40_000))).toBeNull()
  expect(botItemCommentMailOf({ commentMail: waiting }, { id: 'e4' })).toBeUndefined()
})

const owner = { kind: 'owner' } as const
const teammate = { kind: 'owner', person: { accountId: 'p', name: 'Sam' } } as const
const agent = { kind: 'bot', botId: 'b', chatId: 'home' } as const
const said = (id: string, actor: typeof owner | typeof teammate | typeof agent) =>
  ({ id, kind: 'commented', actor, data: { text: 'x' } }) as const
const moved = (id: string, actor: typeof owner | typeof agent, to: string) =>
  ({ id, kind: 'status', actor, data: { to } }) as const

it('waits only under the newest comment, until an agent answers or the item closes', () => {
  const unanswered = (...events: Parameters<typeof botItemUnansweredComment>[0]) =>
    botItemUnansweredComment(events)
  const mine = said('e1', owner)
  const theirs = said('e2', teammate)
  expect(unanswered(mine, theirs)).toBe(theirs)
  expect(unanswered(said('e0', agent), mine, moved('e2', agent, 'working'))).toBe(mine)
  expect(unanswered(mine, said('e2', agent))).toBeNull()
  expect(unanswered(mine, moved('e2', agent, 'done'))).toBeNull()
  expect(unanswered(mine, moved('e2', owner, 'canceled'))).toBeNull()
  expect(unanswered(moved('e0', owner, 'done'), mine)).toBe(mine)
  expect(unanswered()).toBeNull()
  const reply = said('e3', agent)
  expect(botItemAnswerTo([mine, theirs, reply, said('e4', agent)], 'e2')).toBe(reply)
  expect(botItemAnswerTo([reply], 'e2')).toBeUndefined()
})
