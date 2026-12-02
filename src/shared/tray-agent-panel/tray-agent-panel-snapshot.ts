/** Most urgent first: the panel orders projects, worktrees and agents by this. */
export const TRAY_AGENT_PANEL_LANES = ['attention', 'working', 'done'] as const
export type TrayAgentPanelLane = (typeof TRAY_AGENT_PANEL_LANES)[number]

export type TrayAgentPanelCounts = Record<TrayAgentPanelLane, number>

/** The row's second line; copy is chosen by the renderer so it follows the UI language. */
export type TrayAgentPanelDetail =
  | { kind: 'needs-input' }
  | { kind: 'finished'; interrupted: boolean }
  | { kind: 'tool'; toolName: string; target: string | null }
  | { kind: 'working' }

export type TrayAgentPanelAgent = {
  paneKey: string
  agentType: string | null
  /** Empty when nothing names the session yet; the renderer falls back to the agent's name. */
  title: string
  lane: TrayAgentPanelLane
  detail: TrayAgentPanelDetail
  stateStartedAt: number
  /** Null when the key no longer parses to a tab; the row then opens its workspace. */
  tabId: string | null
  leafId: string | null
}

export type TrayAgentPanelWorktree = {
  worktreeId: string
  repoId: string
  hostId: string | null
  kind: 'git' | 'folder-workspace'
  name: string
  /** Null for folder workspaces and when it only repeats the worktree name. */
  branch: string | null
  agents: TrayAgentPanelAgent[]
}

export type TrayAgentPanelProject = {
  /** Host-qualified so the same repo on two hosts groups separately. */
  key: string
  name: string
  /** Null for this machine. */
  hostLabel: string | null
  counts: TrayAgentPanelCounts
  collapsed: boolean
  worktrees: TrayAgentPanelWorktree[]
}

export type TrayAgentPanelSnapshot = {
  counts: TrayAgentPanelCounts
  /** False with a single project: the panel starts at the worktree level. */
  showProjectHeaders: boolean
  projects: TrayAgentPanelProject[]
}

export const EMPTY_TRAY_AGENT_PANEL_SNAPSHOT: TrayAgentPanelSnapshot = {
  counts: { attention: 0, working: 0, done: 0 },
  showProjectHeaders: false,
  projects: []
}
