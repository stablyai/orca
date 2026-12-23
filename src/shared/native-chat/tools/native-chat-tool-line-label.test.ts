import { describe, expect, it } from 'vitest'
import type { NativeChatToolCallBlock } from '../native-chat-types'
import { nativeChatToolIconName } from './native-chat-tool-icon'
import { nativeChatToolLineLabel } from './native-chat-tool-line-label'
import { MAX_TOOL_PREVIEW_LENGTH } from './native-chat-tool-preview-prefix'
import { nativeChatToolRunClauses } from './native-chat-tool-run-sentence'
import { nativeChatToolRunViewedImages } from './native-chat-tool-viewed-images'

function row(name: string, input: unknown, state: 'running' | 'completed' = 'completed') {
  return nativeChatToolLineLabel({ type: 'tool-call', name, input, state })
}

describe('PowerShell command previews', () => {
  it('decodes a single Codex script before clipping and keeps the launcher in details', () => {
    const launcher = String.raw`"C:\\Users\\Example\\AppData\\Local\\Microsoft\\WindowsApps\\Microsoft.PowerShell_8wekyb3d8bbwe\\pwsh.exe"`
    const command = `${launcher} -Command 'Write-Output -- /bin/bash -c "git status"'`
    expect(row('shell', { command })).toMatchObject({
      target: 'Write-Output -- /bin/bash -c "git status"',
      commandDetail: command
    })
    expect(row('shell', { command: `${launcher} -Command Get-Location` }).target).toBe(
      'Get-Location'
    )
  })

  it('only unwraps a complete, standalone PowerShell command', () => {
    const launch = "PowerShell.exe -NoProfile -c 'git status'"
    expect(row('shell', { command: launch }).target).toBe('git status')
    expect(row('PowerShell', { command: launch }).target).toBe(launch)
    for (const command of [
      `${launch} | more`,
      'pwsh -File task.ps1',
      'pwsh -Command -',
      String.raw`pwsh -Command .\scripts\build.ps1`,
      "pwsh -c 'oops",
      `other${launch}`
    ]) {
      expect(row('shell', { command }).target).toBe(command)
    }
  })
})

const steps = [
  { status: 'done', title: 'build' },
  { status: 'in_progress', title: 'flash the device' },
  { status: 'pending', title: 'capture the settled shot' }
]

describe('Antigravity task rows', () => {
  it('names the task and its state instead of the arguments', () => {
    expect(row('manage_task', { Action: 'status', TaskId: 'a1/task-2824' })).toMatchObject({
      verb: 'task',
      target: 'task-2824'
    })
    expect(row('manage_task', { Action: 'list' })).toMatchObject({ verb: 'task', target: 'list' })
    expect(
      row('schedule', { DurationSeconds: 3, Prompt: 'capture the settled shot' })
    ).toMatchObject({ verb: 'scheduled', target: 'capture the settled shot' })
  })

  it('reads a wrapped call by what it says about itself', () => {
    expect(
      row('execute', {
        Arguments: {
          current_step: 'GENERATE_STITCH_SCREEN_1',
          thought: 'Generate Screen 1 in Google Stitch.',
          toolSummary: 'Generate stitch screen'
        }
      })
    ).toMatchObject({
      target: 'Generate stitch screen',
      title: 'Generate stitch screen',
      described: true
    })
    expect(
      row('mcp_composio_COMPOSIO_MULTI_EXECUTE_TOOL', {
        current_step: 'RETRY_DOWNLOAD_SCREENSHOT',
        toolSummary: 'Retry downloading Stitch screenshot'
      }).target
    ).toBe('Retry downloading Stitch screenshot')
    expect(
      row(
        'mcp_composio_COMPOSIO_MULTI_EXECUTE_TOOL',
        JSON.stringify({ toolSummary: 'Download screenshot' })
      )
    ).toMatchObject({ target: 'Download screenshot', title: 'Download screenshot' })
    expect(
      row('execute', JSON.stringify({ Arguments: { toolSummary: 'Generate stitch screen' } }))
    ).toMatchObject({ target: 'Generate stitch screen', title: 'Generate stitch screen' })
    expect(
      row('execute', {
        Arguments: {
          toolSummary: "bash -c ''",
          thought: 'Fallback thought when summary unwraps empty'
        }
      })
    ).toMatchObject({ target: 'Fallback thought when summary unwraps empty' })
    expect(row('execute', { command: 'echo hi', toolSummary: 'Check status' })).toMatchObject({
      verb: 'ran',
      target: 'echo hi',
      title: 'echo hi'
    })
    expect(row('grep_search', { query: 'TODO', toolSummary: 'Search TODOs' })).toMatchObject({
      verb: 'searched',
      target: 'TODO'
    })
    expect(
      row('read_file', { file_path: '/repo/src/foo.ts', toolSummary: 'Read foo' })
    ).toMatchObject({ verb: 'read', target: 'foo.ts', title: '/repo/src/foo.ts' })
  })

  it('names the plan a review hands back by its first line', () => {
    expect(
      row('exit_plan_mode', { plan: '\n# Plan: rename the helper\n\n1. Update callers' })
    ).toMatchObject({ verb: 'updatedPlan', target: 'Plan: rename the helper' })
    expect(
      row('exit_plan_mode', { plan: '核实远端与 Gitee 页面后发现 PR `!1` 已合并\n\n- 关闭' })
    ).toMatchObject({ target: '核实远端与 Gitee 页面后发现 PR !1 已合并' })
    for (const opening of [
      '```markdown',
      '---',
      '<!-- c -->',
      '<details>',
      '| a | b |\n|---|---|'
    ]) {
      expect(row('exit_plan_mode', { plan: `${opening}\n# Plan: rename\n` })).toMatchObject({
        target: 'Plan: rename'
      })
    }
    // Grok's exit_plan_mode carries no plan, only its variant.
    expect(row('exit_plan_mode', { variant: 'ExitPlanMode' }, 'running')).toMatchObject({
      verb: 'updatingPlan',
      target: ''
    })
  })

  it('names why a review enters plan mode by its first line', () => {
    expect(
      row('enter_plan_mode', {
        reason: '[执行受阻交回决策 — LAN 经 WAN1 出网异常]\n\n1. 路由器会话说重登'
      })
    ).toMatchObject({
      verb: 'updatedPlan',
      target: '[执行受阻交回决策 — LAN 经 WAN1 出网异常]'
    })
    expect(row('enter_plan_mode', {}, 'running')).toMatchObject({
      verb: 'updatingPlan',
      target: ''
    })
    // A surrogate pair straddling the 1,000-unit scan boundary must not emit a lone high surrogate.
    expect(row('enter_plan_mode', { reason: `${'\n'.repeat(997)}ab😀` }).target).toBe('ab')
  })

  it('names the in-progress step of a plan update', () => {
    expect(row('update_steps', { steps })).toMatchObject({
      verb: 'updatedPlan',
      target: 'flash the device'
    })
    // Antigravity's transcript sends the list as JSON text.
    expect(row('update_steps', { steps: JSON.stringify(steps) }).target).toBe('flash the device')
  })

  it('falls back to the first unfinished step, then to a standalone plan verb when all steps finish or empty', () => {
    const waiting = steps.map((step) =>
      step.status === 'done' ? step : { ...step, status: 'pending' }
    )
    expect(row('update_steps', { steps: waiting }).target).toBe('flash the device')
    const finished = steps.map((step) => ({ ...step, status: 'done' }))
    expect(row('update_steps', { steps: finished })).toMatchObject({
      verb: 'updatedPlan',
      target: '',
      title: ''
    })
    expect(row('update_steps', { steps: JSON.stringify(finished) })).toMatchObject({
      verb: 'updatedPlan',
      target: '',
      title: ''
    })
    expect(row('update_steps', { steps: [] })).toMatchObject({
      verb: 'updatedPlan',
      target: '',
      title: ''
    })
  })

  it('skips an untitled current step for the next titled one', () => {
    const untitled = [
      { status: 'done', title: 'a' },
      { status: 'pending' },
      { status: 'pending', title: 'c' }
    ]
    expect(row('update_steps', { steps: untitled }).target).toBe('c')
  })

  it('shows a prompt as written, not as an unwrapped shell command', () => {
    expect(row('schedule', { Prompt: 'bash -lc "echo hi"' }).target).toBe('bash -lc "echo hi"')
  })

  it('clips a long target and title', () => {
    const label = row('schedule', { Prompt: 'capture '.repeat(100) })
    expect(label.target.length).toBeLessThanOrEqual(MAX_TOOL_PREVIEW_LENGTH)
    expect(label.target.endsWith('…')).toBe(true)
    expect(label.title).toBe(label.target)
  })

  it('reads a running plan or task as still in progress', () => {
    expect(row('update_steps', { steps }, 'running')).toMatchObject({
      verb: 'updatingPlan',
      target: 'flash the device'
    })
    expect(
      row('schedule', { DurationSeconds: 3, Prompt: 'capture the settled shot' }, 'running')
    ).toMatchObject({ verb: 'scheduling', target: 'capture the settled shot' })
    expect(
      row('manage_task', { Action: 'status', TaskId: 'a1/task-2824' }, 'running')
    ).toMatchObject({ verb: 'task', target: 'task-2824' })
  })

  it('does not read a failed call as a completed one', () => {
    expect(
      nativeChatToolLineLabel({
        type: 'tool-call',
        name: 'manage_task',
        input: { Action: 'status', TaskId: 'a1/task-2824' },
        state: 'failed'
      }).verb
    ).toBeNull()
  })

  it('counts task and schedule calls as tools, not plan updates', () => {
    const calls = [
      { name: 'manage_task', input: { Action: 'status', TaskId: 'task-1' } },
      { name: 'manage_task', input: { Action: 'list' } },
      { name: 'schedule', input: { Prompt: 'check again' } }
    ]
    expect(nativeChatToolRunClauses(calls)).toEqual([{ category: 'other', count: 3 }])
  })

  it('leaves todo_write rows as they were', () => {
    expect(
      row('todo_write', { todos: [{ content: 'build', status: 'in_progress' }] })
    ).toMatchObject({ verb: null, target: '{"todos":["[…]"]}', title: '{"todos":["[…]"]}' })
  })
})

describe('Antigravity search, listing and web rows', () => {
  // The Antigravity dialect aliases agy's Query, Pattern, SearchDirectory, DirectoryPath and Url.
  const calls = [
    { name: 'grep_search', input: { SearchPath: '/repo/src', query: 'TODO' } },
    { name: 'find_by_name', input: { directory: '/repo', pattern: '*.ts' } },
    { name: 'list_dir', input: { directory: '/repo/src' } },
    { name: 'search_web', input: { query: 'vitest each' } },
    { name: 'read_url_content', input: { url: 'https://example.com/docs' } }
  ]

  it('gives each its category verb and glyph', () => {
    expect(calls.map(({ name, input }) => row(name, input).verb)).toEqual([
      'searched',
      'searched',
      'listed',
      'searchedWeb',
      'fetched'
    ])
    expect(calls.map(({ name, input }) => row(name, input).target)).toEqual([
      'TODO',
      '*.ts',
      '/repo/src',
      'vitest each',
      'example.com/docs'
    ])
    expect(calls.map(({ name }) => nativeChatToolIconName(name))).toEqual([
      'search',
      'search',
      'folder',
      'globe',
      'globe'
    ])
    expect(nativeChatToolRunClauses(calls)).toEqual([
      { category: 'search', count: 2 },
      { category: 'listFiles', count: 1 },
      { category: 'webSearch', count: 2 }
    ])
  })
})

describe('Antigravity file reads', () => {
  // The Antigravity dialect aliases agy's Path and AbsolutePath arguments to file_path.
  const reads = [
    { name: 'read_file', input: { file_path: '/repo/shots/before.png' } },
    { name: 'view_file', input: { file_path: '/repo/shots/after.png' } }
  ]

  it('labels read_file and view_file as reads of the named file', () => {
    for (const { name, input } of reads) {
      expect(row(name, input)).toMatchObject({
        verb: 'read',
        target: input.file_path.split('/').at(-1),
        filePath: input.file_path
      })
    }
    expect(nativeChatToolRunClauses(reads)).toEqual([{ category: 'read', count: 2 }])
  })

  it('previews the images they read', () => {
    const blocks: NativeChatToolCallBlock[] = reads.map(({ name, input }, index) => ({
      type: 'tool-call',
      callId: `read-${index}`,
      name,
      input,
      state: 'completed'
    }))
    expect(nativeChatToolRunViewedImages(blocks)).toEqual([
      { type: 'image-ref', path: '/repo/shots/before.png' },
      { type: 'image-ref', path: '/repo/shots/after.png' }
    ])
  })
})

describe('command rows', () => {
  it('opens to the command behind a description, a cut cd, or a wrapper', () => {
    for (const [input, target, commandDetail] of [
      [{ command: 'ls -la', description: 'List files' }, 'List files', 'ls -la'],
      [{ command: 'cd /repo && make' }, 'make', 'cd /repo && make'],
      [{ command: `zsh -lc 'cd /repo && make'` }, 'make', 'cd /repo && make']
    ] as const) {
      expect(row('Bash', input)).toMatchObject({ target, commandDetail })
    }
  })

  const long = `curl -s https://api.example.com/v1/items?page=1 | jq '.items[] | {id, name, owner}' | head -n 40`

  it('opens a shortened command whose input carries fields beside it', () => {
    for (const [name, input] of [
      ['Bash', { command: long }],
      ['Bash', { command: long, description: 'List items', timeout: 60000 }],
      ['exec_command', { cmd: long, workdir: '/repo', timeout_ms: 1000, yield_time_ms: 500 }]
    ] as const) {
      const label = row(name, input)
      expect(label.commandDetail).toBe(long)
    }
  })

  it('does not repeat a command the row already shows whole', () => {
    expect(row('Bash', { command: 'ls -la' }).commandDetail).toBeNull()
  })
})
