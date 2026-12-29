import type { WorkspaceSessionState } from './workspace-session-state-types'
import { isStructuredTab } from '../agent-session/view/structured-agent-session-tab'
import {
  agentSessionStatusSleptAt,
  type AgentSessionSleepFields
} from '../agent-session/view/agent-session-status-slept-at'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../workspace/identity/workspace-scope'
import { LOCAL_EXECUTION_HOST_ID } from '../execution-host/execution-host'
import type { Tab } from '../workspace-layout/tab-groups/tab-types'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  isWorktreeHostIdentity
} from '../worktree/host-qualified-identity'

type SessionTabs = Pick<WorkspaceSessionState, 'browserTabsByWorktree' | 'unifiedTabs'>
type ChatStatusLookup = (
  sessionId: string,
  workspaceId: string
) => AgentSessionSleepFields | undefined

/** Client sessions report browser/native-chat sidebar activity; hosts report live terminals/agents. Read saved session keys, matching renderer getWorktreeIdsWithStructuredChat.
 *  With `readChatStatus`, a chat whose host status holds a Sleep mark is not activity; an unknown chat still is. */
export function getWorkspaceSessionTabActivity(
  session: SessionTabs | null | undefined,
  readChatStatus?: ChatStatusLookup
): {
  browser: Set<string>
  structuredChat: Set<string>
} {
  const browser = new Set<string>()
  const structuredChat = new Set<string>()
  for (const [key, tabs] of Object.entries(session?.browserTabsByWorktree ?? {})) {
    if (tabs.length > 0) {
      browser.add(normalizeWorkspaceSessionKeyToWorkspaceId(key))
    }
  }
  for (const [key, tabs] of Object.entries(session?.unifiedTabs ?? {})) {
    if (tabs.some((tab) => isStructuredTab(tab) && !isChatSlept(tab, key, readChatStatus))) {
      structuredChat.add(normalizeWorkspaceSessionKeyToWorkspaceId(key))
    }
  }
  return { browser, structuredChat }
}

function isChatSlept(tab: Tab, key: string, readChatStatus: ChatStatusLookup | undefined): boolean {
  if (!readChatStatus || (tab.executionHostId && tab.executionHostId !== LOCAL_EXECUTION_HOST_ID)) {
    return false
  }
  if (
    isWorktreeHostIdentity(key) &&
    getExecutionHostIdFromWorktreeHostIdentity(key) !== LOCAL_EXECUTION_HOST_ID
  ) {
    return false
  }
  if (key !== tab.worktreeId && normalizeWorkspaceSessionKeyToWorkspaceId(key) !== tab.worktreeId) {
    return false
  }
  const status = readChatStatus(tab.entityId, tab.worktreeId)
  return status !== undefined && agentSessionStatusSleptAt(status) !== null
}

export function getWorkspaceSessionTabActivityIds(
  session: SessionTabs | null | undefined,
  readChatStatus?: ChatStatusLookup
): Set<string> {
  const { browser, structuredChat } = getWorkspaceSessionTabActivity(session, readChatStatus)
  return new Set([...browser, ...structuredChat])
}
