import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { platform } from 'node:process'
import { describe, expect, it } from 'vitest'
import { resolveAgentStartupPlanInputs } from '../../agent-launch/startup/agent-startup-plan-inputs'
import { buildAgentStartupPlan } from '../../agent-launch/startup/tui-agent-startup'
import { stageStartupCommand, withPowerShellTypedCallOperator } from './startup-command-staging'

// GAP-A candidate-fix regression (stablyai/orca#47662 custom TUI agents, round 4).
//
// The real Windows delivery path, verified end to end in this round:
//   - The PowerShell `-EncodedCommand` bootstrap budget is already consumed by
//     the OSC 133 bootstrap alone (measured: bootstrap-only encoded payload is
//     29,080 chars against a 28,400 budget), so agent startup commands are never
//     delivered through shell args (`startupCommandDeliveredInShellArgs` is
//     unset). The daemon stages the command instead, and on win32
//     stageStartupCommand always answers `typed`, so the RAW plan line is typed
//     into the ready PowerShell — exactly where a quoted executable head parses
//     as an expression and fails (`Unexpected token`).
//   - stageStartupCommand is the single shared choke point for that typed
//     delivery (daemon terminal-host publish and local PTY activation both call
//     it), and agent recognition (recognizeAgentProcessFromCommandLine) runs on
//     the raw command BEFORE delivery, so a staging-layer fix keeps recognition,
//     pane identity, argv separator, and saved/restored config untouched.
//   - Round-6 boundary (xiha review): the call-operator transform applies ONLY
//     at the Orca agent-built boundary (orcaBuiltLine === true, i.e. launchAgent
//     set at both call sites). Non-agent startup commands (false/undefined) must
//     stay byte-identical — a user PowerShell statement like a bare quoted string
//     is an expression, and `& ` would change its syntax.
//   - Round-6 isolation (xiha review P2): pure tests never call
//     stageStartupCommand with a staging-capable POSIX combination without an
//     isolated directory; staging or a scheduled sweep must only ever touch a
//     workspace fixture created for that test, never the shared system tmpdir.
//
// Evidence rules (same discipline as the round-3 shell suite):
//   - Every executing case creates its own unique spaced directory under
//     tmp-evidence/ inside the workspace (atomic mkdir, 'wx' files). Nothing is
//     deleted or overwritten; skips log their reason BEFORE any filesystem
//     access; each executing case writes a full case-record.json.
//   - PowerShell processes can exit 0 even after a parse error, so every
//     execution assertion also judges stderr and the fixture output — never the
//     exit code alone.
//   - Known-unfixed (NOT claimed here): embedded double quotes are still lost by
//     PS 5.1 native argument handoff and .cmd heads still truncate multiline
//     prompts at CRLF (GAP-B, measured by the round-3 control cases); the
//     sequenced-setup Invoke-Expression path is out of scope; live Electron
//     panes were not run.

const d = platform === 'win32' ? describe : describe.skip

const WORKSPACE_TMP = join(process.cwd(), 'tmp-evidence')
const NODE = process.execPath
const NODE_IS_SPACED = NODE.includes(' ')
const SKIP_REASON = `SKIP BEFORE ANY FILESYSTEM ACCESS: process.execPath (${NODE}) has no spaces on this machine, so the quoted-space-path head cannot be exercised here`

// Single-line, no embedded double quotes, no CRLF: this prompt must arrive as ONE
// token so that only GAP-A (the parse gap) is under test here. GAP-B fidelity
// (quotes/CRLF) is measured by the round-3 control cases, which stay as the
// record that it is NOT fixed.
const PROMPT = "deploy tier for 'sam' check `bt` and $d path"

function createCaseDir(label: string): string {
  mkdirSync(WORKSPACE_TMP, { recursive: true })
  const dir = join(WORKSPACE_TMP, `orca assembly probe ${process.pid}-${Date.now()}-${label}`)
  // No recursive: an existing name throws — never overwrite.
  mkdirSync(dir)
  return dir
}

function writeExclusive(path: string, content: string): void {
  writeFileSync(path, content, { flag: 'wx' })
}

function buildWinLaunchPlan(launchCommand: string, prompt: string) {
  return buildAgentStartupPlan({
    ...resolveAgentStartupPlanInputs({
      agent: 'claude',
      settings: { agentCmdOverrides: { claude: launchCommand } },
      launchCommand,
      platform: 'win32',
      shell: undefined,
      isRemote: false
    }),
    prompt,
    allowEmptyPromptLaunch: true
  })
}

/** The production typed-delivery step for a Windows PowerShell agent pane. */
function stageWinTyped(command: string, shellPath = 'powershell.exe') {
  const staged = stageStartupCommand({
    command,
    shellPath,
    orcaBuiltLine: true,
    platform: 'win32'
  })
  expect(staged.delivery).toBe('typed')
  return staged.command
}

type ShellResult = { code: number | null; stderr: string; stdout: string }

/** Types the staged line into a real local PowerShell, the same parse surface the product uses. */
async function runInPowerShell(commandLine: string, cwd: string, timeoutMs = 60_000): Promise<ShellResult> {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive'], {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString()
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`powershell timed out. stderr so far:\n${stderr}`))
    }, timeoutMs)
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      resolve({ code, stderr, stdout })
    })
    child.stdin?.write(`${commandLine}\r\nexit\r\n`)
    child.stdin?.end()
  })
}

type Received = { cwd: string; argv: string[] } | null

function readReceived(path: string): Received {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

interface CaseRecord {
  case: string
  dir: string
  planCommand: string
  stagedCommand: string
  exitCode: number | null
  stdout: string
  stderr: string
  expectedPrompt: string
  received: Received
}

function writeCaseRecord(dir: string, record: CaseRecord): void {
  writeExclusive(join(dir, 'case-record.json'), JSON.stringify(record, null, 2))
}

describe('typed startup delivery keeps PowerShell quoted heads invocable (pure staging assertions)', () => {
  it('prefixes the call operator for a quoted executable head on win32 PowerShell, verbatim otherwise', () => {
    const command = '"C:\\Program Files\\nodejs\\node.exe" --foo bar'
    expect(stageWinTyped(command)).toBe(`& ${command}`)
  })

  it('keeps non-agent startup commands byte-identical (orcaBuiltLine false/undefined never transforms)', () => {
    const command = '"C:\\Program Files\\nodejs\\node.exe" --foo bar'
    // A user PowerShell pane whose initial command is a bare quoted string: valid
    // expression-mode PowerShell, and `& ` would turn it into a command invocation.
    const userText = '"ready"'
    // orcaBuiltLine: false — plain user launch (launchAgent unset at both call sites).
    expect(
      stageStartupCommand({ command, shellPath: 'powershell.exe', orcaBuiltLine: false, platform: 'win32' })
    ).toEqual({ command, delivery: 'typed' })
    // orcaBuiltLine undefined — the same default when the flag is absent.
    expect(stageStartupCommand({ command, shellPath: 'powershell.exe', platform: 'win32' })).toEqual({
      command,
      delivery: 'typed'
    })
    expect(
      stageStartupCommand({ command: userText, shellPath: 'powershell.exe', orcaBuiltLine: false, platform: 'win32' })
    ).toEqual({ command: userText, delivery: 'typed' })
  })

  it('leaves bare heads untouched', () => {
    expect(stageWinTyped('jcode --tui')).toBe('jcode --tui')
  })

  it('leaves an explicit call operator untouched (no double prefix)', () => {
    const command = '& "C:\\Program Files\\nodejs\\node.exe" --foo'
    expect(stageWinTyped(command)).toBe(command)
  })

  it('leaves win32 cmd.exe and POSIX shells untouched (no call operator outside PowerShell)', () => {
    const command = '"C:\\Program Files\\nodejs\\node.exe" --foo'
    expect(stageWinTyped(command, 'cmd.exe')).toBe(command)
    expect(stageWinTyped(command, 'C:\\Program Files\\Git\\bin\\bash.exe')).toBe(command)
    const posix = stageStartupCommand({
      command,
      shellPath: '/bin/bash',
      orcaBuiltLine: true,
      platform: 'linux',
      // Isolation guard: at HEAD this combination cannot stage (needsStaging is
      // false), but if a future change makes it stage, the script and its sweep
      // must land in this workspace fixture — never the shared system tmpdir.
      directory: createCaseDir('posix-bash-guard')
    })
    // POSIX delivery is staging/verbatim as before; the call operator is meaningless there.
    expect(posix.command === command || posix.command === `. ${JSON.stringify(posix.scriptPath)}` || posix.delivery === 'staged').toBe(true)
    expect(posix.command.startsWith('&')).toBe(false)
  })

  it('recognizes real PowerShell shellPath shapes and only those (applicability conditions)', () => {
    const command = '"C:\\Program Files\\nodejs\\node.exe" --foo'
    const prefixed = `& ${command}`
    // Real absolute Windows paths (backslash basename), case-insensitive.
    expect(stageWinTyped(command, 'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')).toBe(prefixed)
    expect(stageWinTyped(command, 'C:\\WINDOWS\\SYSTEM32\\WindowsPowerShell\\v1.0\\POWERSHELL.EXE')).toBe(prefixed)
    expect(stageWinTyped(command, 'C:\\Program Files\\PowerShell\\7\\pwsh.exe')).toBe(prefixed)
    expect(stageWinTyped(command, 'pwsh')).toBe(prefixed)
    // Non-PowerShell Windows shells stay untouched, including near-miss names.
    expect(stageWinTyped(command, 'C:\\Windows\\System32\\wsl.exe')).toBe(command)
    expect(stageWinTyped(command, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell_ise.exe')).toBe(command)
    expect(stageWinTyped(command, 'C:\\Windows\\system32\\cmd.exe')).toBe(command)
    // POSIX pwsh identity is a property of the PURE helper: calling stageStartupCommand
    // with this combination would stage an orca-launch script into the shared system
    // tmpdir and schedule a sweep of it (P2, round 6) — tests never do that; this case
    // checks the helper directly, which touches no filesystem.
    expect(withPowerShellTypedCallOperator(command, '/usr/bin/pwsh', 'linux', true)).toBe(command)
    // Leading whitespace before the quoted head still gets the operator; whitespace after '&' stays legal PowerShell.
    expect(stageWinTyped(`   ${command}`)).toBe(`&    ${command}`)
  })
})

d('real Windows PowerShell typed delivery (win32; each case gets its own unique spaced evidence dir)', () => {
  it('the actual generated plan launches a safe argv fixture through the production typed delivery, with no hand-added call operator', async ({ skip }) => {
    if (!NODE_IS_SPACED) {
      console.log(SKIP_REASON)
      skip()
      return
    }
    const dir = createCaseDir('pipeline-direct')
    const echoMjs = join(dir, 'echo argv.mjs')
    writeExclusive(
      echoMjs,
      [
        `import { writeFileSync } from 'node:fs'`,
        `const out = process.argv[2]`,
        // Exclusive create: a rerun in the same dir would fail loudly instead of overwriting.
        `writeFileSync(out, JSON.stringify({ cwd: process.cwd(), argv: process.argv.slice(3) }), { flag: 'wx' })`
      ].join('\n')
    )
    const outDirect = join(dir, 'out-direct.json')
    const plan = buildWinLaunchPlan(`"${NODE}" "${echoMjs}" "${outDirect}"`, PROMPT)
    expect(plan).not.toBeNull()
    console.log('[pipeline-direct] plan.launchCommand:', plan?.launchCommand)
    expect(plan?.launchCommand.startsWith(`"${NODE}"`)).toBe(true)
    // The plan itself is unchanged by the fix (recognition and saved config keep seeing this).
    const stagedCommand = stageWinTyped(plan?.launchCommand ?? '')
    console.log('[pipeline-direct] staged (typed) command:', stagedCommand)
    const result = await runInPowerShell(stagedCommand, dir)
    const received = readReceived(outDirect)
    console.log('[pipeline-direct] exit:', result.code, '\nstdout:', result.stdout, '\nstderr:', result.stderr)
    console.log('[expected prompt, verbatim]', JSON.stringify(PROMPT))
    console.log('[received argv, verbatim]', JSON.stringify(received))
    writeCaseRecord(dir, {
      case: 'pipeline-direct',
      dir,
      planCommand: plan?.launchCommand ?? '',
      stagedCommand,
      exitCode: result.code,
      stdout: result.stdout,
      stderr: result.stderr,
      expectedPrompt: PROMPT,
      received
    })
    // Judge stderr + fixture, never the exit code alone (PowerShell still exits 0 after a parse error).
    expect(result.stderr, `fixture run must not hit a parser error; stderr was:\n${result.stderr}`).not.toMatch(/ParserError|Unexpected token/)
    expect(received, 'the fixture must have run and written its argv record').not.toBeNull()
    expect(received?.cwd).toBe(dir)
    expect(received?.argv[0]).toBe('--dangerously-skip-permissions')
    // Single-line, quote-free prompt arrives as one intact token.
    expect(received?.argv[1]).toBe(PROMPT)
    expect(received?.argv.length).toBe(2)
  })

  it('a quoted .cmd wrapper head also launches through the production typed delivery (single-line prompt)', async ({ skip }) => {
    if (!NODE_IS_SPACED) {
      console.log(SKIP_REASON)
      skip()
      return
    }
    const dir = createCaseDir('pipeline-cmd')
    const echoMjs = join(dir, 'echo argv.mjs')
    writeExclusive(
      echoMjs,
      [
        `import { writeFileSync } from 'node:fs'`,
        `const out = process.argv[2]`,
        `writeFileSync(out, JSON.stringify({ cwd: process.cwd(), argv: process.argv.slice(3) }), { flag: 'wx' })`
      ].join('\n')
    )
    const echoCmd = join(dir, 'echo argv.cmd')
    const outCmd = join(dir, 'out-cmd.json')
    writeExclusive(echoCmd, `@echo off\r\n"${NODE}" "%~dp0echo argv.mjs" "${outCmd}" %*\r\n`)
    const plan = buildWinLaunchPlan(`"${echoCmd}"`, PROMPT)
    expect(plan).not.toBeNull()
    const stagedCommand = stageWinTyped(plan?.launchCommand ?? '')
    console.log('[pipeline-cmd] staged (typed) command:', stagedCommand)
    const result = await runInPowerShell(stagedCommand, dir)
    const received = readReceived(outCmd)
    console.log('[pipeline-cmd] exit:', result.code, '\nstdout:', result.stdout, '\nstderr:', result.stderr)
    console.log('[received .cmd argv, verbatim]', JSON.stringify(received))
    writeCaseRecord(dir, {
      case: 'pipeline-cmd',
      dir,
      planCommand: plan?.launchCommand ?? '',
      stagedCommand,
      exitCode: result.code,
      stdout: result.stdout,
      stderr: result.stderr,
      expectedPrompt: PROMPT,
      received
    })
    expect(result.stderr).not.toMatch(/ParserError|Unexpected token/)
    expect(received).not.toBeNull()
    expect(received?.cwd).toBe(dir)
    expect(received?.argv[0]).toBe('--dangerously-skip-permissions')
    expect(received?.argv[1]).toBe(PROMPT)
    expect(received?.argv.length).toBe(2)
  })

  it('an empty prompt still launches: the staged command keeps the call operator and the fixture runs with no prompt token', async ({ skip }) => {
    if (!NODE_IS_SPACED) {
      console.log(SKIP_REASON)
      skip()
      return
    }
    const dir = createCaseDir('pipeline-empty')
    const echoMjs = join(dir, 'echo argv.mjs')
    writeExclusive(
      echoMjs,
      [
        `import { writeFileSync } from 'node:fs'`,
        `const out = process.argv[2]`,
        `writeFileSync(out, JSON.stringify({ cwd: process.cwd(), argv: process.argv.slice(3) }), { flag: 'wx' })`
      ].join('\n')
    )
    const outDirect = join(dir, 'out-direct.json')
    const plan = buildWinLaunchPlan(`"${NODE}" "${echoMjs}" "${outDirect}"`, '')
    expect(plan).not.toBeNull()
    console.log('[pipeline-empty] plan.launchCommand:', plan?.launchCommand)
    const stagedCommand = stageWinTyped(plan?.launchCommand ?? '')
    console.log('[pipeline-empty] staged (typed) command:', stagedCommand)
    expect(stagedCommand.startsWith(`& "${NODE}"`)).toBe(true)
    const result = await runInPowerShell(stagedCommand, dir)
    const received = readReceived(outDirect)
    console.log('[pipeline-empty] exit:', result.code, '\nstdout:', result.stdout, '\nstderr:', result.stderr)
    console.log('[received argv, verbatim]', JSON.stringify(received))
    writeCaseRecord(dir, {
      case: 'pipeline-empty',
      dir,
      planCommand: plan?.launchCommand ?? '',
      stagedCommand,
      exitCode: result.code,
      stdout: result.stdout,
      stderr: result.stderr,
      expectedPrompt: '',
      received
    })
    expect(result.stderr).not.toMatch(/ParserError|Unexpected token/)
    expect(received).not.toBeNull()
    expect(received?.cwd).toBe(dir)
    expect(received?.argv.length).toBe(1)
    expect(received?.argv.every((token) => !token.includes('deploy'))).toBe(true)
  })
})
