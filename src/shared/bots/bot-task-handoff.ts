import { parseGitHubIssueOrPRLink } from '../github/repositories/links'
import type { WorkspaceAttachment } from '../worktree/types'

// The message a bot gets for a task sent from a tracker: its link and the user's note, never the
// tracker's own prose, which anyone outside could have written.
type NumberedTask = { url: string; number: number }
type KeyedTask = { url: string; identifier: string }

export type BotTask =
  | ({ provider: 'github' } & NumberedTask)
  | ({ provider: 'gitlab'; kind: 'issue' | 'mr' } & NumberedTask)
  | ({ provider: 'gitea'; kind: 'issue' | 'pr' } & NumberedTask)
  | ({ provider: 'linear' } & KeyedTask)
  | ({ provider: 'jira' } & KeyedTask)

const TASK_IDENTIFIER = /^[A-Za-z][A-Za-z0-9_]*-\d+$/

/** The task as a workspace link, so it is named the way links are: Issue #123, MR !45 or ABC-123. */
export function botTaskAttachment(task: BotTask): WorkspaceAttachment {
  if ('identifier' in task) {
    return { provider: task.provider, type: 'issue', number: 0, identifier: task.identifier }
  }
  const type = 'kind' in task ? task.kind : (parseGitHubIssueOrPRLink(task.url)?.type ?? 'issue')
  return { provider: task.provider, type, number: task.number }
}

function taskUrl(raw: string): URL | null {
  // Not URL.canParse: phones load this module, and WebKit lacks it before iOS 17.
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  const web = url.protocol === 'https:' || url.protocol === 'http:'
  return web && !url.username && !url.password ? url : null
}

/** Null for a task whose link or identifier can't be passed on safely. */
export function formatBotTaskHandoff(task: BotTask, note: string): string | null {
  const url = taskUrl(task.url)
  if (!url || ('identifier' in task && !TASK_IDENTIFIER.test(task.identifier))) {
    return null
  }
  const link = task.provider === 'linear' ? `${task.identifier} ${url.href}` : url.href
  const trimmed = note.trim()
  return trimmed ? `${link}\n\n${trimmed}` : link
}
