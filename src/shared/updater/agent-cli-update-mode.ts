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
        auth.cloud.lastAgentCliLock &&
        auth.cloud.lastAgentCliLock.mode !== 'not_governed')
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

export function resolveAgentCliUpdateMode(
  settings?: {
    checkAgentCliUpdates?: boolean
    agentCliUpdateMode?: unknown
  } | null
): AgentCliUpdateMode {
  if (settings?.checkAgentCliUpdates === false) {
    return 'off'
  }
  // Older builds only write the switch. Turning it back on grants reminders.
  if (settings?.agentCliUpdateMode === 'off' && settings.checkAgentCliUpdates !== true) {
    return 'off'
  }
  return settings?.agentCliUpdateMode === 'auto' ? 'auto' : 'remind'
}

export function agentCliUpdateSettingsForMode(mode: AgentCliUpdateMode) {
  return { agentCliUpdateMode: mode, checkAgentCliUpdates: mode !== 'off' }
}

export type AgentCliAutoUpdateState = { agent: 'claude' } & (
  | { status: 'idle' }
  | { status: 'running' | 'succeeded'; targetVersion: string }
  | { status: 'failed'; targetVersion: string; detail: string }
)
