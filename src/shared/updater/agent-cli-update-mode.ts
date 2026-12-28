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

/** 'on' once an unset mode means auto-update; until then, when a new user's quiet first day ends. */
export type AgentCliAutoUpdateDefault = 'on' | { installedVersion: string; startsAt: number }

type AgentCliModeSettings = {
  checkAgentCliUpdates?: boolean
  agentCliUpdateMode?: unknown
  agentCliAutoUpdateDefault?: unknown
}

export const AGENT_CLI_AUTO_UPDATE_FIRST_DAY_MS = 24 * 60 * 60 * 1000

/** Auto-update applies only by default: the user has not chosen a mode, here or in an older build. */
export function isAgentCliAutoUpdateByDefault(settings?: AgentCliModeSettings | null): boolean {
  return (
    settings?.agentCliAutoUpdateDefault === 'on' &&
    settings.agentCliUpdateMode === undefined &&
    settings.checkAgentCliUpdates !== false
  )
}

/** The unfinished first day of a new user who has not chosen a mode. */
export function pendingAgentCliAutoUpdateDefault(settings?: AgentCliModeSettings | null) {
  const value = settings?.agentCliAutoUpdateDefault
  return settings?.agentCliUpdateMode === undefined &&
    settings?.checkAgentCliUpdates !== false &&
    typeof value === 'object' &&
    value !== null &&
    'installedVersion' in value &&
    typeof value.installedVersion === 'string' &&
    'startsAt' in value &&
    typeof value.startsAt === 'number' &&
    Number.isFinite(value.startsAt)
    ? { installedVersion: value.installedVersion, startsAt: value.startsAt }
    : undefined
}

/** The value to save next, or undefined to leave it. Open onboarding marks a new user. */
export function nextAgentCliAutoUpdateDefault(
  settings: AgentCliModeSettings,
  onboardingOpen: boolean,
  installedVersion: string,
  now: number
): AgentCliAutoUpdateDefault | undefined {
  if (
    settings.agentCliAutoUpdateDefault === 'on' ||
    settings.agentCliUpdateMode !== undefined ||
    settings.checkAgentCliUpdates === false
  ) {
    return undefined
  }
  const pending = pendingAgentCliAutoUpdateDefault(settings)
  const latestStart = now + AGENT_CLI_AUTO_UPDATE_FIRST_DAY_MS
  if (onboardingOpen) {
    return pending ? undefined : { installedVersion, startsAt: latestStart }
  }
  if (!pending || pending.installedVersion !== installedVersion || now >= pending.startsAt) {
    return 'on'
  }
  // A clock set back must not stretch the wait past a day.
  return pending.startsAt > latestStart ? { ...pending, startsAt: latestStart } : undefined
}

export function resolveAgentCliUpdateMode(
  settings?: AgentCliModeSettings | null
): AgentCliUpdateMode {
  if (settings?.checkAgentCliUpdates === false) {
    return 'off'
  }
  // Older builds only write the switch. Turning it back on grants reminders.
  if (settings?.agentCliUpdateMode === 'off' && settings.checkAgentCliUpdates !== true) {
    return 'off'
  }
  return settings?.agentCliUpdateMode === 'auto' || isAgentCliAutoUpdateByDefault(settings)
    ? 'auto'
    : 'remind'
}

export function agentCliUpdateSettingsForMode(mode: AgentCliUpdateMode) {
  return { agentCliUpdateMode: mode, checkAgentCliUpdates: mode !== 'off' }
}

export type AgentCliAutoUpdateState = { agent: 'claude' | 'codex' | 'opencode2' } & (
  | { status: 'idle' }
  /** `version` is the one read after it succeeded. */
  | { status: 'running' | 'succeeded'; targetVersion: string; version?: string }
  | { status: 'failed'; targetVersion: string; detail: string }
)
