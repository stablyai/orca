import { expect, it } from 'vitest'
import { selectForegroundProcessCandidate } from './foreground-process-selection'
import { recognizeAgentProcessFromCommandLine } from './agent-process-recognition'

// Process tables flatten argv, so inline source and script arguments appear as bare tokens.
it.each([
  ['python3 /Users/me/.local/share/uv/tools/kimi-cli/bin/kimi -m kimi-k2', 'kimi'],
  ['sh -c cd /work/codex && make', null],
  ['node server.js --root /Users/me/src/claude', null],
  ['pwsh -NoProfile -ExecutionPolicy Bypass -File C:\\bin\\claude.ps1', 'claude'],
  ['sh - /usr/local/bin/claude', 'claude'],
  ['bash -oe pipefail /usr/local/bin/claude', 'claude'],
  ['python3 -I -c import hermes_bootstrap; hermes_bootstrap.main()', 'hermes']
])('reads only the interpreter entrypoint of %s', (commandLine, agent) => {
  expect(recognizeAgentProcessFromCommandLine(commandLine)?.agent ?? null).toBe(agent)
})

// Headless flags belong to the agent's own argv, never to the interpreter options before its entrypoint.
it.each([
  ['sh -p /usr/local/bin/claude', 'claude'],
  ['bash -o json /usr/local/bin/qodercli', 'qoder'],
  ['node -- /usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js --print hi', null],
  ['sh -- /usr/local/bin/claude -p hi', null],
  ['node -- /usr/local/lib/node_modules/@zcode/cli/dist/zcode.cjs --prompt hi', null],
  ['sh /usr/local/bin/dsb -p hi', null],
  ['sh /usr/local/bin/dsb', 'dsb'],
  ['node /usr/lib/node_modules/@innocarpe/deepseek-build/npm/bin/dsb.js -p hi', null],
  ['node /usr/lib/node_modules/@innocarpe/deepseek-build/npm/bin/dsb.js', 'dsb'],
  ['node /usr/local/lib/node_modules/@deepseek-ai/dsh/lib/bin.js web', null],
  ['node /usr/local/lib/node_modules/@deepseek-ai/dsh/lib/bin.js', 'dsh'],
  ['node -- /usr/local/lib/node_modules/@minimax-ai/code/cli.js acp', null]
])('filters headless flags only after the interpreter entrypoint of %s', (commandLine, agent) => {
  expect(recognizeAgentProcessFromCommandLine(commandLine)?.agent ?? null).toBe(agent)
})

it.each([
  ['openclaude -p hi', null],
  ['openclaude --output-format json --print hi', null],
  ['openclaude --output-format json', 'openclaude'],
  ['openclaude -- --print', 'openclaude']
])('reads only a print flag as headless in %s', (commandLine, agent) => {
  expect(recognizeAgentProcessFromCommandLine(commandLine)?.agent ?? null).toBe(agent)
})

const freehandPython =
  '/Users/me/.local/share/uv/tools/freehand-ai/bin/python /Users/me/.local/bin/freehand'
it.each([
  // Python console scripts have no .py suffix; args after it belong to Freehand, not Python.
  [freehandPython, 'freehand'],
  [`${freehandPython} -c`, 'freehand'],
  [`${freehandPython} --resume abc`, 'freehand'],
  [`${freehandPython} --mod models`, 'freehand'],
  [`${freehandPython} --resume --model models`, 'freehand'],
  [`${freehandPython} --model group/daily --effort low`, 'freehand'],
  [`${freehandPython} --model -`, 'freehand'],
  [`${freehandPython} "fix the failing test"`, 'freehand'],
  ['python3 "/tmp/uv tools/bin/freehand" --continue', 'freehand'],
  [`${freehandPython} -p fix`, null],
  [`${freehandPython} -pfix`, null],
  [`${freehandPython} --print=fix`, null],
  [`${freehandPython} -p -`, null],
  [`${freehandPython} --resume - -p fix`, null],
  [`${freehandPython} models`, null],
  [`${freehandPython} sessions --all`, null],
  [`${freehandPython} hello acp`, null],
  [`${freehandPython} -- models`, null],
  [`${freehandPython} -h`, null],
  [`${freehandPython} --help`, null],
  [`${freehandPython} --version`, null],
  ['freehand', 'freehand'],
  ['freehand -p hi', null],
  ['freehand status', null]
])('recognizes only the interactive Freehand REPL in %s', (commandLine, agent) => {
  expect(recognizeAgentProcessFromCommandLine(commandLine)?.agent ?? null).toBe(agent)
})

// Unquoted ps command= rows: only the first leftover positional after first_message can dispatch a subcommand
// (`hello acp` really runs `acp`, and `fix status failed` hits subparser `status`). Once a non-subcommand first
// leftover starts the tail (`fix the failing check`, `hello world models`), later subcommand-named words are treated
// as prompt text: real quoted prompts are one argv string, while unquoted invalid-choice argv exits before persisting.
it.each([
  [`${freehandPython} fix the failing test`, 'freehand'],
  [`${freehandPython} --model group/daily fix the failing test`, 'freehand'],
  [`${freehandPython} -p fix the failing test`, null],
  [`${freehandPython} -pfix the failing test`, null],
  [`${freehandPython} hello acp`, null],
  [`${freehandPython} hello world models`, 'freehand'],
  [`${freehandPython} fix the failing check`, 'freehand'],
  [`${freehandPython} "the check is broken models"`, 'freehand'],
  // Accepted tradeoff, not an open bug: flattened `fix status failed` and unquoted `fix status failed` give the
  // same tokens. Filtering first-leftover `status` protects long-lived subcommand servers even though it drops that prompt.
  [`${freehandPython} fix status failed`, null],
  [`${freehandPython} fix the status failed`, 'freehand'],
  [`${freehandPython} fix check`, null],
  [`${freehandPython} status failed`, null],
  [`${freehandPython} models`, null],
  [`${freehandPython} fix the failing test --effort bogus`, null],
  [`${freehandPython} fix the failing test --unknown-flag`, null],
  [`${freehandPython} --effort bogus fix the failing test`, null]
])('handles flattened ps snapshot tokens for Freehand in %s', (commandLine, agent) => {
  expect(recognizeAgentProcessFromCommandLine(commandLine)?.agent ?? null).toBe(agent)
})

it.each([
  ['qodercli --list-models', null],
  ['qoderclicn status --output json', null],
  ['qodercli status page is broken', 'qoder'],
  ['qodercn .', null],
  ['qodercn --resume s1', 'qoder-cn'],
  ['/bin/bash /Users/me/.qoder-cn/entry/qodercn .', null],
  ['/bin/bash /Users/me/.qoder-cn/entry/qodercn --resume s1', 'qoder-cn'],
  ['/bin/bash /Users/me/.qoder/entry/qoder .', null],
  ['qodercn "fix the login bug"', 'qoder-cn'],
  ['node /usr/local/bin/qoder CI/CD is failing', 'qoder'],
  ['node /usr/local/bin/qodercn src/app.ts has a bug', 'qoder-cn'],
  ['qodercn /help', 'qoder-cn'],
  ['qodercn ide', null],
  ['qodercn C:\\repo', null],
  ['qodercn \\\\server\\share', null],
  ['qoder packages/web', null],
  ['qoder myproject', null],
  ['qodercn --worktree=/a/b', 'qoder-cn'],
  ['qodercn https://example.com/a/b', 'qoder-cn'],
  ['qodercn 修复登录页面的错误', 'qoder-cn']
])('tells a Qoder IDE launch from a CLI prompt in %s', (commandLine, agent) => {
  expect(recognizeAgentProcessFromCommandLine(commandLine)?.agent ?? null).toBe(agent)
})

const native = '/Users/me/.local/share/claude/versions/2.1.358'
const front = { pid: 72, ppid: 68, pgid: 72, tpgid: 72, depth: 1, stat: 'S+', tty: 'ttys005' }
it.each([
  ['qodercli -i Add -o json output to our CLI', 'qodercli'],
  [`${native} --resume session`, 'claude'],
  ['/home/me/.local/share/claude/versions/2.1.354 --model opus', 'claude'],
  ['/Users/me/.local/bin/claude', 'claude'],
  ['/usr/local/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe', 'claude'],
  ['node /usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js', 'claude'],
  ['"C:\\Users\\me\\.local\\bin\\claude.exe" --resume session', 'claude'],
  [`${native} --print hi`, null],
  [`${native} --output-format=stream-json`, null],
  ['2.1.358', null],
  ['/tmp/claude/versions/2.1.358', null],
  ['/tmp/2.1.358', null],
  [`sh -c ${native}`, null],
  [`tmux new-session ${native}`, null],
  [`node ${native}`, null]
])('checks the live foreground executable in %s', (command, expected) => {
  expect(
    selectForegroundProcessCandidate([{ ...front, command }])?.recognized.processName ?? null
  ).toBe(expected)
})

it('requires a live versioned leader with no unrelated foreground job', () => {
  const leader = { ...front, command: native }
  const child = { ...front, pid: 73, ppid: 72, depth: 2, command: 'git status' }
  expect(selectForegroundProcessCandidate([leader, child])?.recognized.agent).toBe('claude')
  expect(selectForegroundProcessCandidate([leader, { ...child, ppid: 68 }])).toBeNull()
  expect(selectForegroundProcessCandidate([{ ...leader, pgid: 68, tpgid: 68 }])).toBeNull()
  expect(selectForegroundProcessCandidate([{ ...leader, tpgid: 68 }])).toBeNull()
  expect(selectForegroundProcessCandidate([{ ...leader, stat: 'T+' }])).toBeNull()
})

it('leaves the outer shell alone when a background job owns a nested terminal', () => {
  const outer = { ...front, pid: 60, ppid: 1, pgid: 60, tpgid: 60, tty: 'ttys004', command: 'zsh' }
  const job = { ...outer, pid: 61, ppid: 60, pgid: 61, stat: 'S', command: 'dtach' }
  const inner = { ...front, pid: 68, ppid: 61, pgid: 68, stat: 'S', command: 'zsh' }
  const leader = { ...front, command: native }
  const tree = [outer, job, inner, leader]
  expect(selectForegroundProcessCandidate([leader], tree)).toBeNull()
  const shellRows = tree.map(({ tty: _tty, ...row }) => row)
  expect(selectForegroundProcessCandidate([shellRows[3]], shellRows)).toBeNull()
  expect(selectForegroundProcessCandidate([leader], [inner, leader])?.recognized.agent).toBe(
    'claude'
  )
})
