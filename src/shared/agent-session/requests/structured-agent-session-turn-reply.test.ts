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
const tool = (name: string, input: unknown = {}): AgentJournalItemBody => ({
  kind: 'tool-call',
  name,
  input,
  state: 'completed'
})
const thought: AgentJournalItemBody = {
  kind: 'message',
  role: 'reasoning',
  blocks: [{ type: 'text', text: 'Watchdog woke this turn; killing the orphaned task.' }]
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
    ['the marker after a diff', [say('Editing.'), diff, say('NO_REPLY')]],
    [
      'the marker after a bot reply --file call',
      [
        say('Posting the screenshot.'),
        tool('Bash', { command: 'orca bot reply --text "Done" --file shot.png' }),
        say('NO_REPLY')
      ]
    ],
    [
      'the marker after a bot reply --leave-thread call',
      [
        say('Leaving this thread.'),
        tool('Bash', { command: 'orca bot reply --leave-thread' }),
        say('NO_REPLY')
      ]
    ],
    [
      'the marker after a bot reply followed by task teardown',
      [
        say('Posting the screenshot.'),
        tool('Bash', { command: 'orca bot reply --text "Done" --file shot.png' }),
        tool('manage_task', { Action: 'kill', TaskId: 'conv/task-36' }),
        say('NO_REPLY')
      ]
    ],
    [
      'the marker after cleanup commentary between an explicit bot reply and task teardown',
      [
        tool('Bash', { command: 'orca bot reply --text "Done"' }),
        say('Stopping the background watcher now.'),
        tool('manage_task', { Action: 'kill', TaskId: 'conv/task-36' }),
        say('NO_REPLY')
      ]
    ],
    [
      'the marker after an explicit bot reply, intervening Read, commentary, and task teardown',
      [
        tool('Bash', { command: 'orca bot reply --react :thumbsup:' }),
        tool('Read', { file_path: 'a.ts' }),
        say('Stopping the background watcher now.'),
        tool('manage_task', { Action: 'kill', TaskId: 'conv/task-36' }),
        say('NO_REPLY')
      ]
    ],
    [
      'the marker after an explicit bot reply, deferred ToolSearch, commentary, and TaskStop',
      [
        tool('Bash', { command: 'orca bot reply --text "Done"' }),
        tool('ToolSearch', { query: 'select:TaskStop', max_results: 5 }),
        say('Stopping the watcher.'),
        tool('TaskStop', { task_id: 'bldvwpquq' }),
        say('NO_REPLY')
      ]
    ],
    [
      'the marker after a PowerShell explicit bot reply, commentary, and task teardown',
      [
        tool('PowerShell', { command: "& 'C:\\Orca\\orca.exe' bot reply --react ':thumbsup:'" }),
        say('Stopping the background watcher now.'),
        tool('manage_task', { Action: 'kill', TaskId: 'conv/task-36' }),
        say('NO_REPLY')
      ]
    ],
    [
      'the marker after an env-wrapped explicit bot reply, commentary, and task teardown',
      [
        tool('Bash', { command: 'env FOO=1 /usr/local/bin/orca bot reply --text "Done"' }),
        say('Stopping the background watcher now.'),
        tool('manage_task', { Action: 'kill', TaskId: 'conv/task-36' }),
        say('NO_REPLY')
      ]
    ],
    [
      'the marker after command-prefixed explicit bot reply, commentary, and task teardown',
      [
        tool('Bash', { command: 'command orca bot reply --text Done' }),
        say('Stopping watcher.'),
        tool('manage_task', { Action: 'kill', TaskId: 'conv/task-36' }),
        say('NO_REPLY')
      ]
    ],
    [
      'the marker after double-quoted sh -lc explicit bot reply, commentary, and task teardown',
      [
        tool('Bash', { command: 'sh -lc "orca bot reply --text Done"' }),
        say('Stopping watcher.'),
        tool('manage_task', { Action: 'kill', TaskId: 'conv/task-36' }),
        say('NO_REPLY')
      ]
    ],
    [
      'the marker after PowerShell trailing-backslash string then explicit bot reply, commentary, and TaskStop',
      [
        tool('PowerShell', { command: 'Write-Output "C:\\"; orca bot reply --text Done' }),
        say('Stopping watcher.'),
        tool('TaskStop', { task_id: 'bldvwpquq' }),
        say('NO_REPLY')
      ]
    ],
    [
      'the marker after here-string followed by explicit bot reply, commentary, and TaskStop',
      [
        tool('Bash', { command: "cat <<< 'payload'\norca bot reply --text Done" }),
        say('Stopping watcher.'),
        tool('TaskStop', { task_id: 'bldvwpquq' }),
        say('NO_REPLY')
      ]
    ],
    [
      'the marker after line-continued explicit bot reply, commentary, and TaskStop',
      [
        tool('Bash', { command: 'orca \\\nbot reply --text Done' }),
        say('Stopping watcher.'),
        tool('TaskStop', { task_id: 'bldvwpquq' }),
        say('NO_REPLY')
      ]
    ],
    [
      'the marker after PowerShell backtick-continued explicit bot reply, commentary, and TaskStop',
      [
        tool('PowerShell', { command: 'orca `\nbot reply --text Done' }),
        say('Stopping watcher.'),
        tool('TaskStop', { task_id: 'bldvwpquq' }),
        say('NO_REPLY')
      ]
    ],
    [
      'the marker after compound-command explicit bot reply, commentary, and TaskStop',
      [
        tool('Bash', { command: 'if true; then orca bot reply --text Done; fi' }),
        say('Stopping watcher.'),
        tool('TaskStop', { task_id: 'bldvwpquq' }),
        say('NO_REPLY')
      ]
    ],
    [
      'the marker after an unrelated lookup family before task teardown',
      [
        say('Checking workers.'),
        tool('manage_subagents', { Action: 'list' }),
        tool('manage_task', { Action: 'kill', TaskId: 'conv/task-36' }),
        say('NO_REPLY')
      ]
    ],
    [
      'the marker after standalone ToolSearch for TaskStop',
      [
        say('Checking tools.'),
        tool('ToolSearch', { query: 'select:TaskStop', max_results: 5 }),
        say('NO_REPLY')
      ]
    ],
    [
      'the marker after standalone ACP fallback list',
      [say('Listing tasks.'), tool('other', { Action: 'list' }), say('NO_REPLY')]
    ],
    [
      'the marker after a read-only check',
      [say('Let me check.'), tool('Read', { file_path: 'a.ts' }), say('NO_REPLY')]
    ],
    [
      'the marker after standalone manage_task status',
      [
        say('Checking task status.'),
        tool('manage_task', { Action: 'status', TaskId: 'conv/task-36' }),
        say('NO_REPLY')
      ]
    ],
    [
      'the marker after standalone manage_task list',
      [say('Listing tasks.'), tool('manage_task', { Action: 'list' }), say('NO_REPLY')]
    ],
    [
      'the marker after manage_task send_input',
      [
        say('Sending input.'),
        tool('manage_task', { Action: 'send_input', TaskId: 'conv/task-36', Input: 'y\n' }),
        say('NO_REPLY')
      ]
    ],
    [
      'the marker after standalone manage_subagents list',
      [say('Listing subagents.'), tool('manage_subagents', { Action: 'list' }), say('NO_REPLY')]
    ],
    [
      'the marker after teardown with no earlier answer',
      [
        tool('Bash', { command: 'rg foo src/' }),
        tool('manage_task', { Action: 'kill', TaskId: 'conv/task-36' }),
        say('NO_REPLY')
      ]
    ],
    [
      'the marker after a command tool carrying manage_task-shaped fields',
      [
        say('Running shell.'),
        tool('execute', { Action: 'kill', TaskId: 'conv/task-36' }),
        say('NO_REPLY')
      ]
    ]
  ])('stays quiet for %s', (_, bodies) => {
    expect(botReply(bodies)).toEqual(quiet)
  })

  it.each([
    [
      'manage_task kill',
      [
        tool('execute', { command: 'rg foo src/' }),
        say('The report.'),
        thought,
        tool('manage_task', { Action: 'kill', TaskId: 'conv/task-36' }),
        say('NO_REPLY')
      ]
    ],
    [
      'namespaced default_api:manage_task kill',
      [
        say('The report.'),
        tool('default_api:manage_task', { Action: 'kill', TaskId: 'conv/task-36' }),
        say('NO_REPLY')
      ]
    ],
    [
      'ACP title Manage task kill',
      [
        say('The report.'),
        tool('Manage task', { Action: 'kill', TaskId: 'conv/task-36' }),
        say('NO_REPLY')
      ]
    ],
    [
      'ACP fallback kind other with manage_task list and kill input',
      [
        say('The report.'),
        tool('other', { Action: 'list' }),
        tool('other', { action: 'kill', task_id: 'conv/task-36' }),
        say('NO_REPLY')
      ]
    ],
    [
      'ACP fallback kind other with manage_subagents kill_all input',
      [say('The report.'), tool('other', { Action: 'kill_all' }), say('NO_REPLY')]
    ],
    [
      'read-only rg mentioning orca bot reply before answer and teardown',
      [
        tool('execute', { command: 'rg "orca bot reply" src/' }),
        say('The report.'),
        tool('manage_task', { Action: 'kill', TaskId: 'conv/task-36' }),
        say('NO_REPLY')
      ]
    ],
    [
      'quoted shell pattern containing semicolon and orca bot reply before answer and teardown',
      [
        tool('Bash', { command: "rg 'foo; orca bot reply --text Done; bar' src/" }),
        say('The report.'),
        tool('manage_task', { Action: 'kill', TaskId: 'conv/task-36' }),
        say('NO_REPLY')
      ]
    ],
    [
      'escaped POSIX ampersand before literal orca bot reply text',
      [
        tool('Bash', { command: "printf '%s\\n' \\& orca bot reply --text Done" }),
        say('The report.'),
        tool('TaskStop', { task_id: 'bldvwpquq' }),
        say('NO_REPLY')
      ]
    ],
    [
      'heredoc body containing orca bot reply text',
      [
        tool('Bash', { command: "cat <<'EOF'\norca bot reply --text Done\nEOF" }),
        say('The report.'),
        tool('manage_task', { Action: 'kill', TaskId: 'conv/task-36' }),
        say('NO_REPLY')
      ]
    ],
    [
      'shell comment containing orca bot reply text',
      [
        tool('Bash', { command: 'echo checked # example; orca bot reply --text Done' }),
        say('The report.'),
        tool('TaskStop', { task_id: 'bldvwpquq' }),
        say('NO_REPLY')
      ]
    ],
    [
      'Claude deferred ToolSearch before TaskStop',
      [
        say('The report.'),
        tool('ToolSearch', { query: 'select:TaskStop', max_results: 5 }),
        tool('TaskStop', { task_id: 'bldvwpquq' }),
        say('NO_REPLY')
      ]
    ],
    [
      'manage_task list and status immediately before kill',
      [
        tool('execute', { command: 'rg foo src/' }),
        say('The report.'),
        tool('manage_task', { Action: 'list' }),
        tool('manage_task', { Action: 'status', TaskId: 'conv/task-36' }),
        tool('manage_task', { Action: 'kill', TaskId: 'conv/task-36' }),
        say('NO_REPLY')
      ]
    ],
    [
      'ACP titles List tasks and Task status before Kill task',
      [
        say('The report.'),
        tool('List tasks', { Action: 'list' }),
        tool('Task status', { Action: 'status', TaskId: 'conv/task-36' }),
        tool('Kill task conv/task-36', { Action: 'kill', TaskId: 'conv/task-36' }),
        say('NO_REPLY')
      ]
    ],
    [
      'manage_subagents list and kill',
      [
        say('The report.'),
        tool('manage_subagents', { Action: 'list' }),
        tool('manage_subagents', { Action: 'kill', ConversationIds: ['sub-1'] }),
        say('NO_REPLY')
      ]
    ],
    [
      'manage_subagents kill_all',
      [say('The report.'), tool('manage_subagents', { Action: 'kill_all' }), say('NO_REPLY')]
    ],
    [
      'ACP title Kill all subagents',
      [say('The report.'), tool('Kill all subagents', { Action: 'kill_all' }), say('NO_REPLY')]
    ],
    [
      'Claude TaskStop',
      [say('The report.'), tool('TaskStop', { task_id: 'bldvwpquq' }), say('NO_REPLY')]
    ],
    [
      'Claude KillShell',
      [say('The report.'), tool('KillShell', { shell_id: 'sh-1' }), say('NO_REPLY')]
    ],
    [
      'trailing manage_task kill with no trailing NO_REPLY',
      [
        tool('execute', { command: 'rg foo src/' }),
        say('The report.'),
        tool('manage_task', { Action: 'kill', TaskId: 'conv/task-36' })
      ]
    ]
  ])('keeps an answer followed by %s', (_, bodies) => {
    expect(botReply(bodies)).toEqual(answered('The report.'))
  })

  it('does not pull earlier commentary across a teardown when prose follows the teardown', () => {
    expect(
      botReply([
        say('Cleaning up the orphaned task.'),
        tool('manage_task', { Action: 'kill', TaskId: 'conv/task-36' }),
        say('Final report.')
      ])
    ).toEqual(answered('Final report.'))
  })

  it('stops at an earlier teardown or lookup once the substantive answer before trailing teardown is found', () => {
    expect(
      botReply([
        say('Early check.'),
        tool('manage_task', { Action: 'status', TaskId: 'conv/task-36' }),
        say('Final report.'),
        tool('manage_task', { Action: 'kill', TaskId: 'conv/task-36' }),
        say('NO_REPLY')
      ])
    ).toEqual(answered('Final report.'))
  })

  it.each([
    [
      'before commentary',
      [
        { itemId: 'old', body: say('Old narration.') },
        {
          itemId: 'child-reply',
          agentId: 'sub-1',
          body: tool('Bash', { command: 'orca bot reply --text Done' })
        },
        { itemId: 'root-note', body: say('Stopping watcher.') },
        { itemId: 'root-stop', body: tool('TaskStop', { task_id: 'bldvwpquq' }) },
        { itemId: 'root-quiet', body: say('NO_REPLY') }
      ]
    ],
    [
      'after earlier prose and directly before teardown',
      [
        { itemId: 'root-report', body: say('The report.') },
        {
          itemId: 'child-reply',
          agentId: 'sub-1',
          body: tool('Bash', { command: 'orca bot reply --text Done' })
        },
        { itemId: 'root-stop', body: tool('TaskStop', { task_id: 'bldvwpquq' }) },
        { itemId: 'root-quiet', body: say('NO_REPLY') }
      ]
    ]
  ])('stays quiet when a child-attributed explicit bot reply ran %s', (_, entries) => {
    const items: AgentJournalRenderItem[] = entries.map((entry, n) => ({
      itemId: entry.itemId,
      revision: 1,
      sequence: n,
      observedAt: n,
      ...(entry.agentId ? { agentId: entry.agentId } : {}),
      body: entry.body,
      turnScope: { kind: 'turn', turnItemId: 't' }
    }))
    const { botProse } = structuredAgentSessionTurnReply(items, 't')
    expect(connectorReplyTurnOutcome({ outcome: 'success', prose: botProse, bot: true })).toEqual(
      quiet
    )
  })
})
