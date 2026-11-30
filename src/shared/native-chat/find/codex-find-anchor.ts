/** Codex's file keeps its provider ID while the journal keys messages by their place in the turn. */
export function encodeCodexFindAnchor(itemId: string, journalId: string): string {
  return JSON.stringify([itemId, journalId])
}

export function parseCodexFindAnchor(anchor: string): { itemId: string; journalId: string } | null {
  if (!anchor.startsWith('["')) {
    return null
  }
  try {
    const parts: unknown = JSON.parse(anchor)
    if (
      Array.isArray(parts) &&
      parts.length === 2 &&
      typeof parts[0] === 'string' &&
      typeof parts[1] === 'string' &&
      parts[1].startsWith('codex:')
    ) {
      return { itemId: parts[0], journalId: parts[1] }
    }
  } catch {
    // Provider IDs written before turn ordinals need no decoding.
  }
  return null
}
