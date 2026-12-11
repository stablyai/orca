import type { BotChatTreeRead } from './bot-chat-tree'
import { parseJiraIssueUrl, type ParsedJiraIssueUrl } from '../jira/jira-issue-url'
import { getWorkspaceAttachments } from '../workspace-attachments/workspace-attachments'
import { isWorktreeRetiredByRemoval } from '../worktree/removal/removal-visibility'
import type { Worktree } from '../worktree/types'

/** One instance per issue on this site; null records an ambiguous match. */
export function jiraWorkspaceRoots(
  rows: readonly Worktree[],
  site: Pick<ParsedJiraIssueUrl, 'origin' | 'sitePath'>
): Map<string, string | null> {
  const roots = new Map<string, string | null>()
  for (const row of rows) {
    if (
      !row.instanceId ||
      row.isArchived ||
      row.isMainWorktree ||
      (row.botOwner && !row.botOwner.released) ||
      isWorktreeRetiredByRemoval(row)
    ) {
      continue
    }
    const issues = new Set<string>()
    for (const item of getWorkspaceAttachments(row)) {
      const url =
        item.provider === 'jira' && item.type === 'issue' && item.url
          ? parseJiraIssueUrl(item.url)
          : null
      if (url?.origin === site.origin && url.sitePath === site.sitePath) {
        issues.add(url.issueKey)
      }
    }
    for (const issue of issues) {
      roots.set(issue, issues.size > 1 || roots.has(issue) ? null : row.instanceId)
    }
  }
  return roots
}

export function ticketChatIssue(title: string): string | undefined {
  return title.match(/^([A-Z][A-Z0-9_]*-\d+): /)?.[1]
}

/** A folded row can keep an accepted link only while its current project still uniquely matches it. */
export function keptJiraWorkspaceLinks(tree: BotChatTreeRead, projectRoots: readonly Worktree[]) {
  const scope = tree.workspaceLinkScope
  if (!scope || !tree.workspaceLinks?.length) {
    return []
  }
  const roots = jiraWorkspaceRoots(
    projectRoots.filter((row) => row.repoId === scope.repoId),
    scope
  )
  const issues = new Map(tree.chats.map((chat) => [chat.chatId, ticketChatIssue(chat.title)]))
  return tree.workspaceLinks.filter((link) => {
    const issue = issues.get(link.chatId)
    return issue !== undefined && roots.get(issue) === link.instanceId
  })
}
