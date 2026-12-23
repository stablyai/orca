const DAY_MS = 24 * 60 * 60 * 1000

export const DELETE_IDLE_ORCA_CHATS_NEVER = 0
export const DELETE_IDLE_ORCA_CHATS_DAY_CHOICES: readonly number[] = [
  DELETE_IDLE_ORCA_CHATS_NEVER,
  7,
  14,
  30,
  60,
  90
]

/** What workspace cleanup deletes once a workspace's folder is gone, plus opt-in idle Orca chat retention. Absent means off for each. */
export type WorkspaceChatHistorySettings = {
  /** Orca's own chats; seeded on only for new profiles, so existing users keep their choice. */
  deleteOrcaChatsWithWorkspace?: boolean
  /** Claude Code and Codex transcripts. */
  deleteAgentTranscriptsWithWorkspace?: boolean
  /** The older combined switch, which older builds and hosts read: kept true only while both are on. */
  deleteChatHistoryWithWorkspace?: boolean
  /** Days a closed Orca chat stays idle in a live workspace before Orca deletes it; 0 never deletes it. */
  deleteIdleOrcaChatsAfterDays?: number
}

/** Saved retention days, or 0 (never) when absent or unusable; persisted settings are untrusted. */
export function deleteIdleOrcaChatsAfterDays(
  settings: { readonly deleteIdleOrcaChatsAfterDays?: unknown } | null | undefined
): number {
  const days = settings?.deleteIdleOrcaChatsAfterDays
  return typeof days === 'number' && Number.isInteger(days) && days > 0
    ? days
    : DELETE_IDLE_ORCA_CHATS_NEVER
}

/** Idle window before Orca deletes a closed native chat in a live workspace; null never deletes it. */
export function deleteIdleOrcaChatsAfterMs(
  settings: { readonly deleteIdleOrcaChatsAfterDays?: unknown } | null | undefined
): number | null {
  const days = deleteIdleOrcaChatsAfterDays(settings)
  return days === DELETE_IDLE_ORCA_CHATS_NEVER ? null : days * DAY_MS
}

/**
 * The writes one settings update implies: an older client's combined switch sets both parts, and
 * the combined switch always mirrors "both on", so an older build never deletes what one part keeps.
 * A write naming both parts and their mirror (a whole-settings write) keeps the parts as given.
 */
export function chatHistoryDeletionUpdates(
  current: WorkspaceChatHistorySettings,
  updates: WorkspaceChatHistorySettings
): WorkspaceChatHistorySettings {
  const names = (key: keyof WorkspaceChatHistorySettings): boolean => key in updates
  if (
    !names('deleteChatHistoryWithWorkspace') &&
    !names('deleteOrcaChatsWithWorkspace') &&
    !names('deleteAgentTranscriptsWithWorkspace')
  ) {
    return {}
  }
  const mirrored =
    names('deleteOrcaChatsWithWorkspace') &&
    names('deleteAgentTranscriptsWithWorkspace') &&
    (updates.deleteChatHistoryWithWorkspace === true) ===
      (updates.deleteOrcaChatsWithWorkspace === true &&
        updates.deleteAgentTranscriptsWithWorkspace === true)
  // Otherwise a combined value is an older client's toggle, even beside parts it echoed back stale.
  const legacy = names('deleteChatHistoryWithWorkspace') && !mirrored
  const both = legacy ? updates.deleteChatHistoryWithWorkspace === true : undefined
  const orca =
    both ?? (updates.deleteOrcaChatsWithWorkspace ?? current.deleteOrcaChatsWithWorkspace) === true
  const transcripts =
    both ??
    (updates.deleteAgentTranscriptsWithWorkspace ?? current.deleteAgentTranscriptsWithWorkspace) ===
      true
  return {
    deleteOrcaChatsWithWorkspace: orca,
    deleteAgentTranscriptsWithWorkspace: transcripts,
    deleteChatHistoryWithWorkspace: orca && transcripts
  }
}
