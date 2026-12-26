import type { AgentStartupShell } from '../../agent-launch/startup/tui-agent-startup-shell'

export const WINDOWS_GIT_BASH_SHELL = 'git-bash'

export const BUILT_IN_WINDOWS_TERMINAL_SHELLS = [
  'powershell.exe',
  'cmd.exe',
  'wsl.exe',
  WINDOWS_GIT_BASH_SHELL
] as const

export type BuiltInWindowsTerminalShell = (typeof BUILT_IN_WINDOWS_TERMINAL_SHELLS)[number]

/** Windows resolves names case-insensitively, so `Git-Bash` selects Git Bash too. */
export function isWindowsGitBashShell(shell: string | null | undefined): boolean {
  return shell?.trim().toLowerCase() === WINDOWS_GIT_BASH_SHELL
}

/** Choose startup quoting from terminalWindowsShell: Git Bash/WSL use POSIX, cmd.exe uses cmd, others use the PowerShell default. */
export function resolveWindowsShellStartupFamily(
  shell: string | null | undefined
): AgentStartupShell {
  const trimmed = shell?.trim()
  if (!trimmed) {
    return 'powershell'
  }
  if (isWindowsGitBashShell(trimmed)) {
    return 'posix'
  }
  const basename = trimmed.replaceAll('\\', '/').split('/').pop()?.toLowerCase() ?? ''
  if (basename === 'cmd.exe' || basename === 'cmd') {
    return 'cmd'
  }
  // WSL/Git Bash need POSIX quoting/cd; extensionless names resolve through PATHEXT too.
  if (
    basename === 'wsl.exe' ||
    basename === 'wsl' ||
    basename === 'bash.exe' ||
    basename === 'bash'
  ) {
    return 'posix'
  }
  return 'powershell'
}

/** When Git Bash is known to be missing, resolve the saved `git-bash` preference to `powershell.exe`, matching PTY spawn fallback. */
export function resolveAvailableWindowsTerminalShell(
  shell: string | null | undefined,
  gitBashAvailable: boolean | undefined
): string | null | undefined {
  if (gitBashAvailable === false && isWindowsGitBashShell(shell)) {
    return 'powershell.exe'
  }
  return shell
}

/** The shell a command typed into a new pane runs in on its host: the tab's override, then that
 *  host's own Windows shell setting, then the platform default (undefined for a remote host). */
export function resolveHostAgentStartupShell(args: {
  platform: NodeJS.Platform | null | undefined
  isRemote: boolean
  tabShellOverride?: string | null
  /** The executing host's setting: this client's for a local host, the reported one for a remote host. */
  hostTerminalWindowsShell?: string | null
  /** When false, a saved/requested `git-bash` shell falls back to PowerShell, matching PTY spawn. */
  gitBashAvailable?: boolean
}): AgentStartupShell | undefined {
  if (args.platform !== 'win32') {
    return undefined
  }
  const rawShell = args.tabShellOverride?.trim() || args.hostTerminalWindowsShell?.trim()
  if (!rawShell) {
    return args.isRemote ? undefined : resolveWindowsShellStartupFamily(undefined)
  }
  const shell = resolveAvailableWindowsTerminalShell(rawShell, args.gitBashAvailable) ?? rawShell
  return resolveWindowsShellStartupFamily(shell)
}

export function resolveLocalWindowsAgentStartupShell(args: {
  platform: NodeJS.Platform | null | undefined
  isRemote: boolean
  terminalWindowsShell?: string | null
  gitBashAvailable?: boolean
}): AgentStartupShell | undefined {
  // Local shell settings cannot describe SSH or paired hosts.
  return resolveHostAgentStartupShell({
    platform: args.platform,
    isRemote: args.isRemote,
    hostTerminalWindowsShell: args.isRemote ? undefined : args.terminalWindowsShell,
    gitBashAvailable: args.isRemote ? undefined : args.gitBashAvailable
  })
}

/** Share accepted Windows shell overrides across RPC validation and relay spawn.
 * Canonical .exe/marker names keep exact-match quoting and Git Bash lookup aligned; pwsh and powershell remain distinct binaries. */
const WINDOWS_SHELL_OVERRIDE_CANONICAL_NAMES: ReadonlyMap<string, string> = new Map([
  ['powershell.exe', 'powershell.exe'],
  ['powershell', 'powershell.exe'],
  ['pwsh.exe', 'pwsh.exe'],
  ['pwsh', 'pwsh.exe'],
  ['cmd.exe', 'cmd.exe'],
  ['cmd', 'cmd.exe'],
  ['wsl.exe', 'wsl.exe'],
  ['wsl', 'wsl.exe'],
  // Both bash spellings already work with local/daemon PTYs; keep relay acceptance aligned.
  ['bash.exe', 'bash.exe'],
  ['bash', 'bash.exe'],
  [WINDOWS_GIT_BASH_SHELL, WINDOWS_GIT_BASH_SHELL]
])

/** Canonical spelling for an accepted override (case-insensitive), or undefined when refused. */
export function canonicalizeWindowsShellOverride(shell: string): string | undefined {
  return WINDOWS_SHELL_OVERRIDE_CANONICAL_NAMES.get(shell.toLowerCase())
}

export function isSupportedWindowsShellOverride(shell: string): boolean {
  return canonicalizeWindowsShellOverride(shell) !== undefined
}

/** Sorted for a stable error message; callers list these when refusing a value. */
export function listSupportedWindowsShellOverrides(): string[] {
  return [...WINDOWS_SHELL_OVERRIDE_CANONICAL_NAMES.keys()].sort()
}
