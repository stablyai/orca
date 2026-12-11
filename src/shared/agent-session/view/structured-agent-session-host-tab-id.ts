export function structuredAgentSessionHostTabId(sessionId: string): string {
  return `agent-session:${sessionId}`
}

export function isStructuredAgentSessionHostTabId(tabId: string): boolean {
  return tabId.startsWith('agent-session:')
}

export function isReopenedChatTabId(id: string): boolean {
  return id.startsWith('agent-chat-tab-v1-')
}

/** Chat rows and group orders both use the provider session ID unless the tab is a reopened chat tab. */
export function agentSessionRowId(sessionId: string, tabId?: string): string {
  if (tabId && isReopenedChatTabId(tabId)) {
    return tabId
  }
  return structuredAgentSessionHostTabId(sessionId)
}
