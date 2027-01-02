import type { WorkspaceLinkedItem, Worktree } from '../../worktree/types'

export const NO_ISSUE_GROUP_KEY = 'issue:none'

export type IssueGroupInfo = {
  key: string
  label: string
  hasTitle?: boolean
}

/**
 * Removes a duplicate leading ticket key from an issue title before formatting
 * the group header as `<key>: <title>`.
 *
 * Example: `stripDuplicateIssueKeyPrefix('MSYP-683', 'MSYP-683 Integrate ratings')`
 * returns `'MSYP-683: Integrate ratings'`.
 */
export function formatIssueGroupLabel(key: string, title?: string | null): string {
  const cleanKey = key.trim()
  const rawTitle = title?.trim()
  if (!rawTitle) {
    return cleanKey
  }
  const escapedKey = cleanKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const deduped = rawTitle.replace(new RegExp(`^${escapedKey}\\s*[:\\-–—]?\\s*`, 'i'), '').trim()
  if (!deduped) {
    return cleanKey
  }
  return `${cleanKey}: ${deduped}`
}

function workItemIssueInfo(
  workItem: WorkspaceLinkedItem,
  worktree: Worktree
): IssueGroupInfo | null {
  if (workItem.type !== 'issue') {
    return null
  }
  const title = workItem.title?.trim() || undefined
  const repoScope = (workItem.repoId ?? worktree.repoId ?? '').trim()
  const linearWorkspaceScope = (worktree.linkedLinearIssueWorkspaceId ?? '').trim()

  if (workItem.provider === 'linear') {
    const key = (workItem.linearIdentifier ?? worktree.linkedLinearIssue ?? '').trim()
    if (!key) {
      return null
    }
    return {
      key: `issue:linear:${linearWorkspaceScope}:${key.toUpperCase()}`,
      label: formatIssueGroupLabel(key, title),
      hasTitle: Boolean(title)
    }
  }

  if (workItem.provider === 'jira') {
    const key = (workItem.jiraIdentifier ?? '').trim()
    if (!key) {
      return null
    }
    return {
      key: `issue:jira:${repoScope}:${key.toUpperCase()}`,
      label: formatIssueGroupLabel(key, title),
      hasTitle: Boolean(title)
    }
  }

  if (
    (workItem.provider === 'github' || workItem.provider === 'gitlab') &&
    typeof workItem.number === 'number' &&
    Number.isFinite(workItem.number)
  ) {
    const key = `#${workItem.number}`
    return {
      key: `issue:${workItem.provider}:${repoScope}:${workItem.number}`,
      label: formatIssueGroupLabel(key, title),
      hasTitle: Boolean(title)
    }
  }

  return null
}

export function getWorktreeIssueGroupInfo(worktree: Worktree): IssueGroupInfo {
  const richInfo = worktree.linkedWorkItem
    ? workItemIssueInfo(worktree.linkedWorkItem, worktree)
    : null
  if (richInfo) {
    return richInfo
  }

  if (worktree.linkedLinearIssue) {
    const key = worktree.linkedLinearIssue.trim()
    if (key) {
      const workspaceScope = (worktree.linkedLinearIssueWorkspaceId ?? '').trim()
      return {
        key: `issue:linear:${workspaceScope}:${key.toUpperCase()}`,
        label: key
      }
    }
  }

  const repoScope = (worktree.repoId ?? '').trim()
  if (typeof worktree.linkedIssue === 'number' && Number.isFinite(worktree.linkedIssue)) {
    return {
      key: `issue:github:${repoScope}:${worktree.linkedIssue}`,
      label: `#${worktree.linkedIssue}`
    }
  }

  if (typeof worktree.linkedGitLabIssue === 'number' && Number.isFinite(worktree.linkedGitLabIssue)) {
    return {
      key: `issue:gitlab:${repoScope}:${worktree.linkedGitLabIssue}`,
      label: `#${worktree.linkedGitLabIssue}`
    }
  }

  return {
    key: NO_ISSUE_GROUP_KEY,
    label: 'No issue'
  }
}
