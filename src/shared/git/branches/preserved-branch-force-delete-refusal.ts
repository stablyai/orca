// Host English for force-delete refusals: older clients read these bytes, so keep the wording.

export function notPendingMessage(branchName: string): string {
  return `No preserved branch cleanup is pending for "${branchName}".`
}

export const FOLDER_WORKSPACE_MESSAGE = 'Folder workspaces do not have local Git branches.'

export const PROTECTED_BRANCH_MESSAGE = 'Orca keeps the default branch.'
export const DEFAULT_BRANCH_UNVERIFIED_MESSAGE =
  'Could not verify the default branch. Review it in Git.'

export const INVALID_BRANCH_NAME_MESSAGE = 'Invalid branch name'

export function missingSavedCommitMessage(branchName: string): string {
  return `Cannot force-delete local branch "${branchName}" without the commit Git preserved.`
}

export function checkedOutMessage(branchName: string): string {
  return `Local branch "${branchName}" is checked out in another worktree.`
}

export function branchMovedMessage(branchName: string): string {
  return `Local branch "${branchName}" changed after the workspace was deleted. Review it before deleting it.`
}

const HOST_AMBIGUOUS_PREFIX = 'Workspace identity is ambiguous across hosts: '
const HOST_AMBIGUOUS_SUFFIX = '. Retry with an explicit host.'
const REPO_NOT_FOUND_PREFIX = 'Repo not found:'

/** Display copy only; never gates retry or deletion. */
export type PreservedBranchForceDeleteRefusalCode =
  | 'cleanup_not_pending'
  | 'branch_checked_out'
  | 'branch_moved'
  | 'branch_protected'
  | 'default_branch_unverified'
  | 'host_ambiguous'
  | 'project_unavailable'
  | 'runtime_unavailable'
  | 'folder_workspace'
  | 'missing_saved_commit'
  | 'invalid_branch_name'

export type PreservedBranchForceDeleteFailure = {
  ok: false
  /** The host retired the cleanup target and the renderer already showed its recovery action. */
  recoveryReported?: true
  /** Unchanged raw message (err.message or String(err)); existing readers keep working. */
  error: string
  /** Wrapper-free full text; untrusted host/Git text, display-only. */
  detail: string
  /** Display copy only; never gates retry or deletion. 'host_multiple_pending' is renderer-originated. */
  refusalCode: PreservedBranchForceDeleteRefusalCode | 'host_multiple_pending' | null
}

/** Exact-match classification of wrapper-free host text; branch names are compared whole, never as patterns. */
export function classifyPreservedBranchForceDeleteRefusal(
  detail: string,
  branchName: string
): PreservedBranchForceDeleteRefusalCode | null {
  if (detail === 'repo_not_found') {
    return 'project_unavailable'
  }
  if (detail === 'runtime_unavailable') {
    return 'runtime_unavailable'
  }
  if (detail === REPO_NOT_FOUND_PREFIX || detail.startsWith(`${REPO_NOT_FOUND_PREFIX} `)) {
    return 'project_unavailable'
  }
  if (detail.startsWith(HOST_AMBIGUOUS_PREFIX) && detail.endsWith(HOST_AMBIGUOUS_SUFFIX)) {
    return 'host_ambiguous'
  }
  switch (detail) {
    case notPendingMessage(branchName):
      return 'cleanup_not_pending'
    case FOLDER_WORKSPACE_MESSAGE:
      return 'folder_workspace'
    case INVALID_BRANCH_NAME_MESSAGE:
      return 'invalid_branch_name'
    case missingSavedCommitMessage(branchName):
      return 'missing_saved_commit'
    case checkedOutMessage(branchName):
      return 'branch_checked_out'
    case PROTECTED_BRANCH_MESSAGE:
      return 'branch_protected'
    case DEFAULT_BRANCH_UNVERIFIED_MESSAGE:
      return 'default_branch_unverified'
    case branchMovedMessage(branchName):
      return 'branch_moved'
    default:
      return null
  }
}
