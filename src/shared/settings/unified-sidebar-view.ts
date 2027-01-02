import type { GlobalSettings } from './global-settings-types'
import type { WorktreeGroupBy } from '../sidebar-list/row-types'
import type { ThreadRowDisplay } from './thread-row-display'

/** The parts of a row in the thread list, under the Threads section's own names for them. */
type ThreadRowParts = Pick<
  ThreadRowDisplay,
  'workspaceName' | 'projectName' | 'agentIcon' | 'timestamp' | 'status'
> & {
  host: boolean
}

export type UnifiedSidebarView = ThreadRowParts & {
  /** Off lists the threads alone, without a card for each workspace. */
  workspaces: boolean
  /** Unset follows today's `showProjectsSection`, which this never changes. */
  showProjectsSection?: boolean
  threadGroupBy: Exclude<WorktreeGroupBy, 'workspace-status'> | 'agent-status'
  /** Lists terminals that run no agent. */
  plainTerminals: boolean
  /** Lists closed threads under the active workspace card. */
  closedThreads: boolean
  /** Shows the pull request of a thread's workspace. */
  reviews: boolean
  /** Where the start page puts a chat until the user says otherwise. */
  newChatsStartIn: 'last' | 'new'
}

const DEFAULT_UNIFIED_SIDEBAR_VIEW: UnifiedSidebarView = {
  workspaces: true,
  threadGroupBy: 'repo',
  plainTerminals: false,
  closedThreads: false,
  reviews: true,
  newChatsStartIn: 'new',
  workspaceName: true,
  projectName: true,
  host: true,
  agentIcon: true,
  timestamp: true,
  status: true
}

type ViewSettings = Pick<GlobalSettings, 'experimentalUnifiedSidebar' | 'unifiedSidebarView'> | null

/** Null while the Unified sidebar is off, so a saved choice never reaches today's sidebar. */
export function unifiedSidebarView(settings: ViewSettings): UnifiedSidebarView | null {
  if (settings?.experimentalUnifiedSidebar !== true) {
    return null
  }
  const saved = settings.unifiedSidebarView
  const workspaces = saved?.workspaces ?? DEFAULT_UNIFIED_SIDEBAR_VIEW.workspaces
  const view: UnifiedSidebarView = {
    ...DEFAULT_UNIFIED_SIDEBAR_VIEW,
    ...saved,
    workspaces,
    // Unset follows the list the user chose: new workspace in Workspaces mode, last workspace in Threads mode.
    newChatsStartIn: saved?.newChatsStartIn ?? (workspaces ? 'new' : 'last')
  }
  // Earlier builds saved the workspace lane for the Threads status option.
  const savedGroup: string = view.threadGroupBy
  return savedGroup === 'workspace-status' ? { ...view, threadGroupBy: 'agent-status' } : view
}

export function showsThreadListOnly(settings: ViewSettings): boolean {
  return unifiedSidebarView(settings)?.workspaces === false
}

/** The user never said where new chats start, so the list's own default stands in. */
export function hasNoChatStartChoice(settings: ViewSettings): boolean {
  return (
    settings?.experimentalUnifiedSidebar === true &&
    settings.unifiedSidebarView?.newChatsStartIn === undefined
  )
}

export function startsNewWorkspaceByDefault(settings: ViewSettings): boolean {
  return unifiedSidebarView(settings)?.newChatsStartIn === 'new'
}
