// Parsing and active-chat resolution for Antigravity `conversation://<id>` Markdown links.

const CONVERSATION_SCHEME = /^conversation:\/\//i
const CONVERSATION_URI = /^conversation:\/\/([^/?#\s]+)\/?$/i
const SAFE_CONVERSATION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/

/** True for any `conversation://` URL, even when its ID segment is malformed. */
export function isNativeChatConversationScheme(url: string | undefined): boolean {
  return Boolean(url && CONVERSATION_SCHEME.test(url.trim()))
}

/** Extracts a safe conversation ID from `conversation://<id>`, or null for any other URL. */
export function parseNativeChatConversationLink(url: string | undefined): string | null {
  if (!url) {
    return null
  }
  const match = CONVERSATION_URI.exec(url.trim())
  const id = match?.[1]
  return id && SAFE_CONVERSATION_ID.test(id) ? id : null
}

export type NativeChatConversationLinkTarget =
  | { kind: 'subagent'; agentId: string }
  | { kind: 'root' }

/** Resolves a conversation link against the active chat's subagent roster and root conversation. */
export function resolveNativeChatConversationTarget(
  conversationId: string,
  subagentIds: ReadonlyMap<string, unknown> | undefined,
  rootConversationId: string | null | undefined,
  inSubagentSheet: boolean
): NativeChatConversationLinkTarget | null {
  if (subagentIds) {
    if (subagentIds.has(conversationId)) {
      return { kind: 'subagent', agentId: conversationId }
    }
    const lower = conversationId.toLowerCase()
    for (const id of subagentIds.keys()) {
      if (id.toLowerCase() === lower) {
        return { kind: 'subagent', agentId: id }
      }
    }
  }
  if (
    inSubagentSheet &&
    rootConversationId &&
    rootConversationId.toLowerCase() === conversationId.toLowerCase()
  ) {
    return { kind: 'root' }
  }
  return null
}
