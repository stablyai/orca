import { describe, expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../journal/agent-session-journal-types'
import { connectorReplyTurnOutcome } from '../journal/journal-connector-reply-turn'
import { structuredAgentSessionTurnReply } from './structured-agent-session-turn-reply'

const say = (text: string): AgentJournalItemBody => ({
  kind: 'message',
  role: 'assistant',
  blocks: [{ type: 'text', text }]
})
const call: AgentJournalItemBody = {
  kind: 'tool-call',
  name: 'Bash',
  input: { command: 'orca bot reply --react :+1:' },
  state: 'completed'
}
const diff: AgentJournalItemBody = {
  kind: 'diff',
  path: 'a.ts',
  patch: { head: '', byteLength: 0, digest: '', truncated: false }
}

function turnReply(bodies: AgentJournalItemBody[]) {
  const items: AgentJournalRenderItem[] = bodies.map((body, n) => ({
    itemId: `i${n}`,
    revision: 1,
    sequence: n,
    observedAt: 0,
    body,
    turnScope: { kind: 'turn', turnItemId: 't' }
  }))
  return structuredAgentSessionTurnReply(items, 't')
}

function botReply(bodies: AgentJournalItemBody[]) {
  const { botProse } = turnReply(bodies)
  return connectorReplyTurnOutcome({ outcome: 'success', prose: botProse, bot: true })
}

const answered = (prose: string) => ({ outcome: 'answered', prose })
const quiet = { outcome: 'quiet' }

describe('structuredAgentSessionTurnReply bot answer', () => {
  // A bot wrote its answer, then ended with a separate message of only NO_REPLY: the thread
  // never got the answer.
  it.each([
    ['one quiet message', [call, say('The report.'), say('\n\nNO_REPLY')]],
    ['several quiet messages', [say('The report.'), say('NO_REPLY'), say('**NO_REPLY.**')]],
    ['a dressed marker', [say('The report.'), say('> NO_REPLY')]],
    ['a repeated marker', [say('The report.'), say('NO_REPLY NO_REPLY')]]
  ])('keeps an answer followed by %s', (_, bodies) => {
    expect(botReply(bodies)).toEqual(answered('The report.'))
  })

  it('joins a reply written in several messages, dropping only the trailing marker', () => {
    expect(botReply([call, say('Part one.'), say('Part two. NO_REPLY')])).toEqual(
      answered('Part one.\n\nPart two.')
    )
  })

  it('drops a marker that ends an earlier part of the reply', () => {
    expect(botReply([say('Part one. NO_REPLY'), say('Part two.')])).toEqual(
      answered('Part one.\n\nPart two.')
    )
  })

  it.each([
    ['the marker alone', [say('NO_REPLY')]],
    ['the marker twice', [say('NO_REPLY'), say('NO_REPLY')]],
    ['the marker after a tool call', [say('Reacting.'), call, say('NO_REPLY')]],
    ['the marker after a diff', [say('Editing.'), diff, say('NO_REPLY')]]
  ])('stays quiet for %s', (_, bodies) => {
    expect(botReply(bodies)).toEqual(quiet)
  })

  const tool = (name: string, input: unknown = {}): AgentJournalItemBody => ({
    kind: 'tool-call',
    name,
    input,
    state: 'completed'
  })
  const kill = tool('Manage task', { Action: 'kill', TaskId: 'task-36' })
  const status = tool('Task status', { action: 'status', task_id: 'task-36' })
  it('keeps the reply across grouped status checks for two stopped tasks', () => {
    const secondKill = tool('Manage task', { Action: 'kill', TaskId: 'task-37' })
    const secondStatus = tool('Task status', { action: 'status', task_id: 'task-37' })
    const replyWith = (...stops: AgentJournalItemBody[]) =>
      turnReply([say('The report.'), ...stops, say('NO_REPLY')]).beforeTeardownProse
    expect(replyWith(kill, secondKill, status, secondStatus)).toBe('The report.')
    expect(replyWith(kill, status, secondStatus)).toBeUndefined()
  })
  it.each(
    [
      [
        tool('List tasks', { Action: 'list' }),
        tool('Task status', { Action: 'status', TaskId: 'task-35' }),
        status,
        kill,
        tool('List tasks', { Action: 'list' }),
        status
      ],
      [tool('manage_subagents', { Action: 'kill', ConversationIds: ['sub-1'] })],
      [
        tool('manage_subagents', { Action: 'kill_all' }),
        tool('List subagents', { Action: 'list' })
      ],
      [tool('ToolSearch', { query: 'select:TaskStop' }), tool('TaskStop', { task_id: 'task-36' })],
      [tool('KillShell', { shell_id: 'shell-1' })]
    ].map((steps) => [steps])
  )('keeps the reply before a trailing teardown (%j)', (steps) => {
    expect(turnReply([call, say('The report.'), ...steps, say('NO_REPLY')])).toEqual({
      prose: 'NO_REPLY',
      botProse: 'NO_REPLY',
      beforeTeardownProse: 'The report.',
      toolsRan: true
    })
  })

  it('requires a matching kill for a trailing status lookup', () => {
    const wrongKill = tool('manage_task', { Action: 'kill', TaskId: 'task-37' })
    expect(turnReply([say('Checking.'), wrongKill, status, say('NO_REPLY')])).toEqual({
      prose: 'NO_REPLY',
      botProse: 'NO_REPLY',
      toolsRan: true
    })
  })

  it('keeps a standalone list lookup as an answer boundary', () => {
    expect(
      turnReply([say('Checking.'), tool('List tasks', { Action: 'list' }), say('NO_REPLY')])
    ).toEqual({ prose: 'NO_REPLY', botProse: 'NO_REPLY', toolsRan: true })
  })

  it('does not recover words from before another tool that ran before the teardown', () => {
    expect(turnReply([say('Posting the reply.'), call, kill, say('NO_REPLY')])).toEqual({
      prose: 'NO_REPLY',
      botProse: 'NO_REPLY',
      toolsRan: true
    })
  })
})
