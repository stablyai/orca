// Pure resolution and UI state helpers for a bot's "Your MCP servers" setting vs the host-wide
// "Use in all bots" default.

/** Where a bot's effective "Your MCP servers" value comes from. */
export type BotHostMcpSource = 'bot' | 'hostDefault' | 'default'

export type ResolvedBotHostMcpSetting = {
  enabled: boolean
  source: BotHostMcpSource
}

/**
 * Resolves whether a bot gets its host's MCP servers: an explicit per-bot boolean always wins;
 * an unset (`undefined`) bot inherits the host's "Use in all bots" default (off when unset).
 */
export function resolveBotHostMcpSetting(
  botOverride: boolean | undefined,
  hostDefault: boolean | undefined
): ResolvedBotHostMcpSetting {
  if (typeof botOverride === 'boolean') {
    return { enabled: botOverride, source: 'bot' }
  }
  if (hostDefault === true) {
    return { enabled: true, source: 'hostDefault' }
  }
  return { enabled: false, source: 'default' }
}

export type BotHostMcpStatusKind = 'on-for-all-bots' | 'on-for-bot' | 'off-for-bot' | null

export type BotHostMcpUiState = {
  checked: boolean
  source: BotHostMcpSource
  inheritedFromHostDefault: boolean
  statusKind: BotHostMcpStatusKind
  canResetToDefault: boolean
}

/**
 * Presentation state for a bot's "Your MCP servers" switch on Bot settings > Tools.
 * When `source` is absent (an older host), stays quiet and hides reset controls.
 */
export function resolveBotHostMcpUiState(
  enabled: boolean,
  source: BotHostMcpSource | undefined
): BotHostMcpUiState {
  if (source === undefined) {
    return {
      checked: enabled,
      source: enabled ? 'bot' : 'default',
      inheritedFromHostDefault: false,
      statusKind: null,
      canResetToDefault: false
    }
  }
  if (source === 'hostDefault') {
    return {
      checked: enabled,
      source,
      inheritedFromHostDefault: enabled,
      statusKind: enabled ? 'on-for-all-bots' : null,
      canResetToDefault: false
    }
  }
  if (source === 'bot') {
    return {
      checked: enabled,
      source,
      inheritedFromHostDefault: false,
      statusKind: enabled ? 'on-for-bot' : 'off-for-bot',
      canResetToDefault: true
    }
  }
  return {
    checked: enabled,
    source,
    inheritedFromHostDefault: false,
    statusKind: null,
    canResetToDefault: false
  }
}

export type BotHostMcpAction = { kind: 'toggle'; next: boolean } | { kind: 'reset' }

/** Value sent to `bots.tools.setHostMcpServers`: explicit boolean on toggle, `null` to inherit default. */
export function nextBotHostMcpOverride(action: BotHostMcpAction): boolean | null {
  return action.kind === 'reset' ? null : action.next
}

export type HostMcpDefaultSwitchState = {
  hostId: string
  /** In-flight requested value while saving, or null once settled. */
  saving: boolean | null
  /** Last value acknowledged by the host, kept until the host list prop catches up. */
  acknowledged: boolean | null
}

/**
 * Resolves the displayed checked/disabled state for the host-wide "Use in all bots" switch so
 * resolving the RPC before the async list refresh completes never flickers back to the stale prop.
 */
export function resolveHostMcpDefaultSwitch(
  state: HostMcpDefaultSwitchState | null,
  hostId: string,
  enabled: boolean
): { checked: boolean; disabled: boolean } {
  const scoped = state?.hostId === hostId ? state : null
  if (!scoped) {
    return { checked: enabled, disabled: false }
  }
  if (scoped.saving !== null) {
    return { checked: scoped.saving, disabled: true }
  }
  return { checked: scoped.acknowledged ?? enabled, disabled: false }
}
