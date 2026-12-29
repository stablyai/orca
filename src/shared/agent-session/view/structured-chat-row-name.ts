/** Share name precedence across surfaces: host user rename, legacy tab alias, host-saved name, host row label. */
export function structuredChatDisplayName(
  customLabel: string | null | undefined,
  conversationName: string | null | undefined,
  fallback: string,
  conversationNameSource?: 'user'
): string {
  const savedName = conversationName?.trim() || ''
  if (conversationNameSource === 'user' && savedName) {
    return savedName
  }
  return customLabel?.trim() || savedName || fallback.trim()
}

/** Unnamed Claude/Codex rows use chat labels; other unnamed agents retain provider titles. */
export function historyRowFallsBackToChatLabel(rowAgent: string): boolean {
  return rowAgent === 'claude' || rowAgent === 'codex'
}
