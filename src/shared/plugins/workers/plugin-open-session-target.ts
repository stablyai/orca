type OpenTab = {
  id: string
  worktreeId: string
  contentType: string
  entityId: string
  executionHostId?: string
}

type AgentRow = {
  paneKey: string
  worktreeId?: string
  orcaSessionId?: string | null
}

export function selectOpenSessionTarget(
  state: {
    tabs: readonly OpenTab[]
    statuses: readonly AgentRow[]
    leafIdsByTabId?: Readonly<Record<string, readonly string[]>>
  },
  workspaceId: string,
  sessionId: string,
  allowedHostIds?: readonly string[]
): { kind: 'chat'; tabId: string } | { kind: 'terminal'; tabId: string; paneKey: string } | null {
  const tabs = state.tabs.filter(
    (tab) =>
      tab.worktreeId === workspaceId &&
      (!allowedHostIds || !tab.executionHostId || allowedHostIds.includes(tab.executionHostId))
  )
  const chats = tabs.filter(
    (tab) => tab.contentType === 'agent-session' && tab.entityId === sessionId
  )
  if (chats.length === 1) {
    return { kind: 'chat', tabId: chats[0].id }
  }
  if (chats.length > 1) {
    return null
  }

  const terminals = state.statuses.flatMap((row) => {
    if (row.worktreeId !== workspaceId || row.orcaSessionId !== sessionId) {
      return []
    }
    const colon = row.paneKey.indexOf(':')
    if (colon <= 0 || colon !== row.paneKey.lastIndexOf(':')) {
      return []
    }
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        row.paneKey.slice(colon + 1)
      )
    ) {
      return []
    }
    const tabId = row.paneKey.slice(0, colon)
    if (
      state.leafIdsByTabId &&
      !state.leafIdsByTabId[tabId]?.includes(row.paneKey.slice(colon + 1))
    ) {
      return []
    }
    return tabs.some((tab) => tab.contentType === 'terminal' && tab.id === tabId)
      ? [{ kind: 'terminal' as const, tabId, paneKey: row.paneKey }]
      : []
  })
  return terminals.length === 1 ? terminals[0] : null
}
