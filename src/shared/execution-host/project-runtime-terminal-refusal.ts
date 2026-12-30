import type { ProjectExecutionRuntimeRepair } from './project-execution-runtime'

const TERMINAL_REFUSAL_PREFIX = 'Project runtime requires repair before terminal spawn: '

type RepairSource = ProjectExecutionRuntimeRepair['source']

// Older hosts sent the bare code, then the quoted distro alone; the end boundary keeps `-v2` out.
const MISSING_DISTRO_REFUSAL = new RegExp(
  `${TERMINAL_REFUSAL_PREFIX}wsl-distro-missing(?: "([^"\\r\\n]+)"(?: (project-override|global-default))?)?(?![\\w-])`
)

/** The English refusal a terminal spawn throws; a missing distro carries its name and source for the pane's copy. */
export function terminalSpawnRepairRefusal(repair: ProjectExecutionRuntimeRepair): string {
  const distro = repair.preferredRuntime.distro
  const detail =
    repair.reason === 'wsl-distro-missing' && distro ? ` "${distro}" ${repair.source}` : ''
  return `${TERMINAL_REFUSAL_PREFIX}${repair.reason}${detail}`
}

export type MissingWslDistroTerminalRefusal = {
  distro: string | null
  source: RepairSource | null
}

/** A terminal refused because its project's WSL distro is not installed, with what the host named. */
export function findMissingWslDistroTerminalRefusal(
  text: string
): MissingWslDistroTerminalRefusal | null {
  const match = MISSING_DISTRO_REFUSAL.exec(text)
  if (!match) {
    return null
  }
  return { distro: match[1] ?? null, source: repairSource(match[2]) }
}

function repairSource(value: string | undefined): RepairSource | null {
  return value === 'project-override' || value === 'global-default' ? value : null
}
