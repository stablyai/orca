import type { AiVaultSessionTitle } from '../../ai-vault/contracts/ai-vault-session-title'
import type { AgentType } from '../../agent-status/contracts/agent-status-types'
import type { ExecutionHostId } from '../../execution-host/execution-host'

export type TabGroupSplitDirection = 'horizontal' | 'vertical'

export type TabGroupLayoutNode =
  | { type: 'leaf'; groupId: string }
  | {
      type: 'split'
      direction: TabGroupSplitDirection
      first: TabGroupLayoutNode
      second: TabGroupLayoutNode
      /** Flex ratio of the first child (0–1). Defaults to 0.5 if absent. */
      ratio?: number
    }

export type TabContentType =
  | 'terminal'
  | 'editor'
  | 'diff'
  | 'conflict-review'
  | 'check-details'
  | 'git-graph'
  | 'pull-request'
  | 'agent-session'
  | 'browser'
  | 'simulator'
  /** A bot group's room; its entity is the group id. */
  | 'room'

export type WorkspaceVisibleTabType =
  | 'terminal'
  | 'editor'
  | 'agent-session'
  | 'browser'
  | 'simulator'
export type CtrlTabOrderMode = 'mru' | 'sequential'

/** What each tab kind is, in one place, so a new kind must state every trait. */
export const TAB_CONTENT_TRAITS: Record<
  TabContentType,
  {
    /** Shown without a live terminal, browser or editor record behind it. */
    renderableWithoutRecord: boolean
    /** Many content kinds collapse to editor; resolve a concrete tab and project forward. */
    visibleType: WorkspaceVisibleTabType
  }
> = {
  terminal: { renderableWithoutRecord: false, visibleType: 'terminal' },
  editor: { renderableWithoutRecord: false, visibleType: 'editor' },
  diff: { renderableWithoutRecord: false, visibleType: 'editor' },
  'conflict-review': { renderableWithoutRecord: false, visibleType: 'editor' },
  'check-details': { renderableWithoutRecord: false, visibleType: 'editor' },
  'git-graph': { renderableWithoutRecord: false, visibleType: 'editor' },
  'pull-request': { renderableWithoutRecord: true, visibleType: 'editor' },
  'agent-session': { renderableWithoutRecord: true, visibleType: 'agent-session' },
  browser: { renderableWithoutRecord: false, visibleType: 'browser' },
  simulator: { renderableWithoutRecord: true, visibleType: 'simulator' },
  // A room is a chat surface, shown where an agent chat is.
  room: { renderableWithoutRecord: true, visibleType: 'agent-session' }
}

export function toVisibleTabType(contentType: TabContentType): WorkspaceVisibleTabType {
  return TAB_CONTENT_TRAITS[contentType].visibleType
}

export type Tab = {
  id: string // UUID for terminals, filePath for editors (preserves current convention)
  entityId: string // ID of the backing content (terminal tab ID, file path, browser workspace ID)
  groupId: string
  worktreeId: string
  /** Owning execution host when the same worktree id is visible from multiple hosts. */
  executionHostId?: ExecutionHostId
  contentType: TabContentType
  label: string // display title (auto-derived from PTY or filename)
  generatedLabel?: string | null
  /** Stable AI Vault conversation name, bound to its provider session identity. */
  aiVaultTitle?: AiVaultSessionTitle | null
  quickCommandLabel?: string | null
  customLabel: string | null
  color: string | null
  sortOrder: number
  createdAt: number
  isPreview?: boolean // preview tabs get replaced by next single-click open
  isPinned?: boolean // pinned tabs survive "close others"
  /** Provider backing a structured agent-session tab. */
  sourceControlOwnerHostId?: ExecutionHostId
  agentSessionAgent?: AgentType
  /** Chat overlays retain the mounted terminal; missing/legacy mode uses raw xterm. */
  viewMode?: 'terminal' | 'chat'
  /** Timestamp when the tab was last focused / activated by the user. */
  lastFocusedAt?: number
}

export type TabGroup = {
  id: string
  worktreeId: string
  activeTabId: string | null
  tabOrder: string[] // canonical visual order of tab IDs
  /** Per-group MRU, newest last, restores the previous tab on close instead of a visual neighbor.
   * Legacy sessions omit it; hydration seeds from activeTabId so split groups keep independent histories. */
  recentTabIds?: string[]
  /** Named runs of this group's tabs; older sessions omit it. */
  folders?: TabFolder[]
}

/** A named run of one tab group's tabs. */
export type TabFolder = {
  id: string
  name: string
  /** A tab color; absent picks one from the palette by id. */
  color?: string
  /** Only its label shows in the strip, beside its active tab if it holds one. */
  collapsed?: boolean
  /** Members in display order. */
  tabIds: string[]
}

/** An existing folder by id (made under this id and `name` when missing), or the group's first
 *  folder named `name` (made when it has none). */
export type TabFolderTarget = { id: string; name?: string } | { name: string }

/** The folder a tab an open command adds joins, in the same write: one of the new tab's group by
 *  id or by a tab it holds (nothing when that group has none), or the group's folder named `name`. */
export type OpenTabFolder = { id: string } | { withTabId: string } | { name: string }

export type TabFolderCommand =
  /** Puts tabs of one group in a folder, joining at its end; null takes them out of theirs. */
  | { type: 'setTabFolder'; tabIds: string[]; folder: TabFolderTarget | null }
  | {
      type: 'updateTabFolder'
      groupId: string
      folderId: string
      name?: string
      /** null goes back to the color picked by id. */
      color?: string | null
      collapsed?: boolean
    }

/** One step of a `moveTabs` reorder, placed as a `moveTab` with the same fields. */
export type TabMoveStep = {
  tabId: string
  index: number
  afterTabId?: string | null
  tabFolderId?: string | null
}
