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

export type AgentCliAutoUpdateState = { agent: 'claude' } & (
  | { status: 'idle' }
  | { status: 'running' | 'succeeded'; targetVersion: string }
  | { status: 'failed'; targetVersion: string; detail: string }
)
