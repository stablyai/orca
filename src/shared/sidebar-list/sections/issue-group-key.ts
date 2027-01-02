import type { Worktree } from '../../worktree/types'

export const NO_ISSUE_GROUP_KEY = 'issue:none'

export type IssueGroupInfo = {
  key: string
  label: string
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

export function getWorktreeIssueGroupInfo(worktree: Worktree): IssueGroupInfo {
  if (worktree.linkedLinearIssue) {
    const key = worktree.linkedLinearIssue.trim()
    if (key) {
      return {
        key: `issue:linear:${key.toUpperCase()}`,
        label: key
      }
    }
  }

  const workItem = worktree.linkedWorkItem
  if (workItem && (workItem.key || workItem.title)) {
    const rawKey = (workItem.key ?? workItem.title ?? '').trim()
    if (rawKey) {
      return {
        key: `issue:work-item:${rawKey.toUpperCase()}`,
        label: formatIssueGroupLabel(rawKey, workItem.key ? workItem.title : undefined)
      }
    }
  }

  if (typeof worktree.linkedIssue === 'number' && Number.isFinite(worktree.linkedIssue)) {
    return {
      key: `issue:github:${worktree.linkedIssue}`,
      label: `#${worktree.linkedIssue}`
    }
  }

  if (typeof worktree.linkedGitLabIssue === 'number' && Number.isFinite(worktree.linkedGitLabIssue)) {
    return {
      key: `issue:gitlab:${worktree.linkedGitLabIssue}`,
      label: `#${worktree.linkedGitLabIssue}`
    }
  }

  return {
    key: NO_ISSUE_GROUP_KEY,
    label: 'No issue'
  }
}
