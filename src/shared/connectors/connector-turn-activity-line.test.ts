import { describe, expect, it } from 'vitest'
import {
  ACTIVITY_STEP_LEFT_OUT,
  connectorTurnActivityLine,
  connectorTurnActivityStepTitle,
  connectorTurnCommand
} from './connector-turn-activity-line'
import { describeToolInput } from '../native-chat/tools/native-chat-tool-summary'
import { redactLocalPaths } from './slack-local-paths'

const INVENTED_USER = 'morgan'

describe('connectorTurnActivityLine', () => {
  it.each([
    ['Read', '/Users/morgan/workspace/orca/src/index.ts', 'Reading index.ts'],
    ['Edit', '/home/morgan/workspace/orca/src/app.ts', 'Editing app.ts'],
    ['Read', '/root/scripts/check.sh', 'Reading check.sh'],
    ['Read', '/tmp/build/output.log', 'Reading output.log'],
    ['Read', '/private/var/folders/ab/T/report.pdf', 'Reading report.pdf'],
    ['List', '/Users/morgan', 'Listing ~'],
    ['List', '/home/morgan/', 'Listing ~'],
    ['Read', 'C:\\Users\\morgan\\workspace\\orca\\src\\index.ts', 'Reading index.ts'],
    ['Edit', 'C:/Users/morgan/workspace/orca/src/app.ts', 'Editing app.ts'],
    ['List', 'C:\\Users\\morgan', 'Listing ~'],
    ['Read', '/mnt/c/Users/morgan/workspace/orca/src/index.ts', 'Reading index.ts'],
    ['List', '/mnt/c/Users/morgan', 'Listing ~'],
    ['Read', '\\\\wsl$\\Ubuntu\\home\\morgan\\repo\\index.ts', 'Reading index.ts'],
    ['Read', '\\\\wsl.localhost\\Ubuntu\\home\\morgan\\repo\\app.ts', 'Reading app.ts'],
    ['Write', '~/notes/plan.md', 'Writing plan.md'],
    ['List', '~/', 'Listing ~'],
    ['Read', '$HOME/workspace/orca/src/config.ts', 'Reading config.ts'],
    ['Read', 'file:///Users/morgan/docs/guide.html', 'Reading guide.html'],
    ['Read', 'file://localhost/Users/morgan/docs/guide.html', 'Reading guide.html'],
    ['List', 'file://localhost/Users/morgan', 'Listing ~'],
    ['Read', 'file:///C:/Users/morgan/docs/report.pdf', 'Reading report.pdf'],
    ['Read', 'file://localhost/C:/Users/morgan/docs/report.pdf', 'Reading report.pdf'],
    ['Read', 'file:/Users/morgan/docs/guide.html', 'Reading guide.html'],
    ['Read', 'file:///mnt/c/Users/morgan/docs/spec.md', 'Reading spec.md'],
    ['Read', 'file://wsl.localhost/Ubuntu/home/morgan/docs/notes.txt', 'Reading notes.txt'],
    ['Read', 'file:///Users/morgan', 'Reading ~'],
    ['Read', '/c/Users/morgan/repo/a.ts', 'Reading a.ts'],
    ['List', '/c/Users/morgan', 'Listing ~'],
    ['Read', '/cygdrive/c/Users/morgan/a.ts', 'Reading a.ts'],
    ['Read', 'c:\\users\\morgan\\a.ts', 'Reading a.ts'],
    ['List', 'c:\\users\\morgan', 'Listing ~'],
    ['Read', '/users/morgan/a.ts', 'Reading a.ts'],
    ['Read', '\\\\fileserver\\share\\morgan\\a.ts', 'Reading a.ts'],
    ['Read', '//fileserver/share/morgan/a.ts', 'Reading a.ts'],
    ['Read', 'D:\\work\\morgan\\repo\\a.ts', 'Reading a.ts'],
    ['Read', '/opt/morgan/app/config.yaml', 'Reading config.yaml'],
    ['Read', '/mnt/d/work/morgan/a.ts', 'Reading a.ts'],
    ['Read', '/Volumes/Work/morgan/a.ts', 'Reading a.ts'],
    ['Read', '~morgan/a.ts', 'Reading a.ts'],
    ['Read', 'C:\\Documents and Settings\\morgan\\a.ts', 'Reading a.ts']
  ])('shortens local paths to file names for %s (%s)', (toolName, toolInput, expected) => {
    const line = connectorTurnActivityLine(toolName, toolInput)?.text
    expect(line).toBe(expected)
    expect(line).not.toContain(INVENTED_USER)
    expect(line).not.toMatch(/\/Users\/|\/home\/|[A-Za-z]:\\Users\\|\/mnt\/[a-z]\/Users\//i)
  })

  const lineFor = (name: string, input: Record<string, unknown>) =>
    connectorTurnActivityLine(name, describeToolInput(input), connectorTurnCommand(name, input))
      ?.text

  it.each([
    ['its description', 'Checking the open reports', 'Checking the open reports'],
    ['no description', undefined, 'Running a command'],
    ['a blank description', ' \n ', 'Running a command'],
    ['the command as its description', 'example-tool  --list reports', 'Running a command'],
    ['the command in markup', '`example-tool --list reports`', 'Running a command'],
    ['a secret', 'Sign in with API_KEY=sk-1234567890abcdef', 'Running a command'],
    ['a secret on a later line', 'Sign in\npassword: example-pass', 'Running a command'],
    ['a local path', 'Reading /Users/morgan/notes/plan.md', 'Reading plan.md'],
    [
      'several lines',
      'Checking the reports\n\n- then\r\nthe totals',
      'Checking the reports - then the totals'
    ],
    ['a channel mention', 'Tell @channel and @morgan', 'Tell channel and morgan'],
    ['a Slack mention', 'Tell <!channel> and <@U0EXAMPLE>', 'Tell !channel and U0EXAMPLE'],
    ['an email address', 'Mail person@example.com', 'Mail person@example.com'],
    ['other markup', 'Check `a_b` and **c** < 5', 'Check `a_b` and **c** < 5'],
    ['a hidden character', 'Check\u202e the reports', 'Check the reports']
  ])('shows a command as %s', (_case, description, expected) => {
    const command = 'example-tool --list reports'
    expect(lineFor('Bash', { command, description })).toBe(expected)
  })

  it("does not take an agent's words for Orca's own", () => {
    const input = { command: 'ls', description: 'Running a command' }
    const command = connectorTurnCommand('Bash', input)
    expect(connectorTurnActivityLine('Bash', undefined, command)).toEqual({
      text: 'Running a command'
    })
    expect(connectorTurnActivityLine('Bash', undefined, {})).toEqual({
      text: 'Running a command',
      own: { line: 'Running a command' }
    })
  })

  it('hides a long command with a path repeated as its description', () => {
    const command = `example-tool --file /Users/morgan/${'notes/'.repeat(12)}plan.md --list reports`
    expect(lineFor('Bash', { command, description: command })).toBe('Running a command')
  })

  it('clips a long description to the plan step limit', () => {
    const line = lineFor('Bash', { command: 'ls', description: 'Check the report '.repeat(40) })!
    expect(line).toMatch(/^Check the report Check .*…$/)
    expect(line.length).toBeGreaterThan(110)
    expect(line.length).toBeLessThanOrEqual(120)
  })

  it.each([
    // Agents that describe a command.
    ['run_terminal_command', { command: 'make all', description: 'Build it' }, 'Build it'],
    ['bash', { command: 'make all', description: 'Build it' }, 'Build it'],
    ['run_shell_command', { command: 'make all', description: 'Build it' }, 'Build it'],
    // Agents that title the call with its command.
    ['`make all`', { command: 'make all', description: 'Build it' }, 'Build it'],
    ['make', { command: 'make' }, 'Running a command'],
    // Codex says why it needs approval, not what a command is for.
    ['shell', { command: 'make all', justification: 'May I build?' }, 'Running a command'],
    ['exec_command', { cmd: 'make all' }, 'Running a command'],
    // Codex names a call by what its command does; only a target of its own is shown.
    ['list', { command: 'ls -la private' }, 'Running a command'],
    ['read', { command: 'cat src/a.ts', path: 'src/a.ts' }, 'Reading src/a.ts'],
    ['search', { command: 'rg example', query: 'example' }, 'Searching'],
    // Not a shell line.
    ['Monitor', { command: 'make all', description: 'Watch it' }, 'Using Monitor'],
    ['mcp__My Server__run', { command: 'make all' }, 'Using My Server (run)']
  ])('never shows the command of %s %j', (name, input, expected) => {
    expect(lineFor(name, input)).toBe(expected)
  })

  it.each([
    ['Bash', 'cat /Users/morgan/notes.md', 'Running a command'],
    ['exec_command', 'example-tool --user morgan', 'Running a command'],
    ['example-tool --user morgan (List users)', undefined, 'Using a tool'],
    ['mcp-tool --user my__secret__name', undefined, 'Using a tool']
  ])('shows no command from a row that only has its text (%s)', (name, input, expected) => {
    expect(connectorTurnActivityLine(name, input)?.text).toBe(expected)
  })

  it.each([
    null,
    {},
    { cwd: '/repo' },
    { args: ['--user', 'morgan'] },
    { CommandLine: 'example-tool --user morgan' }
  ])('never shows a command used as the title, whatever the input (%j)', (input) => {
    for (const title of [
      'example-tool --user morgan',
      '`example-tool --user morgan`',
      './example-tool',
      '/opt/bin/example-tool'
    ]) {
      const line = connectorTurnActivityLine(
        title,
        describeToolInput(input) || undefined,
        connectorTurnCommand(title, input)
      )?.text
      expect(line).toBe('Using a tool')
    }
  })

  it.each([
    // Claude, Codex, Antigravity, Gemini, Hermes.
    ['Grep', { pattern: 'morgan salary' }, 'Searching'],
    ['Glob', { pattern: '**/morgan*' }, 'Searching'],
    ['WebSearch', { query: 'morgan salary' }, 'Searching'],
    ['search', { command: 'rg morgan', query: 'morgan' }, 'Searching'],
    ['search', { command: 'rg morgan' }, 'Searching'],
    ['web_search', { query: 'morgan salary' }, 'Searching'],
    ['grep_search', { query: 'morgan' }, 'Searching'],
    ['find_by_name', { pattern: 'morgan' }, 'Searching'],
    ['search_web', { query: 'morgan' }, 'Searching'],
    ['search_file_content', { pattern: 'morgan' }, 'Searching'],
    ['google_web_search', { query: 'morgan' }, 'Searching'],
    ['search_files', { query: 'morgan' }, 'Searching'],
    ['Task', { description: 'Find morgan', prompt: 'Find morgan' }, 'Asking a helper'],
    ['Agent', { prompt: 'Find morgan' }, 'Asking a helper'],
    ['spawn_agent', { description: 'morgan', prompt: 'Find morgan' }, 'Asking a helper'],
    ['send_input', { prompt: 'Find morgan' }, 'Asking a helper'],
    ['followup_task', { prompt: 'Find morgan' }, 'Asking a helper'],
    ['invoke_subagent', { Role: 'Find morgan' }, 'Asking a helper'],
    ['spawn_subagent', { description: 'Find morgan' }, 'Asking a helper'],
    ['subagent', { description: 'Find morgan' }, 'Asking a helper'],
    ['delegate_task', { task: 'Find morgan' }, 'Asking a helper']
  ])('says %s %j without its words', (name, input, expected) => {
    expect(lineFor(name, input)).toBe(expected)
  })

  it('matches Slack path shortening identically for non-clipped activity lines', () => {
    const samples: [string, string][] = [
      ['Read', '/Users/morgan/repo/src/connector.ts'],
      ['Edit', 'C:\\Users\\morgan\\repo\\index.ts'],
      ['Bash', 'pnpm test /Users/morgan/repo/a.test.ts'],
      ['WebFetch', 'https://docs.example.com/guide?token=secret'],
      ['Read', 'src/shared/connectors/connector-turn-activity-line.ts']
    ]
    for (const [toolName, toolInput] of samples) {
      const line = connectorTurnActivityLine(toolName, toolInput)?.text ?? ''
      expect(redactLocalPaths(line)).toBe(line)
      expect(line).not.toContain(INVENTED_USER)
    }
  })

  it.each([
    ['/Users/morgan/bin/my-tool', undefined, 'Using a tool'],
    ['C:\\Users\\morgan\\bin\\lint.exe', undefined, 'Using a tool'],
    ['/Users/morgan', undefined, 'Using a tool'],
    ['API_KEY=sk-1234567890abcdef', undefined, 'Using a tool'],
    ['mcp__/Users/morgan/srv__run_check', undefined, 'Using srv (run check)'],
    ['mcp__API_KEY=sk-1234567890abcdef__run', undefined, 'Using a tool'],
    ['constructor', 'demo.ts', 'Using constructor']
  ])(
    'shortens local paths and hides secrets in tool names (%s)',
    (toolName, toolInput, expected) => {
      const line = connectorTurnActivityLine(toolName, toolInput)?.text
      expect(line).toBe(expected)
      expect(line).not.toContain(INVENTED_USER)
    }
  )
})

describe('connectorTurnActivityStepTitle', () => {
  it.each([
    ['Inspect /Users/morgan/repo/src/index.ts', 'Inspect index.ts'],
    ['Check C:\\Users\\morgan\\repo\\config.json', 'Check config.json'],
    ['Read /mnt/c/Users/morgan/work/data.csv', 'Read data.csv'],
    ['Update ~/notes/plan.md and file:///Users/morgan/docs/spec.md', 'Update plan.md and spec.md'],
    ['Check /Users/morgan', 'Check ~']
  ])('shortens local paths in plan steps (%s)', (input, expected) => {
    const title = connectorTurnActivityStepTitle(input)
    expect(title).toBe(expected)
    expect(title).not.toContain(INVENTED_USER)
  })

  it('still hides steps that look like secrets', () => {
    expect(connectorTurnActivityStepTitle('Set API_KEY=sk-1234567890abcdef')).toBe(
      ACTIVITY_STEP_LEFT_OUT
    )
  })
})
