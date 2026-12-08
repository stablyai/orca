import { describe, expect, it } from 'vitest'
import {
  wslDistroHoldMessage as holdCode,
  wslDistroHoldUserMessage
} from '../../../remote-runtime/wsl-hosts/wsl-distro-stopped-hold'
import { classifyTerminalStartFailure } from './terminal-start-failure-cause'
import {
  LEGACY_PTY_ALLOCATION_HINT,
  LEGACY_TERMINAL_PROCESS_LIMIT_HINT,
  PTY_ALLOCATION_HINT,
  TERMINAL_HOST_CAP_HINT,
  TERMINAL_PROCESS_LIMIT_HINT
} from './terminal-spawn-error-copy'
import { TerminalHostCapError, describeTerminalHostCapRefusal } from './terminal-host-cap-refusal'
import { terminalStartError } from './terminal-start-failure'

const worktreePath = '/home/u/ws/feature'
const causeOf = (error: unknown) => classifyTerminalStartFailure(error, { worktreePath }).cause

describe('classifyTerminalStartFailure', () => {
  it('trusts typed evidence first, and only well-formed counts', () => {
    expect(causeOf(new TerminalHostCapError(5, 5))).toEqual({
      kind: 'terminal_host_cap',
      inUse: 5,
      limit: 5
    })
    expect(causeOf(new Error(new TerminalHostCapError(-1, 5).message))).toEqual({
      kind: 'terminal_host_cap'
    })
    const gitBash = terminalStartError('bash exited', {
      kind: 'exited',
      exitCode: 1,
      initialOutputDiagnostic: 'git-bash-console-capacity'
    })
    expect(causeOf(new Error('wrapped', { cause: gitBash }))).toEqual({
      kind: 'git_bash_console_capacity'
    })
    const uncertain = classifyTerminalStartFailure(
      Object.assign(new Error('agent_session_operation_unknown'), { cause: gitBash }),
      { worktreePath }
    )
    expect(uncertain.unconfirmed).toBe(true)
    expect(
      uncertain.legacyMessage.startsWith("Couldn't confirm the terminal started. Git Bash")
    ).toBe(true)
  })

  it('reads host hints only where hosts put them: a line start, or after a known wrapper', () => {
    for (const [hint, kind] of [
      [PTY_ALLOCATION_HINT, 'pty_allocation_limit'],
      [LEGACY_PTY_ALLOCATION_HINT, 'pty_allocation_limit'],
      [TERMINAL_PROCESS_LIMIT_HINT, 'terminal_process_limit'],
      [LEGACY_TERMINAL_PROCESS_LIMIT_HINT, 'terminal_process_limit']
    ] as const) {
      expect(causeOf(new Error(`${hint}\nposix_openpt failed: EAGAIN`))).toEqual({ kind })
      expect(causeOf(new Error(`${hint}\r\nposix_openpt failed: EAGAIN`))).toEqual({ kind })
      expect(causeOf(new Error(`Error: ${hint}`))).toEqual({ kind })
      expect(causeOf(new Error(`User said ${hint}`))).toEqual({ kind: 'unknown' })
      expect(causeOf(new Error(`Note to self: ${hint}`))).toEqual({ kind: 'unknown' })
    }
    expect(
      causeOf(
        new Error(
          `Failed to spawn shell "/bin/zsh": ${TERMINAL_PROCESS_LIMIT_HINT}\nposix_spawn failed (errno 35). If this persists, please file an issue.`
        )
      )
    ).toEqual({ kind: 'terminal_process_limit' })
    expect(causeOf(new Error(`${PTY_ALLOCATION_HINT}\n${TERMINAL_PROCESS_LIMIT_HINT}`))).toEqual({
      kind: 'unknown'
    })
  })

  it('reads a host-cap refusal only at a boundary, in either form, and every one must agree', () => {
    const capped = new TerminalHostCapError(7, 8).message
    const counted = { kind: 'terminal_host_cap', inUse: 7, limit: 8 }
    expect(causeOf(new Error(`Error: ${capped}`))).toEqual(counted)
    const worded = describeTerminalHostCapRefusal({ code: 'terminal_host_cap', inUse: 7, limit: 8 })
    expect(causeOf(new Error(worded))).toEqual(counted)
    expect(causeOf(new Error(`${capped}\n${worded}`))).toEqual(counted)
    expect(causeOf(new Error(`The log says ${TERMINAL_HOST_CAP_HINT}`))).toEqual({
      kind: 'unknown'
    })
    expect(causeOf(new Error(`Quoted: ${worded}`))).toEqual({ kind: 'unknown' })
    expect(causeOf(new Error(`${capped}\n${new TerminalHostCapError(1, 8).message}`))).toEqual({
      kind: 'unknown'
    })
    expect(causeOf(new Error(`${capped}\n${PTY_ALLOCATION_HINT}`))).toEqual({ kind: 'unknown' })
  })

  it('reads each host-cap claim and its counts at its own boundaries only', () => {
    const worded = describeTerminalHostCapRefusal({ code: 'terminal_host_cap', inUse: 7, limit: 8 })
    const subjects = describeTerminalHostCapRefusal(
      { code: 'terminal_host_cap' },
      "the worker's terminal"
    )
    expect(causeOf(new Error(subjects))).toEqual({ kind: 'terminal_host_cap' })
    // Prose that quotes the reason is not the refusal.
    expect(
      causeOf(
        new Error(
          'Orca refused to say "because this host is at its terminal limit". Free terminals, then try again.'
        )
      )
    ).toEqual({ kind: 'unknown' })
    // A worded line keeps its own counts, not a later quoted hint's.
    expect(
      causeOf(new Error(`${worded} Logged: "${new TerminalHostCapError(1, 9).message}"`))
    ).toEqual({ kind: 'terminal_host_cap', inUse: 7, limit: 8 })
    expect(causeOf(new Error(`${worded}\n${new TerminalHostCapError(1, 9).message}`))).toEqual({
      kind: 'unknown'
    })
    // A bare hint ends at the line end or a space; any other text glued to it is not the hint.
    expect(causeOf(new Error(TERMINAL_HOST_CAP_HINT))).toEqual({ kind: 'terminal_host_cap' })
    expect(causeOf(new Error(`${TERMINAL_HOST_CAP_HINT}\r\nmore`))).toEqual({
      kind: 'terminal_host_cap'
    })
    expect(causeOf(new Error(`${TERMINAL_HOST_CAP_HINT}xyz`))).toEqual({ kind: 'unknown' })
  })

  it("reads a hint after the daemon's and the local shell's spawn wrappers, quotes in paths included", () => {
    expect(
      causeOf(
        new Error(
          `Daemon failed to spawn shell "C:\\Program Files\\PowerShell\\7\\pwsh.exe" with cwd "D:\\Repo": ${PTY_ALLOCATION_HINT}\nposix_openpt failed (orca: 1.2.3, arch: x64, platform: win32 10.0)`
        )
      )
    ).toEqual({ kind: 'pty_allocation_limit' })
    expect(
      causeOf(
        new Error(`Failed to spawn shell "/opt/my "odd" shell": ${TERMINAL_PROCESS_LIMIT_HINT}`)
      )
    ).toEqual({ kind: 'terminal_process_limit' })
    expect(
      causeOf(new Error(`Daemon failed to spawn shell "/bin/zsh": ${PTY_ALLOCATION_HINT}`))
    ).toEqual({ kind: 'unknown' })
    expect(causeOf(new Error(`Something failed: ${PTY_ALLOCATION_HINT}`))).toEqual({
      kind: 'unknown'
    })
  })

  it('names a held WSL distro only from a code or sentence at a boundary, never two', () => {
    expect(causeOf(new Error(holdCode('Ubuntu-24.04', 'stopped')))).toEqual({
      kind: 'wsl_distro_hold',
      distro: 'Ubuntu-24.04',
      state: 'stopped'
    })
    expect(causeOf(new Error(`Error: ${holdCode('Debian', 'unverifiable')}`))).toEqual({
      kind: 'wsl_distro_hold',
      distro: 'Debian',
      state: 'unverifiable'
    })
    const sentence = wslDistroHoldUserMessage({ distro: 'Arch', state: 'stopped' })
    expect(causeOf(new Error(sentence))).toEqual({
      kind: 'wsl_distro_hold',
      distro: 'Arch',
      state: 'stopped'
    })
    expect(causeOf(new Error(`x${holdCode('Ubuntu', 'stopped')}`))).toEqual({ kind: 'unknown' })
    expect(causeOf(new Error(`spawn refused: ${holdCode('Ubuntu', 'stopped')}`))).toEqual({
      kind: 'unknown'
    })
    expect(causeOf(new Error(`A user wrote: ${sentence}`))).toEqual({ kind: 'unknown' })
    expect(
      causeOf(new Error(`${holdCode('Ubuntu', 'stopped')}\n${holdCode('Debian', 'stopped')}`))
    ).toEqual({ kind: 'unknown' })
    expect(
      causeOf(new Error(`${holdCode('Ubuntu', 'stopped')}\n${holdCode('Ubuntu', 'unverifiable')}`))
    ).toEqual({ kind: 'unknown' })

    // A benign earlier line naming a distro never swallows a genuine hold on a later line.
    expect(causeOf(new Error(`The WSL distro list was refreshed.\n${sentence}`))).toEqual({
      kind: 'wsl_distro_hold',
      distro: 'Arch',
      state: 'stopped'
    })
  })

  it('sends detail only for an unknown cause, never for a recognized one', () => {
    const recognized = classifyTerminalStartFailure(new TerminalHostCapError(1, 1), {
      worktreePath
    })
    expect(recognized.detail).toBe('')
    expect(recognized.legacyMessage).toBe(new TerminalHostCapError(1, 1).message)
    expect(classifyTerminalStartFailure(new Error('spawn EACCES'), { worktreePath }).detail).toBe(
      'spawn EACCES'
    )
    // An uncertain start's bare code is not an explanation.
    expect(
      classifyTerminalStartFailure(new Error('agent_session_operation_unknown'), { worktreePath })
        .detail
    ).toBe('')
  })

  it("reads a hint only right after a wrapper's first terminator, wherever else its text appears", () => {
    // The wrapper closed at "/bin/zsh"; what follows is the child's prose, not the hint's place.
    expect(
      causeOf(
        new Error(`Failed to spawn shell "/bin/zsh": child logged "note": ${PTY_ALLOCATION_HINT}`)
      )
    ).toEqual({ kind: 'unknown' })
    // The hint's text inside the shell path neither counts nor hides the real one after the wrapper.
    expect(
      causeOf(
        new Error(`Failed to spawn shell "/tmp/${PTY_ALLOCATION_HINT}/zsh": ${PTY_ALLOCATION_HINT}`)
      )
    ).toEqual({ kind: 'pty_allocation_limit' })
    expect(
      causeOf(new Error(`Failed to spawn shell "/tmp/${TERMINAL_HOST_CAP_HINT}/zsh": spawn EACCES`))
    ).toEqual({ kind: 'unknown' })
    // A daemon cwd holding the terminator cuts the wrapper short, so its hint is not read.
    expect(
      causeOf(
        new Error(
          `Daemon failed to spawn shell "/bin/zsh" with cwd "/a": b": ${PTY_ALLOCATION_HINT}`
        )
      )
    ).toEqual({ kind: 'unknown' })
    // The same claim on two lines agrees; a different one on a later line conflicts.
    expect(causeOf(new Error(`${PTY_ALLOCATION_HINT}\nError: ${PTY_ALLOCATION_HINT}`))).toEqual({
      kind: 'pty_allocation_limit'
    })
    expect(
      causeOf(
        new Error(
          `${PTY_ALLOCATION_HINT}\nFailed to spawn shell "/bin/zsh": ${TERMINAL_PROCESS_LIMIT_HINT}`
        )
      )
    ).toEqual({ kind: 'unknown' })
    expect(
      causeOf(new Error(`${holdCode('Ubuntu', 'stopped')}\n${TERMINAL_HOST_CAP_HINT}`))
    ).toEqual({ kind: 'unknown' })
  })

  it('reads no hint after a wrapper whose paths leave its end ambiguous', () => {
    // A shell path holding the terminator and a hint, then the real terminator later on the line.
    expect(
      causeOf(
        new Error(
          `Failed to spawn shell "/tmp/a": ${PTY_ALLOCATION_HINT} private/zsh": posix_spawnp failed`
        )
      )
    ).toEqual({ kind: 'unknown' })
    // A daemon path holding a quote.
    expect(
      causeOf(
        new Error(
          `Daemon failed to spawn shell "/bin/zsh" with cwd "/Users/alice/team" Private Folder": ${PTY_ALLOCATION_HINT}`
        )
      )
    ).toEqual({ kind: 'unknown' })
    expect(
      causeOf(
        new Error(
          `Daemon failed to spawn shell "/a" with cwd "/b": ${PTY_ALLOCATION_HINT} with cwd "/c"`
        )
      )
    ).toEqual({ kind: 'pty_allocation_limit' })
    expect(
      causeOf(
        new Error(
          `Daemon failed to spawn shell "/a" with cwd "/b": ${PTY_ALLOCATION_HINT}" with cwd "/c": x`
        )
      )
    ).toEqual({ kind: 'unknown' })
  })

  it('reads no hint whose wrapper end may belong to a raw path running onto later lines', () => {
    expect(
      causeOf(
        new Error(
          `Failed to spawn shell "/tmp/a": ${PTY_ALLOCATION_HINT} private\nzsh": posix_spawnp failed`
        )
      )
    ).toEqual({ kind: 'unknown' })
    expect(
      causeOf(
        new Error(
          `Failed to spawn shell "/tmp/a\n${PTY_ALLOCATION_HINT}\nzsh": posix_spawnp failed`
        )
      )
    ).toEqual({ kind: 'unknown' })
    // A real multi-line hint after a wrapper that closes on its own line still counts.
    expect(
      causeOf(
        new Error(
          `Failed to spawn shell "/bin/zsh": ${LEGACY_PTY_ALLOCATION_HINT}\nposix_openpt failed`
        )
      )
    ).toEqual({ kind: 'pty_allocation_limit' })
  })

  it('reads a worded refusal only where its advice ends at its colon or a boundary', () => {
    for (const refusal of [
      { code: 'terminal_host_cap', inUse: 3, limit: 4 } as const,
      { code: 'terminal_host_cap' } as const
    ]) {
      const worded = describeTerminalHostCapRefusal(refusal)
      expect(causeOf(new Error(worded))).toEqual(
        refusal.inUse === undefined
          ? { kind: 'terminal_host_cap' }
          : { kind: 'terminal_host_cap', inUse: 3, limit: 4 }
      )
    }
    const advice =
      'Orca refused a new terminal because this host is at its terminal limit. Free terminals, then try again'
    expect(causeOf(new Error(advice))).toEqual({ kind: 'terminal_host_cap' })
    expect(causeOf(new Error(`${advice}\nmore`))).toEqual({ kind: 'terminal_host_cap' })
    expect(causeOf(new Error(`${advice}XYZ`))).toEqual({ kind: 'unknown' })
    expect(causeOf(new Error(`${advice}.`))).toEqual({ kind: 'unknown' })
  })

  it('never explains the uncertain-start code, padded or not, as a detail', () => {
    const padded = classifyTerminalStartFailure(new Error(' agent_session_operation_unknown \n'), {
      worktreePath
    })
    expect(padded.detail).toBe('')
    // Only the exact code marks a start as unconfirmed.
    expect(padded.unconfirmed).toBe(false)
    // Nor when the code is all that is left once stack frames go.
    const framed = classifyTerminalStartFailure(
      new Error('agent_session_operation_unknown\n    at foo (/home/u/x.ts:1:1)'),
      { worktreePath }
    )
    expect(framed.detail).toBe('')
    expect(framed.unconfirmed).toBe(false)
  })
})
