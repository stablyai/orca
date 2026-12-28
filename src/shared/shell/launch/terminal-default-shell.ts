/** Stored form of the Terminal shell setting; launches read it raw, so it must never carry padding. '' = system shell. */
export function normalizeTerminalDefaultShell(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function isWindowsCustomShellPath(path: string): boolean {
  return (
    /^[a-z]:[\\/][^<>:"|?*]+\.exe$/i.test(path) &&
    !/[\\/]wsl\.exe$/i.test(path) &&
    Array.from(path).every((character) => character >= ' ')
  )
}

export type WindowsCustomShellOptions = {
  shellOverride?: string
  terminalShellArgs?: string[]
  command?: string
  launchAgent?: string
}

export function isWindowsCustomShellLaunch(
  options: WindowsCustomShellOptions
): options is WindowsCustomShellOptions & { shellOverride: string; terminalShellArgs: string[] } {
  return (
    options.terminalShellArgs !== undefined &&
    options.shellOverride !== undefined &&
    isWindowsCustomShellPath(options.shellOverride) &&
    !options.command &&
    !options.launchAgent
  )
}

export type TerminalShellSettings = {
  /** Windows-only: COMSPEC always points to cmd.exe, so this explicit shell (default 'powershell.exe') overrides it. */
  terminalWindowsShell: string
  /** Pins the WSL distro for terminals/agent scans instead of WSL's current global default. */
  terminalWindowsWslDistro?: string | null
  /** Use terminalDefaultShell for new interactive Windows terminals. */
  terminalWindowsUseCustomShell?: boolean
  /** Optional shell executable for new local terminals. */
  terminalDefaultShell?: string
  /** Optional argv for the configured shell in ordinary interactive panes. */
  terminalDefaultShellArgs?: string[]
}
