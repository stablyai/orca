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
  it('returns no answer for nine top-level directives in one message', () => {
    const text = '::orca-visual{file="chart.html"}\n'.repeat(9)
    expect(botReply([say(text)])).toEqual({ outcome: 'no_answer' })
  })

  it('omits a visual after an HTML block and keeps a split webhook key intact for redaction', () => {
    const message: AgentJournalItemBody = {
      kind: 'message',
      role: 'assistant',
      blocks: [
        { type: 'text', text: '<div>Summary</div>' },
        { type: 'text', text: '::orca-visual{file="chart.html"}' },
        { type: 'text', text: 'Key: orca' },
        { type: 'text', text: 'wh_0123' },
        { type: 'text', text: '456789abcdef.' },
        { type: 'text', text: 'Done' }
      ]
    }
    expect(botReply([message])).toEqual(
      answered('<div>Summary</div>\nKey: orcawh_0123456789abcdef.\nDone')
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
