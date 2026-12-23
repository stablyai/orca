import { describe, expect, it } from 'vitest'
import { buildAgentStartupPlan } from '../../agent-launch/startup/tui-agent-startup'
import {
  resolveAvailableWindowsTerminalShell,
  resolveHostAgentStartupShell,
  resolveLocalWindowsAgentStartupShell,
  WINDOWS_GIT_BASH_SHELL
} from './windows-terminal-shell'

describe('Windows missing Git Bash startup shell fallback', () => {
  it('uses PowerShell quoting when saved git-bash is unavailable on Windows', () => {
    expect(resolveAvailableWindowsTerminalShell(WINDOWS_GIT_BASH_SHELL, false)).toBe(
      'powershell.exe'
    )
    expect(resolveAvailableWindowsTerminalShell('Git-Bash', false)).toBe('powershell.exe')
    expect(resolveAvailableWindowsTerminalShell(WINDOWS_GIT_BASH_SHELL, true)).toBe(
      WINDOWS_GIT_BASH_SHELL
    )
    expect(resolveAvailableWindowsTerminalShell(WINDOWS_GIT_BASH_SHELL, undefined)).toBe(
      WINDOWS_GIT_BASH_SHELL
    )

    const shell = resolveLocalWindowsAgentStartupShell({
      platform: 'win32',
      isRemote: false,
      terminalWindowsShell: WINDOWS_GIT_BASH_SHELL,
      gitBashAvailable: false
    })
    expect(shell).toBe('powershell')

    const plan = buildAgentStartupPlan({
      agent: 'claude',
      prompt: "fix C:\\repo\\app's bug",
      cmdOverrides: {},
      platform: 'win32',
      shell
    })
    expect(plan?.launchCommand).toBe("claude '--' 'fix C:\\repo\\app''s bug'")
  })

  it('keeps POSIX quoting when Git Bash is installed or availability is unreported by an older host', () => {
    expect(
      resolveHostAgentStartupShell({
        platform: 'win32',
        isRemote: true,
        hostTerminalWindowsShell: WINDOWS_GIT_BASH_SHELL,
        gitBashAvailable: false
      })
    ).toBe('powershell')
    expect(
      resolveHostAgentStartupShell({
        platform: 'win32',
        isRemote: true,
        hostTerminalWindowsShell: WINDOWS_GIT_BASH_SHELL,
        gitBashAvailable: true
      })
    ).toBe('posix')
    expect(
      resolveHostAgentStartupShell({
        platform: 'win32',
        isRemote: true,
        hostTerminalWindowsShell: WINDOWS_GIT_BASH_SHELL
      })
    ).toBe('posix')
  })
})
