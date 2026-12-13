import type { AgentCliUpdateCheckResult } from '../agent-launch/installation/agent-cli-update'
export type AgentCliUpdateMode = 'off' | 'remind' | 'auto'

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

export function agentCliConsent(mode: AgentCliUpdateMode) {
  return {
    ...agentCliUpdateSettingsForMode(mode),
    ...(mode === 'auto' ? { agentCliAutoUpdateScope: 'connected' as const } : {})
  }
}

export type AgentCliAutoUpdateState = { agent: 'claude' } & (
  | { status: 'idle' }
  | { status: 'running' | 'succeeded'; targetVersion: string }
  | { status: 'failed'; targetVersion: string; detail: string }
)

export type CliBatchHost = {
  environmentId: string
  runtimeId: string
  pairingRevision: number
  connectionGeneration: number
}
export type CliBatchRow = CliBatchHost & {
  requestId?: string
  targetVersion?: string
  outcome: 'reminder' | 'deferred' | 'pending' | 'failed' | 'succeeded' | 'skipped'
}
export type CliBatchAnswer = CliBatchRow & {
  offers?: AgentCliUpdateCheckResult
}
