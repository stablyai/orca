/**
 * Why Orca closed the hidden page of a panel that asked to stay open (`whenHidden: "keep"`). The
 * page gets no notice, so the reason goes to the plugin's log (`orca plugin logs`) instead.
 */
export const PLUGIN_PANEL_EVICTION_REASONS = [
  'limit',
  'timeout',
  'changed',
  'crashed',
  'unresponsive'
] as const

export type PluginPanelEvictionReason = (typeof PLUGIN_PANEL_EVICTION_REASONS)[number]

export type PluginPanelEvictionNote = {
  pluginKey: string
  panelId: string
  reason: PluginPanelEvictionReason
}

// Why no numbers: the limit and keep time are tuning, not promises the docs make.
const REASON_TEXT: Record<PluginPanelEvictionReason, string> = {
  limit: 'another kept panel was hidden more recently and only a few hidden pages are kept',
  timeout: 'it stayed hidden too long',
  changed: 'its plugin or page changed (reloaded, updated, disabled or failed to load)',
  crashed: 'its page crashed or was closed',
  // Also a panel suspended while shown and then hidden.
  unresponsive: 'it stopped answering pings'
}

export function pluginPanelEvictionLogLevel(reason: PluginPanelEvictionReason): 'info' | 'warn' {
  return reason === 'crashed' || reason === 'unresponsive' ? 'warn' : 'info'
}

export function pluginPanelEvictionLogLine(note: PluginPanelEvictionNote): string {
  return `[panel] ${note.panelId}: hidden page closed because ${REASON_TEXT[note.reason]}; it loads again when shown`
}
