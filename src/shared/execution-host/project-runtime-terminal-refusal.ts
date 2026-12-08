import type { ProjectExecutionRuntimeRepair } from './project-execution-runtime'

const TERMINAL_REFUSAL_PREFIX = 'Project runtime requires repair before terminal spawn: '

// Hosts before the quoted distro sent the bare code, so the name is optional.
const MISSING_DISTRO_REFUSAL = new RegExp(
  `${TERMINAL_REFUSAL_PREFIX}wsl-distro-missing(?: "([^"\\r\\n]+)")?`
)

/** The English refusal a terminal spawn throws; a missing distro carries its name for the pane's copy. */
export function terminalSpawnRepairRefusal(repair: ProjectExecutionRuntimeRepair): string {
  const distro = repair.preferredRuntime.distro
  const named = repair.reason === 'wsl-distro-missing' && distro ? ` "${distro}"` : ''
  return `${TERMINAL_REFUSAL_PREFIX}${repair.reason}${named}`
}

/** A terminal refused because its project's WSL distro is not installed, with the distro when the host named it. */
export function findMissingWslDistroTerminalRefusal(
  text: string
): { distro: string | null } | null {
  const match = MISSING_DISTRO_REFUSAL.exec(text)
  return match ? { distro: match[1] ?? null } : null
}
