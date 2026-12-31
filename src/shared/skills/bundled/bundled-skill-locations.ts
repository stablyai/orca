import type { BundledSkillLeaveReason, BundledSkillOp } from './bundled-skill-plan'
import { isBundledSkillLeaveReason } from './bundled-skill-plan'
import { SKILL_INSTALL_PROVIDERS } from '../installation/skill-install-providers'

export type BundledSkillLocationState =
  | 'update'
  | 'repair'
  | 'install'
  | 'link'
  | 'replace'
  | 'keep'
  | 'keep-link'
  | 'leave'
  | 'unknown'

export type BundledSkillLocation = {
  path: string
  /** `path` with the planned host's home shown as `~`. */
  displayPath: string
  /** `shared` is the `.agents/skills` folder; otherwise the agents that read this folder. */
  place: { kind: 'shared' } | { kind: 'agents'; names: string[] }
  state: BundledSkillLocationState
  reason: BundledSkillLeaveReason | null
  /** Replace/--force may back up this location and install Orca’s copy. */
  replaceable: boolean
  manualRestore?: true
  /** What the host saw at `path`; Replace moves this whole object, so copy may only promise what it holds. */
  observedKind: BundledSkillOp['observed']['kind']
}

const OP_STATE: Readonly<Record<string, BundledSkillLocationState>> = {
  update: 'update',
  restore: 'repair',
  write: 'install',
  copy: 'install',
  link: 'link',
  replace: 'replace',
  leave: 'leave'
}

function isWindowsHome(homeDirectory: string): boolean {
  return /^[a-z]:[\\/]|^\\\\/iu.test(homeDirectory)
}

/** A backslash is legal in POSIX folder names; `//server/share` is UNC, but three or more slashes are a POSIX root. */
function acceptsBackslashSeparator(homeDirectory: string): boolean {
  return /^(?:[a-z]:[\\/]|\\|\/\/(?!\/))/iu.test(homeDirectory)
}

function trimHomeSeparators(homeDirectory: string): string {
  return homeDirectory.replace(acceptsBackslashSeparator(homeDirectory) ? /[\\/]+$/u : /\/+$/u, '')
}

/** Windows homes compare case-insensitively and may use either separator. */
export function collapseHomePath(path: string, homeDirectory: string): string {
  const windows = isWindowsHome(homeDirectory)
  const fold = (value: string) => (windows ? value.replace(/\//gu, '\\').toLowerCase() : value)
  const home = trimHomeSeparators(homeDirectory)
  const head = fold(path.slice(0, home.length))
  const separator = path.charAt(home.length)
  const isSeparator =
    separator === '/' || (separator === '\\' && acceptsBackslashSeparator(homeDirectory))
  if (home && head === fold(home) && isSeparator) {
    return `~${path.slice(home.length)}`
  }
  return path
}

/** The host-side folder where Replace and the executor move old copies, in the home's own separator. */
export function skillBackupDirectory(homeDirectory: string): string {
  const separator = isWindowsHome(homeDirectory) ? '\\' : '/'
  return [trimHomeSeparators(homeDirectory), '.agents', '.orca-skill-backups'].join(separator)
}

function agentNames(agents: readonly string[]): string[] {
  return agents.flatMap((agent) => {
    const name = SKILL_INSTALL_PROVIDERS.find((provider) => provider.id === agent)?.displayName
    return name ? [name] : []
  })
}

export function bundledSkillLocation(
  op: BundledSkillOp,
  homeDirectory: string
): BundledSkillLocation {
  const state =
    op.kind === 'keep'
      ? op.observed.kind === 'link'
        ? 'keep-link'
        : 'keep'
      : (OP_STATE[op.kind] ?? 'unknown')
  return {
    path: op.path,
    displayPath: collapseHomePath(op.path, homeDirectory),
    place:
      op.role === 'shared' ? { kind: 'shared' } : { kind: 'agents', names: agentNames(op.agents) },
    state,
    reason: op.reason && isBundledSkillLeaveReason(op.reason) ? op.reason : null,
    replaceable: (op.kind === 'leave' && op.replaceable === true) || op.kind === 'replace',
    manualRestore: op.manualRestore,
    observedKind: op.observed.kind
  }
}
