import type {
  WorkspaceCleanupKeepCause,
  WorkspaceCleanupRuleReason,
  WorkspaceCleanupWaiting
} from './workspace-cleanup-evaluation'

/** Plain-words names for the rule that matched a workspace. */
export const WORKSPACE_CLEANUP_RULE_REASON_LABELS: Record<WorkspaceCleanupRuleReason, string> = {
  'bot-workspace': 'finished bot workspace',
  merged: 'merged',
  unchanged: 'no changes',
  inactive: 'inactive',
  'automation-run': 'finished automation run',
  'orchestration-worker': 'released orchestration worker'
}

/** Plain-words names for why the runner left a workspace alone. */
export const WORKSPACE_CLEANUP_KEEP_CAUSE_LABELS: Record<WorkspaceCleanupKeepCause, string> = {
  'not-removable': 'main workspace or folder project',
  'project-off': 'cleanup off for this project',
  'rules-off': 'no rule on',
  pinned: 'pinned',
  'locked-by-git': 'locked by Git',
  'no-rule-matched': 'no rule matched',
  waiting: 'waiting',
  'recently-active': 'used recently',
  'active-workspace': 'active workspace',
  'agent-running': 'agent running',
  'bot-work-active': 'bot work still active',
  'bot-workspace-shared': 'still needed by a bot',
  'bot-storage-unverified': "couldn't verify bot state",
  'open-pr': 'pull request still open',
  'terminal-running': 'terminal running a process',
  'terminal-unknown': 'terminal state unknown',
  'unsaved-editor-changes': 'unsaved editor changes',
  'uncommitted-changes': 'uncommitted changes',
  'extra-root-files': 'extra files in workspace root',
  'unmerged-changes': 'unmerged changes',
  'unpushed-commits': 'unpushed commits',
  'ignored-files': 'ignored local files',
  'git-unknown': 'Git status unknown',
  'wsl-stopped': "WSL distro isn't running",
  'archive-unavailable': 'archive not available',
  'archive-script': 'has an archive script',
  removing: 'already being removed',
  'folder-workspace-sibling': 'another repository in this workspace is still in use'
}

// A newer host can send a value this build has no label for; show it raw rather than nothing.
export function formatWorkspaceCleanupRuleReason(reason: WorkspaceCleanupRuleReason): string {
  return WORKSPACE_CLEANUP_RULE_REASON_LABELS[reason] ?? reason
}

export function formatWorkspaceCleanupKeepCause(
  cause: WorkspaceCleanupKeepCause,
  waiting?: WorkspaceCleanupWaiting
): string {
  return cause === 'waiting' && waiting
    ? `waiting ${waiting.elapsedDays} of ${waiting.afterDays} ${waiting.afterDays === 1 ? 'day' : 'days'}`
    : (WORKSPACE_CLEANUP_KEEP_CAUSE_LABELS[cause] ?? cause)
}

const BLOCKING_REPO_DISPLAY_LIMIT = 3

export function formatWorkspaceCleanupBlockingRepos(repos: readonly string[]): string {
  if (repos.length <= BLOCKING_REPO_DISPLAY_LIMIT) {
    return repos.join(', ')
  }
  const head = repos.slice(0, BLOCKING_REPO_DISPLAY_LIMIT).join(', ')
  return `${head} +${repos.length - BLOCKING_REPO_DISPLAY_LIMIT}`
}

export function formatWorkspaceCleanupFileSamples(files: {
  count: number
  samplePaths: readonly string[]
  complete: boolean
}): string | null {
  if (files.samplePaths.length === 0) {
    return null
  }
  const names = files.samplePaths.join(', ')
  if (!files.complete) {
    return `${names} and more`
  }
  const remaining = files.count - files.samplePaths.length
  return remaining > 0 ? `${names} +${remaining}` : names
}
