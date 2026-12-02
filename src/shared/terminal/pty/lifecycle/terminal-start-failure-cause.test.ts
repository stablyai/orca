import { describe, expect, it } from 'vitest'
import { wslDistroHoldMessage } from '../../../remote-runtime/wsl-hosts/wsl-distro-stopped-hold'
import {
  classifyTerminalStartFailure,
  sanitizeCreateWarningDetail
} from './terminal-start-failure-cause'
import {
  LEGACY_PTY_ALLOCATION_HINT,
  PTY_ALLOCATION_HINT,
  TERMINAL_PROCESS_LIMIT_HINT
} from './terminal-spawn-error-copy'
import { TerminalHostCapError } from './terminal-host-cap-refusal'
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

  it('reads host hints only where hosts put them: prepended, or after a spawn wrapper', () => {
    expect(causeOf(new Error(`${PTY_ALLOCATION_HINT}\nposix_openpt failed: EAGAIN`))).toEqual({
      kind: 'pty_allocation_limit'
    })
    expect(
      causeOf(
        new Error(
          `Failed to spawn shell "/bin/zsh": ${TERMINAL_PROCESS_LIMIT_HINT}\nposix_spawn failed (errno 35). If this persists, please file an issue.`
        )
      )
    ).toEqual({ kind: 'terminal_process_limit' })
    expect(causeOf(new Error(LEGACY_PTY_ALLOCATION_HINT))).toEqual({ kind: 'pty_allocation_limit' })
    expect(causeOf(new Error(`User said ${PTY_ALLOCATION_HINT}`))).toEqual({ kind: 'unknown' })
    expect(causeOf(new Error(`${PTY_ALLOCATION_HINT}\n${TERMINAL_PROCESS_LIMIT_HINT}`))).toEqual({
      kind: 'unknown'
    })
  })

  it('names a held WSL distro only from its code at a boundary or its sentence', () => {
    expect(causeOf(new Error(wslDistroHoldMessage('Ubuntu-24.04', 'stopped')))).toEqual({
      kind: 'wsl_distro_hold',
      distro: 'Ubuntu-24.04',
      state: 'stopped'
    })
    expect(
      causeOf(new Error(`spawn refused: ${wslDistroHoldMessage('Debian', 'unverifiable')}`))
    ).toEqual({
      kind: 'wsl_distro_hold',
      distro: 'Debian',
      state: 'unverifiable'
    })
    expect(causeOf(new Error(`x${wslDistroHoldMessage('Ubuntu', 'stopped')}`))).toEqual({
      kind: 'unknown'
    })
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
        'C:\\Users\\u\\ws\\x'
      )
    ).toBe('x failed; x too')
    const metaPath = '/tmp/[a](b)+.$'
    expect(sanitizeCreateWarningDetail(`cd ${metaPath} failed; /tmp/a b+.$ kept`, metaPath)).toBe(
      'cd [a](b)+.$ failed; /tmp/a b+.$ kept'
    )
    expect(sanitizeCreateWarningDetail('agent_session_operation_unknown', worktreePath)).toBe('')
    const bounded = Array.from(sanitizeCreateWarningDetail('z'.repeat(2000), worktreePath))
    expect(bounded).toHaveLength(1024)
    expect(bounded.at(-1)).toBe('…')
  })
})
