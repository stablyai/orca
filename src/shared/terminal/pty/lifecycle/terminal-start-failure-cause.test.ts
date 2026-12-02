import { describe, expect, it } from 'vitest'
import {
  wslDistroHoldMessage as holdCode,
  wslDistroHoldUserMessage
} from '../../../remote-runtime/wsl-hosts/wsl-distro-stopped-hold'
import {
  classifyTerminalStartFailure,
  sanitizeCreateWarningDetail
} from './terminal-start-failure-cause'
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
  })
})

describe('sanitizeCreateWarningDetail', () => {
  it('drops credentials, stack frames and the worktree path, matching the path literally', () => {
    const detail = sanitizeCreateWarningDetail(
      [
        'spawn failed in /home/u/ws/feature/src with token ghp_0123456789abcdefghijklmnopqrstuvwxyzAB',
        '    at spawn (node:internal/child_process:420:11)',
        'Authorization: Bearer abc.def.ghi',
        'line three',
        'line four'
      ].join('\n'),
      worktreePath
    )
    expect(detail).not.toContain('/home/u/ws')
    expect(detail).toContain('feature/src')
    expect(detail).not.toContain('ghp_0123')
    expect(detail).not.toContain('abc.def.ghi')
    expect(detail).not.toContain('at spawn')
    expect(detail).not.toContain('line four')

    expect(
      sanitizeCreateWarningDetail(
        'C:\\Users\\u\\ws\\x failed; C:/Users/u/ws/x too',
        'C:\\Users\\u\\ws\\x\\'
      )
    ).toBe('x failed; x too')
    const metaPath = '/tmp/[a](b)+.$'
    expect(sanitizeCreateWarningDetail(`cd ${metaPath} failed`, metaPath)).toBe(
      'cd [a](b)+.$ failed'
    )
    expect(sanitizeCreateWarningDetail('cd /home/u/ws/feature failed', `${worktreePath}/`)).toBe(
      'cd feature failed'
    )
    expect(sanitizeCreateWarningDetail('agent_session_operation_unknown', worktreePath)).toBe('')
    const bounded = Array.from(sanitizeCreateWarningDetail('z'.repeat(2000), worktreePath))
    expect(bounded).toHaveLength(1024)
    expect(bounded.at(-1)).toBe('…')
  })

  it("reduces a local shell spawn failure to one line without the host's paths", () => {
    // The shape local-pty-executable-spawn throws when every shell fails.
    expect(
      sanitizeCreateWarningDetail(
        'Failed to spawn shell "/bin/zsh": posix_spawnp failed. (shell: /bin/zsh, cwd: /home/u/ws/feature/pkg, arch: arm64, platform: darwin 25.5.0, orca: 1.2.3). If this persists, please file an issue.',
        worktreePath
      )
    ).toBe(
      'Failed to spawn shell "…": posix_spawnp failed. (shell: …, cwd: feature/pkg, arch: arm64, platform: darwin 25.5.0, orca: 1.2.3). If this persists, please file an issue.'
    )
    expect(
      sanitizeCreateWarningDetail(
        'Failed to spawn shell "C:\\Program Files\\Git\\bin\\bash.exe": spawn failed (shell: C:\\Program Files\\Git\\bin\\bash.exe, cwd: D:\\Other Repo, arch: x64, platform: win32 10.0, orca: 1.2.3).\r\nSee \\\\server\\share\\log.txt',
        'C:\\Users\\u\\ws\\x'
      )
    ).toBe(
      'Failed to spawn shell "…": spawn failed (shell: …, cwd: …, arch: x64, platform: win32 10.0, orca: 1.2.3). See …'
    )
    expect(sanitizeCreateWarningDetail('ratio 1 / 2 and/or 3/4', worktreePath)).toBe(
      'ratio 1 / 2 and/or 3/4'
    )
  })
})
