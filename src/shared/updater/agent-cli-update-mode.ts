import { MAX_CLOCK_ROLLBACK_TOLERANCE_MS } from '../orca-profiles/orca-managed-auth-gate'
import { getGoverningTeamCapabilities } from '../orca-profiles/orca-cloud-team-policy'
import type { OrcaProfileAuthStatus } from '../orca-profiles/orca-profiles'

export type AgentCliUpdateMode = 'off' | 'remind' | 'auto'

export type AgentCliPolicy = AgentCliUpdateMode | 'member' | 'pending'

export function agentCliPolicy(
  auth: Pick<OrcaProfileAuthStatus, 'cloud' | 'capabilities' | 'state'> | null | undefined,
  now = Date.now()
): AgentCliPolicy {
  if (!auth?.cloud) {
    return 'member'
  }
  if (auth.state !== 'connected') {
    const last = auth.cloud.lastAgentCliLock?.mode
    return last === 'member' || last === 'not_governed' ? 'member' : 'pending'
  }
  const caps = getGoverningTeamCapabilities(auth.capabilities)
  if (!caps) {
    if (
      auth.capabilities?.flags?.team_settings ||
      (auth.capabilities?.refreshedAtSource !== 'server' &&
        auth.cloud.lastAgentCliLock?.mode !== 'not_governed')
    ) {
      return 'pending'
    }
    return 'member'
  }
  const mode = caps.teamPolicy?.agentCliUpdateMode
  const receipt = caps.receivedAt
  if (
    !mode ||
    mode === 'unknown' ||
    caps.refreshedAtSource !== 'server' ||
    !receipt ||
    !Number.isFinite(receipt) ||
    receipt <= 0 ||
    now - receipt < -MAX_CLOCK_ROLLBACK_TOLERANCE_MS ||
    now - receipt > 1_800_000
  ) {
    return 'pending'
  }
  return mode
}

export function effectiveAgentCliUpdateMode(
  settings: Parameters<typeof resolveAgentCliUpdateMode>[0],
  policy: AgentCliPolicy
): AgentCliUpdateMode {
  return policy === 'member'
    ? resolveAgentCliUpdateMode(settings)
    : policy === 'pending'
      ? 'off'
      : policy
}

type Preferences = {
  checkAgentCliUpdates?: boolean
  agentCliUpdateMode?: unknown
  agentCliAutoUpdatePromptSeen?: boolean
}

export function resolveAgentCliUpdateMode(settings?: Preferences | null): AgentCliUpdateMode {
  if (settings?.checkAgentCliUpdates === false) {
    return 'off'
  }
  const mode = settings?.agentCliUpdateMode
  if (mode === 'auto' || mode === 'remind' || mode === 'off') {
    return mode
  }
  return settings?.checkAgentCliUpdates === true ? 'remind' : 'off'
}

export function needsAgentCliUpdateChoice(settings?: Preferences | null): boolean {
  return (
    !!settings &&
    settings.agentCliUpdateMode === undefined &&
    settings.checkAgentCliUpdates === undefined &&
    !settings.agentCliAutoUpdatePromptSeen
  )
}

export function shouldCheckAgentCliUpdates(settings: Preferences): boolean {
  return resolveAgentCliUpdateMode(settings) !== 'off' || needsAgentCliUpdateChoice(settings)
}

export function agentCliUpdateSettingsForMode(mode: AgentCliUpdateMode) {
  return { agentCliUpdateMode: mode, checkAgentCliUpdates: mode !== 'off' }
}

export type AgentCliAutoUpdateState = { agent: 'claude' } & (
  | { status: 'idle' }
  | { status: 'running' | 'succeeded'; targetVersion: string }
  | { status: 'failed'; targetVersion: string; detail: string }
)
