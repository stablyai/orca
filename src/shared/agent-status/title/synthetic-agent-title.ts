import type { AgentStatusState, AgentType } from '../contracts/agent-status-types'
import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'
import { getPiCompatibleSyntheticAgentStatus } from './providers/pi-compatible-synthetic-title'

export type SyntheticAgentTitleProfile = {
  workingLabel: string
  permissionLabel: string
  idleLabel: string
  titleIdentityGroup?: string
  synthesizeTerminalTitle?: boolean
  synthesizeWorkingTitle?: boolean
}

export const SYNTHETIC_AGENT_TITLE_AGENTS = [
  'codex',
  'cursor',
  'opencode',
  'pi',
  'omp',
  'droid',
  'hermes',
  'devin',
  'zcode',
  'bob'
] as const satisfies readonly TuiAgent[]

export const SYNTHETIC_AGENT_TITLE_PROFILES: Record<string, SyntheticAgentTitleProfile> = {
  codex: {
    workingLabel: 'Codex',
    permissionLabel: 'Codex - action required',
    idleLabel: 'Codex ready',
    // Keep native Codex working/spinner titles; synthesize terminal states when its final OSC frame is missing.
    synthesizeWorkingTitle: false
  },
  cursor: {
    workingLabel: 'Cursor Agent',
    permissionLabel: 'Cursor - action required',
    idleLabel: 'Cursor ready',
    // cursor-agent paints its own chat-name title through a turn; reasserting ours makes the tab flicker.
    synthesizeWorkingTitle: false
  },
  opencode: {
    workingLabel: 'OpenCode',
    permissionLabel: 'OpenCode - action required',
    idleLabel: 'OpenCode ready',
    // Preserve OpenCode’s own semantic session titles.
    synthesizeTerminalTitle: false
  },
  pi: {
    workingLabel: 'Pi',
    permissionLabel: 'Pi - action required',
    idleLabel: 'Pi ready',
    titleIdentityGroup: 'pi-compatible',
    // Pi and Orca's titlebar extension own session titles, including idle and permission states.
    synthesizeTerminalTitle: false
  },
  omp: {
    workingLabel: 'OMP',
    permissionLabel: 'OMP - action required',
    idleLabel: 'OMP ready',
    titleIdentityGroup: 'pi-compatible',
    // OMP and Orca’s titlebar extension (src/main/pi/managed-extensions/titlebar-extension-source.ts) title the session; synthesis would erase its name.
    synthesizeTerminalTitle: false
  },
  droid: {
    workingLabel: 'Droid',
    permissionLabel: 'Droid - action required',
    idleLabel: 'Droid ready'
  },
  hermes: {
    workingLabel: 'Hermes',
    permissionLabel: 'Hermes - action required',
    idleLabel: 'Hermes ready'
  },
  // Why: Bob paints no OSC title and has no hook for a pending approval, so its permission row is
  // the only thing that can light up the pane — this profile is what turns that row into the
  // "action required" title and the BEL that drives the notification.
  bob: {
    workingLabel: 'IBM Bob',
    permissionLabel: 'IBM Bob - action required',
    idleLabel: 'IBM Bob ready'
  },
  devin: {
    workingLabel: 'Devin',
    permissionLabel: 'Devin - action required',
    idleLabel: 'Devin ready'
  },
  zcode: {
    workingLabel: 'ZCode',
    permissionLabel: 'ZCode - action required',
    idleLabel: 'ZCode ready',
    // Captured zcode-composer-ready.txt has no OSC 0/1/2; synthesize every state for tui-idle detection.
    // Its endlessly repainting ASCII banner also prevents quiescence detection.
    synthesizeWorkingTitle: true
  }
}

const SYNTHETIC_PERMISSION_TITLES: ReadonlySet<string> = new Set(
  Object.values(SYNTHETIC_AGENT_TITLE_PROFILES)
    .filter((profile) => profile.synthesizeTerminalTitle !== false)
    .map((profile) => profile.permissionLabel.toLowerCase())
)

export function isSyntheticAgentPermissionTitle(title: string): boolean {
  // Older hosts still write `OMP - action required`, which OMP's own π titles never match.
  return (
    SYNTHETIC_PERMISSION_TITLES.has(title.trim().toLowerCase()) ||
    getPiCompatibleSyntheticAgentStatus(title) === 'permission'
  )
}

export function getSyntheticAgentTitleProfile(
  agentType: AgentType | null | undefined
): SyntheticAgentTitleProfile | null {
  if (!agentType) {
    return null
  }
  return SYNTHETIC_AGENT_TITLE_PROFILES[agentType] ?? null
}

export function getSyntheticAgentTerminalTitle(
  agentType: AgentType | null | undefined,
  state: AgentStatusState
): string | null {
  const profile = getSyntheticAgentTitleProfile(agentType)
  if (!profile || profile.synthesizeTerminalTitle === false || state === 'working') {
    return null
  }
  return state === 'blocked' || state === 'waiting' ? profile.permissionLabel : profile.idleLabel
}

export function shouldDriveSyntheticAgentTitleFromHook(
  agentType: AgentType | null | undefined,
  state: AgentStatusState
): boolean {
  const profile = getSyntheticAgentTitleProfile(agentType)
  if (!profile || profile.synthesizeTerminalTitle === false) {
    return false
  }
  return state !== 'working' || profile.synthesizeWorkingTitle !== false
}
