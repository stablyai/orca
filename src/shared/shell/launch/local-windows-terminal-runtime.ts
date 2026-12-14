import type { ProjectExecutionRuntimeResolution } from '../../execution-host/project-execution-runtime'
import { terminalSpawnRepairRefusal } from '../../execution-host/project-runtime-terminal-refusal'
import type { GlobalSettings } from '../../settings/global-settings-types'

type LocalWindowsTerminalRuntimeSettings =
  | Partial<
      Pick<
        GlobalSettings,
        'terminalWindowsShell' | 'terminalWindowsWslDistro' | 'terminalWindowsUseCustomShell'
      >
    >
  | undefined

export type LocalWindowsTerminalRuntimeOptions = {
  shellOverride: string | undefined
  terminalWindowsWslDistro: string | null
}

export function isWslShellName(shellPath: string | undefined): boolean {
  const shellName = shellPath?.trim().replaceAll('\\', '/').split('/').pop()?.toLowerCase()
  return shellName === 'wsl.exe' || shellName === 'wsl'
}

/** What a Windows-host spawn falls back to when neither the tab nor the setting names a Windows shell. */
export const WINDOWS_HOST_LAST_RESORT_SHELL = 'powershell.exe'

export function resolveConfiguredWindowsShell(
  settings: LocalWindowsTerminalRuntimeSettings
): string | undefined {
  const savedShell = settings?.terminalWindowsShell
  // Legacy WSL defaults predate project runtime selection.
  return settings?.terminalWindowsUseCustomShell && isWslShellName(savedShell)
    ? WINDOWS_HOST_LAST_RESORT_SHELL
    : savedShell
}

/** A Windows-host runtime's shell: the tab's, else the setting's, skipping WSL choices it can't run. */
export function getHostShellForProjectRuntime(
  requestedShell: string | undefined,
  settingsShell: string | undefined
): string {
  for (const candidate of [requestedShell, settingsShell]) {
    if (candidate?.trim() && !isWslShellName(candidate)) {
      return candidate
    }
  }
  return WINDOWS_HOST_LAST_RESORT_SHELL
}

export function resolveLocalWindowsTerminalRuntimeOptions(args: {
  requestedShellOverride: string | undefined
  settings: LocalWindowsTerminalRuntimeSettings
  projectRuntime: ProjectExecutionRuntimeResolution | undefined
  /** OpenSSH login shell; outranks only the shipped `powershell.exe` default, as on the relay. */
  sshLoginShell?: string
}): LocalWindowsTerminalRuntimeOptions {
  const configuredShell = resolveConfiguredWindowsShell(args.settings)
  const settingsShell =
    args.sshLoginShell && (!configuredShell || configuredShell === 'powershell.exe')
      ? args.sshLoginShell
      : configuredShell
  const settingsWslDistro = args.settings?.terminalWindowsWslDistro ?? null
  const projectRuntime = args.projectRuntime
  if (!projectRuntime) {
    return {
      shellOverride: args.requestedShellOverride ?? settingsShell,
      terminalWindowsWslDistro: settingsWslDistro
    }
  }

  if (projectRuntime.status === 'repair-required') {
    throw new Error(terminalSpawnRepairRefusal(projectRuntime.repair))
  }

  if (projectRuntime.runtime.kind === 'wsl') {
    return {
      shellOverride: 'wsl.exe',
      terminalWindowsWslDistro: projectRuntime.runtime.distro
    }
  }

  return {
    shellOverride: getHostShellForProjectRuntime(args.requestedShellOverride, settingsShell),
    terminalWindowsWslDistro: null
  }
}

export function resolveLocalWindowsTerminalShellOverrideForTab(args: {
  explicitShellOverride: string | undefined
  defaultWindowsShell: string | undefined
  isWslWorktree: boolean
  projectRuntime: ProjectExecutionRuntimeResolution | undefined
}): string | undefined {
  if (args.projectRuntime?.status === 'repair-required') {
    // Repair-required WSL still owns the runtime; advertise it rather than host metadata.
    return 'wsl.exe'
  }

  if (args.projectRuntime) {
    return resolveLocalWindowsTerminalRuntimeOptions({
      requestedShellOverride: args.explicitShellOverride,
      settings: {
        terminalWindowsShell: args.defaultWindowsShell,
        terminalWindowsWslDistro: null
      },
      projectRuntime: args.projectRuntime
    }).shellOverride
  }

  if (args.explicitShellOverride !== undefined) {
    return args.explicitShellOverride
  }
  if (args.isWslWorktree) {
    return 'wsl.exe'
  }
  return args.defaultWindowsShell
}
