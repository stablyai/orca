import type { GlobalSettings } from './global-settings-types'
import type { WorktreeGroupBy } from '../sidebar-list/row-types'
import type { ThreadRowDisplay } from './thread-row-display'

/** The parts of a row in the thread list, under the Threads section's own names for them. */
type ThreadRowParts = Pick<
  ThreadRowDisplay,
  'workspaceName' | 'projectName' | 'agentIcon' | 'timestamp' | 'status'
>

export type UnifiedSidebarView = ThreadRowParts & {
  /** Off lists the threads alone, without a card for each workspace. */
  workspaces: boolean
  /** Unset follows today's `showProjectsSection`, which this never changes. */
  showProjectsSection?: boolean
  threadGroupBy: WorktreeGroupBy
  threadSortBy: 'smart' | 'recent' | 'name'
  threadRows: 'compact' | 'detailed'
  /** Lists terminals that run no agent. */
  plainTerminals: boolean
  /** Shows the pull request of a thread's workspace. */
  reviews: boolean
  /** Where the start page puts a chat until the user says otherwise. */
  newChatsStartIn: 'last' | 'new'
}

const DEFAULT_UNIFIED_SIDEBAR_VIEW: UnifiedSidebarView = {
  workspaces: true,
  threadGroupBy: 'repo',
  threadSortBy: 'recent',
  threadRows: 'detailed',
  plainTerminals: false,
  reviews: true,
  newChatsStartIn: 'last',
  workspaceName: true,
  projectName: true,
  agentIcon: true,
  timestamp: true,
  status: true
}

type ViewSettings = Pick<GlobalSettings, 'experimentalUnifiedSidebar' | 'unifiedSidebarView'> | null

/** Null while the Unified sidebar is off, so a saved choice never reaches today's sidebar. */
export function unifiedSidebarView(settings: ViewSettings): UnifiedSidebarView | null {
  return settings?.experimentalUnifiedSidebar === true
    ? { ...DEFAULT_UNIFIED_SIDEBAR_VIEW, ...settings.unifiedSidebarView }
    : null
}

export function showsThreadListOnly(settings: ViewSettings): boolean {
  return unifiedSidebarView(settings)?.workspaces === false
}
