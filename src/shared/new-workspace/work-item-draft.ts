import { parseGitHubIssueOrPRLink } from '../github/repositories/links'
import { toSafeDisplayLine } from '../text/display-text-safety'
import { stripHiddenPromptCharacters } from '../text/prompt-hidden-characters'
import { getWorkspaceSourceProvider, type WorkspaceSourceItemLike } from './workspace-source'

export type WorkItemDraftSource = Pick<
  WorkspaceSourceItemLike,
  'provider' | 'url' | 'linearIdentifier' | 'jiraIdentifier'
> &
  Partial<Pick<WorkspaceSourceItemLike, 'type' | 'title'>>

export function getDefaultWorkItemDraft(item: WorkItemDraftSource): string {
  const { type, title, url } = item
  if (type !== 'issue' || !title || !url) {
    return url
  }
  // GitHub Projects and pasted links can omit the provider.
  const link = parseGitHubIssueOrPRLink(url)
  if (
    link?.type !== 'issue' ||
    getWorkspaceSourceProvider({ ...item, type, title, number: link.number }) !== 'github'
  ) {
    return url
  }
  const line = stripHiddenPromptCharacters(toSafeDisplayLine(title)).text.trim()
  // An external title must not become a command, skill, file mention or CLI flag.
  if (!line || line === url.trim() || /^[/!$@-]/.test(line)) {
    return url
  }
  return `${line}\n${url}`
}
