export type SharedCodexServersSettings = {
  /** Experimental: Codex chats share a few capped app-servers instead of one each. */
  experimentalSharedCodexServers?: boolean
  experimentalSharedCodexServersUserSet?: true
}

export function resolveSharedCodexServersPreference(
  settings: SharedCodexServersSettings,
  rolloutDefault: boolean
): boolean {
  const enabled = settings.experimentalSharedCodexServers
  // Older profiles saved false even when the switch was never touched.
  if (
    enabled === true ||
    (enabled === false && settings.experimentalSharedCodexServersUserSet === true)
  ) {
    return enabled
  }
  return rolloutDefault
}
