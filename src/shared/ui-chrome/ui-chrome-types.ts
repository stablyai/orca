import type { LinearConcreteWorkspaceId } from '../linear/workspace-types'
import type { LinearCustomViewModel } from '../linear/project-types'

export type TaskViewPresetId = 'all' | 'issues' | 'review' | 'my-issues' | 'my-prs' | 'prs'

export type OpenInApplication = {
  id: string
  label: string
  command: string
}

export type SourceControlViewMode = 'list' | 'tree'
export type SourceControlGroupOrder = 'changes-first' | 'staged-first' | 'untracked-first'

// Why 'match-terminal' stays: it mirrors the app theme slots for older Orca (syncLegacyMatchTerminalSidebar);
// this version's sidebar treats it as 'default'.
export type LeftSidebarAppearanceMode = 'default' | 'match-terminal' | 'tinted'

/** Strategy for the prefix prepended to worktree branch names. */
export type BranchPrefixStrategy = 'git-username' | 'custom' | 'none'

/** Casing of the Jira issue key inside generated Jira-linked workspace and branch names. */
export type JiraIssueKeyCasing = 'lowercase' | 'preserve'

export type FloatingTerminalCwdRequest = {
  path?: string
  requireTrusted?: boolean
}

/** Presentation mode for the experimental Agent Dashboard. */
export type AgentDashboardMode = 'in-window' | 'popout'

export type WorktreeCardProperty =
  | 'status'
  | 'unread'
  // Legacy persisted preference. CI status is now represented by linked PR metadata.
  | 'ci'
  // Migration-only: legacy detailed cards showed branch identity as a visible row.
  | 'branch'
  // Task metadata on workspace cards; provider-specific persisted values kept for older profiles.
  | 'issue'
  | 'linear-issue'
  | 'jira-issue'
  | 'pr'
  | 'automation'
  // Badge marking workspaces created through `orca worktree create`.
  | 'cli'
  | 'comment'
  | 'ports'
  // Inline agent-activity list rendered in each workspace card; on by default (see DEFAULT_WORKTREE_CARD_PROPERTIES in src/shared/worktree/row-display/card-properties.ts).
  | 'inline-agents'
  // Execution-host pill, shown only when the visible workspaces span more than one host; on by default.
  | 'host'

export type WorktreeCardMode = 'Default' | 'Compact'

export type AgentActivityDisplayMode = 'compact' | 'full'

export type StatusBarItem =
  | 'claude'
  | 'codex'
  | 'gemini'
  | 'antigravity'
  | 'opencode-go'
  | 'kimi'
  | 'minimax'
  | 'grok'
  | 'cursor'
  | 'copilot'
  | 'zcode'
  | 'muse'
  | 'deepseek'
  | 'mistral-vibe'
  | 'ssh'
  | 'resource-usage'
  | 'ports'
  | 'git-blame'
export type FloatingTerminalTriggerLocation = 'floating-button' | 'status-bar'

export type TaskResumeState = {
  githubMode?: 'items' | 'project'
  githubItemsPreset?: TaskViewPresetId | null
  githubItemsQuery?: string
  githubProjectHiddenFieldIdsByView?: Record<string, string[]>
  linearMode?: 'issues' | 'projects' | 'views' | 'in-orca'
  linearPreset?: 'assigned' | 'created' | 'all' | 'completed'
  linearQuery?: string
  linearContext?: {
    kind: 'project' | 'view'
    id: string
    workspaceId: LinearConcreteWorkspaceId
    model?: LinearCustomViewModel
  }
  jiraPreset?: 'assigned' | 'reported' | 'all' | 'done'
  jiraQuery?: string
}

export const STATIC_RIGHT_SIDEBAR_TABS = [
  'explorer',
  'search',
  'vault',
  'workspaces',
  'pr-checks',
  'source-control',
  'checks',
  'ports',
  'bot-activity',
  'bot-automations',
  'bot-connectors',
  'bot-chats',
  'bot-people'
] as const
export type StaticRightSidebarTab = (typeof STATIC_RIGHT_SIDEBAR_TABS)[number]
export type RightSidebarTab =
  | StaticRightSidebarTab
  // Plugin IDs encode their dynamic panel namespace without opening the static tab union.
  | `plugin:${string}`
export type ActiveRightSidebarTab = Exclude<RightSidebarTab, 'search'>
export type RightSidebarExplorerView = 'files' | 'search'
export type ActivityBarPosition = 'top' | 'side'
/** Auto puts the right sidebar above the workspace while the window is taller than it is wide. */
export type RightSidebarPlacement = 'auto' | 'right' | 'top'
/** The most of the shell's height a stacked right sidebar takes, so the workspace keeps a strip. */
export const RIGHT_SIDEBAR_TOP_SHARE_MAX = 0.95

export type ProjectOrderBy = 'manual' | 'recent'
export type WorkspaceHostScope = 'all' | 'local' | `ssh:${string}` | `runtime:${string}`
export type VisibleWorkspaceHostIds = Exclude<WorkspaceHostScope, 'all'>[] | null
export type WorkspaceHostOrder = Exclude<WorkspaceHostScope, 'all'>[]
export type ManualRepoOrderEntry = {
  hostId: WorkspaceHostOrder[number]
  repoId: string
}

/** The active top-level section shown in the main content area. */
export type TopLevelView =
  | 'terminal'
  | 'settings'
  | 'tasks'
  | 'activity'
  | 'automations'
  | 'space'
  | 'skills'
  | 'plugins'
  | 'artifacts'
  | 'mobile'
