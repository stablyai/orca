import { describe, expect, it } from 'vitest'
import { readShellApprovalDetail } from './agent-session-approval-shell-detail'

describe('readShellApprovalDetail', () => {
  it('reads Codex exec_command cmd inputs and keeps remaining fields in otherArguments', () => {
    const detail = JSON.stringify({
      cmd: '  npm test -- --run  ',
      workdir: '/repo/app',
      dangerouslyDisableSandbox: true,
      description: 'Run unit tests'
    })

    expect(readShellApprovalDetail(detail, 'exec_command', 'Run unit tests')).toEqual({
      command: 'npm test -- --run',
      otherArguments: JSON.stringify({
        dangerouslyDisableSandbox: true,
        workdir: '/repo/app'
      })
    })
  })

  it('returns null otherArguments when exec_command only carries cmd', () => {
    const detail = JSON.stringify({ cmd: 'git status' })
    expect(readShellApprovalDetail(detail, 'exec_command', undefined)).toEqual({
      command: 'git status',
      otherArguments: null
    })
  })

  it('prefers command over cmd when both are present', () => {
    const detail = JSON.stringify({ command: 'ls -la', cmd: 'ignored' })
    expect(readShellApprovalDetail(detail, 'Bash', undefined)).toEqual({
      command: 'ls -la',
      otherArguments: JSON.stringify({ cmd: 'ignored' })
    })
  })
})
