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
  source: BotHostMcpSource | undefined,
  hostDefault?: boolean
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
    if (!enabled) {
      return {
        checked: false,
        source,
        inheritedFromHostDefault: false,
        statusKind: 'off-for-bot',
        canResetToDefault: true
      }
    }
    if (hostDefault === true) {
      return {
        checked: true,
        source,
        inheritedFromHostDefault: false,
        statusKind: 'on-for-bot',
        canResetToDefault: true
      }
    }
    return {
      checked: true,
      source,
      inheritedFromHostDefault: false,
      statusKind: null,
      canResetToDefault: false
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
