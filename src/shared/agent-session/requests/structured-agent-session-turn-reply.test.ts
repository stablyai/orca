import { describe, expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../journal/agent-session-journal-types'
import { connectorReplyTurnOutcome } from '../journal/journal-connector-reply-turn'
import {
  AGENT_SESSION_REPLY_BOUNDARY_FRAME,
  AGENT_SESSION_REPLY_BOUNDARY_TEXT
} from '../journal/agent-session-reply-boundary'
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
const read: AgentJournalItemBody = {
  kind: 'tool-call',
  name: 'Read',
  input: { file_path: 'a.ts' },
  state: 'completed'
}
const diff: AgentJournalItemBody = {
  kind: 'diff',
  path: 'a.ts',
  patch: { head: '', byteLength: 0, digest: '', truncated: false }
}

const boundary: AgentJournalItemBody = {
  kind: 'status',
  text: AGENT_SESSION_REPLY_BOUNDARY_TEXT,
  providerFrame: {
    ...AGENT_SESSION_REPLY_BOUNDARY_FRAME,
    payload: { head: '', byteLength: 0, digest: '', truncated: false }
  }
}

function botReply(bodies: AgentJournalItemBody[]) {
  const items: AgentJournalRenderItem[] = bodies.map((body, n) => ({
    itemId: `i${n}`,
    revision: 1,
    sequence: n,
    observedAt: 0,
    body,
    turnScope: { kind: 'turn', turnItemId: 't' }
  }))
  const { botProse } = structuredAgentSessionTurnReply(items, 't')
  return connectorReplyTurnOutcome({ outcome: 'success', prose: botProse, bot: true })
}

const answered = (prose: string) => ({ outcome: 'answered', prose })
const quiet = { outcome: 'quiet' }

describe('structuredAgentSessionTurnReply bot answer', () => {
  // A bot wrote its answer, then ended with a separate message of only NO_REPLY: the thread
  // never got the answer.
  it.each([
    ['one quiet message', [call, say('The report.'), say('\n\nNO_REPLY')]],
    ['several quiet messages', [say('The report.'), say('NO_REPLY'), say('**NO_REPLY.**')]]
  ])('keeps an answer followed by %s', (_, bodies) => {
    expect(botReply(bodies)).toEqual(answered('The report.'))
  })

  it.each(['> NO_REPLY', 'NO_REPLY NO_REPLY'])('delivers a non-marker reply (%j)', (text) => {
    expect(botReply([call, say(text)])).toEqual(answered(text))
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

  const tool = (
    name: string,
    input: unknown = {},
    overrides: Partial<Extract<AgentJournalItemBody, { kind: 'tool-call' }>> = {}
  ): AgentJournalItemBody => ({
    kind: 'tool-call',
    name,
    input,
    state: 'completed',
    ...overrides
  })
  const killA = tool('manage_task', { Action: 'kill', TaskId: 'task-a' })
  const killB = tool('Kill task task-b', { Action: 'kill', TaskId: 'task-b' })
  const statusA = tool('Task status', { action: 'status', task_id: 'task-a' })
  const statusB = tool('Task status: task-b', { Action: 'status', TaskId: 'task-b' })
  const listTasks = tool('List tasks', { Action: 'list' })

  it.each([
    ['manage_task kill', [killA]],
    [
      'ACP-normalized Manage task kill',
      [tool('Manage task', { Action: 'kill', TaskId: 'task-a' })]
    ],
    ['grouped multi-task kills and statuses', [killA, killB, statusA, statusB]],
    ['list before kill', [listTasks, killA]],
    ['list and status around kill', [listTasks, statusA, killA, listTasks, statusA]],
    [
      'manage_subagents kill',
      [tool('manage_subagents', { Action: 'kill', ConversationIds: ['s1'] })]
    ],
    [
      'manage_subagents kill_all with list',
      [tool('manage_subagents', { Action: 'kill_all' }), tool('List subagents', { Action: 'list' })]
    ],
    [
      'interleaved task and subagent teardown',
      [killA, tool('manage_subagents', { Action: 'kill_all' }), statusA]
    ],
    [
      'TaskStop with ToolSearch',
      [tool('ToolSearch', { query: 'select:TaskStop' }), tool('TaskStop', { task_id: 'task-a' })]
    ],
    ['KillShell', [tool('KillShell', { shell_id: 'shell-1' })]]
  ])('recovers the answer before completed %s and trailing NO_REPLY', (_, steps) => {
    expect(botReply([call, say('Full answer.'), ...steps, say('NO_REPLY')])).toEqual(
      answered('Full answer.')
    )
  })

  it('recovers the answer before a trailing teardown with empty final prose', () => {
    expect(botReply([call, say('Full answer.'), killA])).toEqual(answered('Full answer.'))
  })

  it('keeps teardown before non-quiet final prose as a boundary', () => {
    expect(botReply([say('Earlier thinking.'), killA, say('Final answer.')])).toEqual(
      answered('Final answer.')
    )
  })

  it.each([
    [
      'failed TaskStop',
      [
        say('Full answer.'),
        tool('TaskStop', { task_id: 'task-a' }, { state: 'failed' }),
        say('NO_REPLY')
      ]
    ],
    [
      'running manage_task kill',
      [
        say('Full answer.'),
        tool('manage_task', { Action: 'kill', TaskId: 'task-a' }, { state: 'running' }),
        say('NO_REPLY')
      ]
    ],
    [
      'non-zero exitCode manage_task kill',
      [
        say('Full answer.'),
        tool('manage_task', { Action: 'kill', TaskId: 'task-a' }, { exitCode: 1 }),
        say('NO_REPLY')
      ]
    ],
    [
      'rg search call',
      [say('Thinking...'), tool('Bash', { command: 'rg foo src' }), say('NO_REPLY')]
    ],
    ['bot reply --react before teardown', [say('Thinking...'), call, killA, say('NO_REPLY')]],
    [
      'Edit before teardown',
      [say('Full answer.'), tool('Edit', { file_path: 'a.ts' }), killA, say('NO_REPLY')]
    ],
    ['standalone list lookup', [say('Checking...'), listTasks, say('NO_REPLY')]],
    [
      'unpaired trailing status lookup',
      [say('Checking...'), killA, statusA, statusB, say('NO_REPLY')]
    ],
    ['unpaired leading status lookup', [say('Checking...'), statusB, killA, say('NO_REPLY')]],
    [
      'status lookup paired only with subagent kill',
      [
        say('Checking...'),
        tool('manage_subagents', { Action: 'kill_all' }),
        statusA,
        say('NO_REPLY')
      ]
    ],
    [
      'MCP tool named like manage_task',
      [
        say('Full answer.'),
        tool(
          'manage_task',
          { Action: 'kill', TaskId: 'task-a' },
          { mcpIdentity: { server: 'ext', tool: 'manage_task' } }
        ),
        say('NO_REPLY')
      ]
    ]
  ])('stays quiet for %s', (_, bodies) => {
    expect(botReply(bodies)).toEqual(quiet)
  })

  it('recovers an earlier reply before a reply boundary when a post-boundary wakeup runs tools and ends in NO_REPLY', () => {
    const itemsOf = (bodies: AgentJournalItemBody[]): AgentJournalRenderItem[] =>
      bodies.map((body, n) => ({
        itemId: `i${n}`,
        revision: 1,
        sequence: n,
        observedAt: 0,
        body,
        turnScope: { kind: 'turn', turnItemId: 't' }
      }))
    const wakeupReply = structuredAgentSessionTurnReply(
      itemsOf([
        call,
        say('Full answer.'),
        boundary,
        say('Checking background exit...'),
        statusA,
        say('NO_REPLY')
      ]),
      't'
    )
    expect(wakeupReply).toEqual({
      prose: 'Full answer.',
      botProse: 'Full answer.',
      toolsRan: true
    })
    // Same-step trailing marker still surfaces on raw prose for legacy rows, while post-boundary wakeups do not.
    const sameStepMarker = structuredAgentSessionTurnReply(
      itemsOf([call, say('Full answer.'), say('NO_REPLY')]),
      't'
    )
    expect(sameStepMarker).toEqual({
      prose: 'NO_REPLY',
      botProse: 'Full answer.',
      toolsRan: true
    })
    expect(botReply([say('NO_REPLY'), boundary, statusA, say('NO_REPLY')])).toEqual(quiet)
  })

  const said = (role: 'user' | 'reasoning', text: string): AgentJournalItemBody => ({
    kind: 'message',
    role,
    blocks: [{ type: 'text', text }]
  })
  const withImage: AgentJournalItemBody = {
    kind: 'message',
    role: 'assistant',
    blocks: [
      { type: 'text', text: 'Done' },
      { type: 'image-ref', path: '/tmp/chart.png' }
    ]
  }

  it.each<[string, AgentJournalItemBody[], string]>([
    ['directly', [say('Done'), boundary, say('Done')], 'Done'],
    ['after thinking', [say('Done'), boundary, said('reasoning', 'Hm.'), say('Done')], 'Done'],
    ['twice', [say('Done'), boundary, say('Done'), boundary, say('Done')], 'Done'],
    ['then work and NO_REPLY', [say('Done'), boundary, say('Done'), call, say('NO_REPLY')], 'Done'],
    ['then a read', [say('Done'), boundary, say('Done'), read], 'Done']
  ])('says a reply repeated across a reply boundary once: %s', (_, bodies, reply) => {
    expect(botReply(bodies)).toEqual(answered(reply))
  })

  it.each<[string, AgentJournalItemBody[], string]>([
    ['no boundary', [say('Done'), say('Done')], 'Done\n\nDone'],
    ['different words', [say('Done'), boundary, say('Done.')], 'Done\n\nDone.'],
    ['an attachment', [say('Done'), boundary, withImage], 'Done\n\nDone'],
    [
      'a person in between',
      [say('Done'), said('user', 'And now?'), boundary, say('Done')],
      'Done\n\nDone'
    ]
  ])('keeps both replies with %s', (_, bodies, reply) => {
    expect(botReply(bodies)).toEqual(answered(reply))
  })
})

describe('a question the bot asked without waiting', () => {
  const question = 'Which color should I use?'
  const ask = (title: string, options?: string[]): AgentJournalItemBody => ({
    kind: 'message',
    role: 'assistant',
    blocks: [
      { type: 'text', text: [title, ...(options ?? []).map((o) => `- ${o}`)].join('\n') },
      {
        type: 'tool-call',
        name: 'request_user_input_async',
        callId: 'ask-1',
        input: { questions: [{ title, ...(options ? { options } : {}) }] }
      }
    ]
  })
  const person: AgentJournalItemBody = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Also check the title.' }]
  }
  const listTasks: AgentJournalItemBody = {
    kind: 'tool-call',
    name: 'manage_task',
    input: { Action: 'list' },
    state: 'completed'
  }
  const choices = ask(question, ['Blue', 'Green'])
  const withChoices = `${question}\n- Blue\n- Green`

  it.each<[string, AgentJournalItemBody[], string]>([
    ['asked and nothing after', [ask(question)], question],
    ['then an exact copy', [ask(question), say(` ${question}\n`)], question],
    ['then NO_REPLY', [ask(question), say('NO_REPLY')], question],
    ['then other text', [ask(question), say('Draft ready.')], `${question}\n\nDraft ready.`],
    ['with choices, then a copy without them', [choices, say(question)], withChoices],
    [
      'then a tool and other text',
      [ask(question), call, say('Draft ready.')],
      `${question}\n\nDraft ready.`
    ],
    ['then a tool and NO_REPLY', [ask(question), call, say('NO_REPLY')], question],
    ['then a tool and nothing', [ask(question), call], question],
    [
      'before two tools, with commentary around it',
      [say('Looking.'), ask(question), say('Still looking.'), call, diff, say('Draft ready.')],
      `${question}\n\nDraft ready.`
    ],
    ['asked twice', [ask(question), call, ask(question)], question],
    ['asked again without the choices', [choices, call, ask(question)], withChoices],
    [
      'two questions, in order',
      [ask(question), call, ask('Which size?'), call, say('NO_REPLY')],
      `${question}\n\nWhich size?`
    ],
    [
      'then a longer message that contains it',
      [ask(question), say(`Draft ready. ${question}`)],
      `${question}\n\nDraft ready. ${question}`
    ],
    ['then a background task lookup', [ask(question), listTasks, say('NO_REPLY')], question],
    [
      'then a message from a person and a tool',
      [ask(question), person, call, say('Title checked.')],
      `${question}\n\nTitle checked.`
    ]
  ])('reaches the person once: %s', (_, bodies, reply) => {
    expect(botReply(bodies)).toEqual(answered(reply))
  })
})
