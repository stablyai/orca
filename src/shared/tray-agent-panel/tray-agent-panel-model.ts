import { isFreshNonDoneAgentStatus } from '../agent-status/contracts/agent-status-freshness'
import { getAgentPromptLabel } from '../agent-status/presentation/agent-row-primary-text'
import type {
  RuntimeWorktreeAgentRow,
  RuntimeWorktreePsSummary
} from '../worktree/catalog/runtime-worktree-contracts'
import { parsePaneKey } from '../workspace-layout/stable-pane-id'
import type {
  TrayAgentPanelAgent,
  TrayAgentPanelCounts,
  TrayAgentPanelDetail,
  TrayAgentPanelLane,
  TrayAgentPanelProject,
  TrayAgentPanelSnapshot,
  TrayAgentPanelWorktree
} from './tray-agent-panel-snapshot'

/** The agent fields the panel reads: local `worktree.ps` rows satisfy it, and so do parsed server rows. */
export type TrayAgentPanelAgentRow = Pick<
  RuntimeWorktreeAgentRow,
  | 'paneKey'
  | 'parentPaneKey'
  | 'state'
  | 'updatedAt'
  | 'stateStartedAt'
  | 'toolName'
  | 'toolInput'
  | 'interrupted'
  | 'conversationName'
  | 'displayName'
  | 'taskTitle'
  | 'prompt'
  | 'agentType'
  | 'restoredUnconfirmed'
  | 'structuredHostOwned'
> & {
  /** Local receipt of a server row, so freshness never compares another machine's clock. */
  mirroredEvidenceReceivedAt?: number
  /** A server pane's key as this desktop mirrors it, where this desktop's reads are kept. */
  localPaneKey?: string
  /** The server window's own unread verdict, used when this desktop has none. */
  serverUnread?: boolean
}

export type TrayAgentPanelWorktreeRow = Pick<
  RuntimeWorktreePsSummary,
  'workspaceKind' | 'worktreeId' | 'repoId' | 'repo' | 'branch' | 'isArchived' | 'displayName'
> & {
  hostId?: string | null
  agents: readonly TrayAgentPanelAgentRow[]
}

export type TrayAgentPanelInput = {
  worktrees: readonly TrayAgentPanelWorktreeRow[]
  /** Finished turns the user has not looked at; other finished agents are left out. */
  unreadPaneKeys: ReadonlySet<string>
  /** Panes this desktop has a verdict for, with the newest turn start that verdict saw. For the turns it
   *  saw, its read state wins over a server's. */
  listedPanes: ReadonlyMap<string, number>
  collapsedProjectKeys: ReadonlySet<string>
  /** Display name for a remote host; null for this machine. */
  hostLabel: (hostId: string | null) => string | null
  now: number
}

// Long enough for a command's verb and first argument, short enough to stay off-screen-share radar.
const TOOL_TARGET_MAX_LENGTH = 40

const LANE_RANK: Record<TrayAgentPanelLane, number> = { attention: 0, working: 1, done: 2 }

export function trayAgentPanelProjectKey(repoId: string, hostId: string | null): string {
  return `${hostId ?? 'local'}::${repoId}`
}

function isUnreadFinish(
  row: TrayAgentPanelAgentRow,
  input: Pick<TrayAgentPanelInput, 'unreadPaneKeys' | 'listedPanes'>
): boolean {
  const key = row.localPaneKey ?? row.paneKey
  const seenThrough = input.listedPanes.get(key)
  // A verdict speaks only for the turns it saw; the window may have closed before this one finished.
  if (seenThrough !== undefined && row.stateStartedAt <= seenThrough) {
    return input.unreadPaneKeys.has(key)
  }
  // A server row this desktop has not judged keeps the server window's own verdict.
  if (row.serverUnread !== undefined) {
    return row.serverUnread
  }
  // A local turn that finished after the last verdict has not been seen.
  return seenThrough !== undefined
}

function laneOf(
  row: TrayAgentPanelAgentRow,
  input: Pick<TrayAgentPanelInput, 'unreadPaneKeys' | 'listedPanes' | 'now'>
): TrayAgentPanelLane | null {
  if (row.state === 'done') {
    return isUnreadFinish(row, input) ? 'done' : null
  }
  // Silent or unconfirmed rows would claim work nobody can see; the dashboard drops them the same way.
  if (!isFreshNonDoneAgentStatus(row, input.now)) {
    return null
  }
  return row.state === 'working' ? 'working' : 'attention'
}

/** A bare path shows only its file name; anything else (a command) only its start. */
export function shortToolTarget(input: string | null): string | null {
  const firstLine = input?.trim().split('\n', 1)[0]?.trim()
  if (!firstLine) {
    return null
  }
  if (!/\s/.test(firstLine) && /[\\/]/.test(firstLine)) {
    return firstLine.split(/[\\/]/).findLast(Boolean) ?? null
  }
  return firstLine.length > TOOL_TARGET_MAX_LENGTH
    ? `${firstLine.slice(0, TOOL_TARGET_MAX_LENGTH - 1)}…`
    : firstLine
}

function detailOf(row: TrayAgentPanelAgentRow, lane: TrayAgentPanelLane): TrayAgentPanelDetail {
  if (lane === 'attention') {
    return { kind: 'needs-input' }
  }
  if (lane === 'done') {
    return { kind: 'finished', interrupted: row.interrupted }
  }
  return row.toolName
    ? { kind: 'tool', toolName: row.toolName, target: shortToolTarget(row.toolInput) }
    : { kind: 'working' }
}

// Same order the sidebar names a row by: rename or live title, then task, then the prompt itself.
function titleOf(row: TrayAgentPanelAgentRow): string {
  return (
    row.conversationName?.trim() ||
    row.displayName?.trim() ||
    row.taskTitle?.trim() ||
    getAgentPromptLabel(row.prompt)
  )
}

function toAgent(row: TrayAgentPanelAgentRow, lane: TrayAgentPanelLane): TrayAgentPanelAgent {
  const pane = parsePaneKey(row.paneKey)
  return {
    paneKey: row.paneKey,
    agentType: row.agentType ?? null,
    title: titleOf(row),
    lane,
    detail: detailOf(row, lane),
    stateStartedAt: row.stateStartedAt,
    tabId: pane?.tabId ?? null,
    leafId: pane?.leafId ?? null
  }
}

function branchOf(summary: TrayAgentPanelWorktreeRow): string | null {
  if (summary.workspaceKind === 'folder-workspace') {
    return null
  }
  const branch = summary.branch.replace(/^refs\/heads\//, '').trim()
  return branch && branch !== summary.displayName ? branch : null
}

function emptyCounts(): TrayAgentPanelCounts {
  return { attention: 0, working: 0, done: 0 }
}

type Ranked = { lane: TrayAgentPanelLane; at: number }

// Most urgent lane first, then the most recent state change.
function compareRank(a: Ranked, b: Ranked): number {
  return LANE_RANK[a.lane] - LANE_RANK[b.lane] || b.at - a.at
}

function rankOf(agents: readonly TrayAgentPanelAgent[]): Ranked {
  return agents.reduce<Ranked>(
    (best, agent) => {
      const next = { lane: agent.lane, at: agent.stateStartedAt }
      return compareRank(next, best) < 0 ? next : best
    },
    { lane: 'done', at: -Infinity }
  )
}

export function buildTrayAgentPanelSnapshot(input: TrayAgentPanelInput): TrayAgentPanelSnapshot {
  const projects = new Map<string, TrayAgentPanelProject>()
  const total = emptyCounts()

  for (const summary of input.worktrees) {
    if (summary.isArchived) {
      continue
    }
    const agents: TrayAgentPanelAgent[] = []
    // Child workers fold into their coordinator's row, as subagents do.
    for (const row of summary.agents) {
      const lane = row.parentPaneKey === null ? laneOf(row, input) : null
      if (lane) {
        agents.push(toAgent(row, lane))
      }
    }
    if (agents.length === 0) {
      continue
    }
    agents.sort((a, b) =>
      compareRank({ lane: a.lane, at: a.stateStartedAt }, { lane: b.lane, at: b.stateStartedAt })
    )
    const hostId = summary.hostId ?? null
    const key = trayAgentPanelProjectKey(summary.repoId, hostId)
    const project = projects.get(key) ?? {
      key,
      name: summary.repo,
      hostLabel: input.hostLabel(hostId),
      counts: emptyCounts(),
      collapsed: input.collapsedProjectKeys.has(key),
      worktrees: []
    }
    const worktree: TrayAgentPanelWorktree = {
      worktreeId: summary.worktreeId,
      repoId: summary.repoId,
      hostId,
      kind: summary.workspaceKind ?? 'git',
      name: summary.displayName,
      branch: branchOf(summary),
      agents
    }
    project.worktrees.push(worktree)
    for (const agent of agents) {
      project.counts[agent.lane] += 1
      total[agent.lane] += 1
    }
    projects.set(key, project)
  }

  const ordered = [...projects.values()]
  for (const project of ordered) {
    project.worktrees.sort((a, b) => compareRank(rankOf(a.agents), rankOf(b.agents)))
  }
  ordered.sort((a, b) =>
    compareRank(
      rankOf(a.worktrees.flatMap((w) => w.agents)),
      rankOf(b.worktrees.flatMap((w) => w.agents))
    )
  )
  return { counts: total, showProjectHeaders: ordered.length > 1, projects: ordered }
}
