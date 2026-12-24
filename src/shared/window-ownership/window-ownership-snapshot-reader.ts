import { isStructuredAgentSessionHostTabId } from '../agent-session/view/structured-agent-session-host-tab-id'
import {
  MAIN_WINDOW_KEY,
  type WindowOwnershipSnapshot,
  type WorkspaceIdentity
} from './window-claims'
import {
  buildWindowOwnershipLookup,
  EMPTY_WINDOW_OWNERSHIP_LOOKUP,
  ownerWindowKeyOfWorkspaceIdentity,
  type WindowOwnershipLookup
} from './window-ownership-lookup'

/** Read slice of the §9 WindowOwnership service used by routing. */
export type WindowOwnershipReader = {
  ownerOf(ws: WorkspaceIdentity): string
  claimsSnapshot(): WindowOwnershipSnapshot
  hasNonMainOwners?(): boolean
  /** Stage 2: a split workspace's tabs, PTYs and browser pages may be drawn by a tab window. */
  readonly groups?: {
    ownerOfTab(ws: WorkspaceIdentity, tabId: string): string
    ownerOfPty(ptyId: string): string | undefined
    ownerOfBrowserPage(ws: WorkspaceIdentity, browserPageId: string): string
  }
}

export type WindowOwnershipSnapshotReader = WindowOwnershipReader & {
  readonly groups: NonNullable<WindowOwnershipReader['groups']>
  hasNonMainOwners(): boolean
  lookup(): WindowOwnershipLookup
  update(snapshot: WindowOwnershipSnapshot): void
}

type SplitWorkspaceOwners = {
  readonly byTabId: ReadonlyMap<string, string>
  readonly byAgentSessionId: ReadonlyMap<string, string>
  readonly byBrowserPageId: ReadonlyMap<string, string>
}

const EMPTY_SPLIT_INDEX: ReadonlyMap<string, SplitWorkspaceOwners> = new Map()
const AGENT_SESSION_TAB_PREFIX = 'agent-session:'

function buildSplitIndex(
  snapshot: WindowOwnershipSnapshot
): ReadonlyMap<string, SplitWorkspaceOwners> {
  const split = snapshot.splitByWorkspace
  if (!split) {
    return EMPTY_SPLIT_INDEX
  }
  let index: Map<string, SplitWorkspaceOwners> | null = null
  for (const [ws, entries] of Object.entries(split)) {
    if (entries.length === 0) {
      continue
    }
    const byTabId = new Map<string, string>()
    const byAgentSessionId = new Map<string, string>()
    const byBrowserPageId = new Map<string, string>()
    for (const entry of entries) {
      for (const tabId of entry.tabIds) {
        if (!byTabId.has(tabId)) {
          byTabId.set(tabId, entry.windowKey)
        }
      }
      for (const sessionId of entry.agentSessionIds ?? []) {
        if (!byAgentSessionId.has(sessionId)) {
          byAgentSessionId.set(sessionId, entry.windowKey)
        }
      }
      for (const pageId of entry.browserPageIds ?? []) {
        if (!byBrowserPageId.has(pageId)) {
          byBrowserPageId.set(pageId, entry.windowKey)
        }
      }
    }
    index ??= new Map()
    index.set(ws, { byTabId, byAgentSessionId, byBrowserPageId })
  }
  return index ?? EMPTY_SPLIT_INDEX
}

/** Pure snapshot lookup matching `WindowGroupOwnership.ownerOfTab`. */
export function ownerOfTabInSnapshot(
  snapshot: WindowOwnershipSnapshot,
  ws: WorkspaceIdentity,
  tabId: string | null | undefined
): string {
  if (tabId) {
    const entries = snapshot.splitByWorkspace?.[ws]
    if (entries) {
      const exact = entries.find((entry) => entry.tabIds.includes(tabId))
      if (exact) {
        return exact.windowKey
      }
      if (isStructuredAgentSessionHostTabId(tabId)) {
        const sid = tabId.slice(AGENT_SESSION_TAB_PREFIX.length)
        const bySession = entries.find((entry) => entry.agentSessionIds?.includes(sid) === true)
        if (bySession) {
          return bySession.windowKey
        }
      }
    }
  }
  return snapshot.ownerByWorkspace[ws] ?? MAIN_WINDOW_KEY
}

/** Pure snapshot lookup matching `WindowGroupOwnership.ownerOfBrowserPage`. */
export function ownerOfBrowserPageInSnapshot(
  snapshot: WindowOwnershipSnapshot,
  ws: WorkspaceIdentity,
  browserPageId: string
): string {
  const match = snapshot.splitByWorkspace?.[ws]?.find(
    (entry) => entry.browserPageIds?.includes(browserPageId) === true
  )
  return match ? match.windowKey : (snapshot.ownerByWorkspace[ws] ?? MAIN_WINDOW_KEY)
}

/** Pre-indexed, updatable `WindowOwnershipReader` backed solely by a `WindowOwnershipSnapshot`. */
export function createWindowOwnershipSnapshotReader(
  initial?: WindowOwnershipSnapshot
): WindowOwnershipSnapshotReader {
  let currentLookup: WindowOwnershipLookup = initial
    ? buildWindowOwnershipLookup(initial)
    : EMPTY_WINDOW_OWNERSHIP_LOOKUP
  let splitIndex: ReadonlyMap<string, SplitWorkspaceOwners> = initial
    ? buildSplitIndex(initial)
    : EMPTY_SPLIT_INDEX

  const ownerOf = (ws: WorkspaceIdentity): string =>
    ownerWindowKeyOfWorkspaceIdentity(currentLookup, ws)

  return {
    ownerOf,
    claimsSnapshot: () => currentLookup.snapshot,
    hasNonMainOwners: () => currentLookup.hasNonMainOwners || splitIndex.size > 0,
    lookup: () => currentLookup,
    update(snapshot: WindowOwnershipSnapshot): void {
      if (snapshot === currentLookup.snapshot) {
        return
      }
      currentLookup = buildWindowOwnershipLookup(snapshot)
      splitIndex = buildSplitIndex(snapshot)
    },
    groups: {
      ownerOfTab(ws: WorkspaceIdentity, tabId: string): string {
        const split = splitIndex.get(ws)
        if (split) {
          const exact = split.byTabId.get(tabId)
          if (exact !== undefined) {
            return exact
          }
          if (isStructuredAgentSessionHostTabId(tabId)) {
            const bySession = split.byAgentSessionId.get(
              tabId.slice(AGENT_SESSION_TAB_PREFIX.length)
            )
            if (bySession !== undefined) {
              return bySession
            }
          }
        }
        return ownerOf(ws)
      },
      ownerOfPty: () => undefined,
      ownerOfBrowserPage(ws: WorkspaceIdentity, browserPageId: string): string {
        return splitIndex.get(ws)?.byBrowserPageId.get(browserPageId) ?? ownerOf(ws)
      }
    }
  }
}

/** Which workspaces changed windows between two snapshots. */
export function movedWorkspaces(
  before: WindowOwnershipSnapshot['ownerByWorkspace'],
  after: WindowOwnershipSnapshot['ownerByWorkspace']
): { workspace: string; from: string; to: string }[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .map((workspace) => ({
      workspace,
      from: before[workspace] ?? MAIN_WINDOW_KEY,
      to: after[workspace] ?? MAIN_WINDOW_KEY
    }))
    .filter(({ from, to }) => from !== to)
}
