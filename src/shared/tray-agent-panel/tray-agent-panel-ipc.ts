import type { TrayAgentPanelSnapshot } from './tray-agent-panel-snapshot'

/** The classic tray menu's actions, shown as the panel footer. */
export type TrayAgentPanelMenuAction = 'open' | 'settings' | 'updates' | 'quit-completely' | 'quit'

export type TrayAgentPanelMenuItem =
  | { type: 'separator' }
  | { type: 'item'; action: TrayAgentPanelMenuAction; label: string }

export type TrayAgentPanelState = {
  snapshot: TrayAgentPanelSnapshot
  menu: TrayAgentPanelMenuItem[]
}

export type TrayAgentPanelWorktreeTarget = {
  repoId: string
  worktreeId: string
  hostId: string | null
}

export type TrayAgentPanelAgentTarget = TrayAgentPanelWorktreeTarget & {
  tabId: string
  leafId: string | null
}

/** What the main window does for a panel click; pulled later when the window had to be recreated. */
export type TrayAgentPanelRevealIntent =
  | { kind: 'agent'; target: TrayAgentPanelAgentTarget }
  | { kind: 'worktree'; target: TrayAgentPanelWorktreeTarget }

const MAX_ID_LENGTH = 512

function isId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH
}

export function isTrayAgentPanelWorktreeTarget(
  value: unknown
): value is TrayAgentPanelWorktreeTarget {
  return (
    typeof value === 'object' &&
    value !== null &&
    'repoId' in value &&
    isId(value.repoId) &&
    'worktreeId' in value &&
    isId(value.worktreeId) &&
    'hostId' in value &&
    (value.hostId === null || isId(value.hostId))
  )
}

export function isTrayAgentPanelAgentTarget(value: unknown): value is TrayAgentPanelAgentTarget {
  return (
    isTrayAgentPanelWorktreeTarget(value) &&
    'tabId' in value &&
    isId(value.tabId) &&
    'leafId' in value &&
    (value.leafId === null || isId(value.leafId))
  )
}
