type AgentActivityStatus = { state: string }

/** A working agent has reasoning that has not reached the transcript yet. */
export function cliChatResumeSourceIsBusy(
  statuses: ReadonlyMap<string, AgentActivityStatus>,
  paneKey: string
): boolean {
  return statuses.get(paneKey)?.state === 'working'
}

/** Chat tabs report through their pane rows, which carry the tab identity. */
export function agentTabIsWorking(
  statuses: Iterable<{ state: string; tabId?: string }>,
  tabId: string
): boolean {
  for (const row of statuses) {
    if (row.tabId === tabId && row.state === 'working') {
      return true
    }
  }
  return false
}
