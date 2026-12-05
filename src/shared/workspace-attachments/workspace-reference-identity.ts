import { JIRA_ISSUE_KEY_PATTERN } from '../jira/jira-issue-url'
import { parseLinearIssueInput } from '../linear/links'
import { getTaskSourceCacheScope } from '../work-items/task-source-context'
import type { WorkspaceAttachment } from '../worktree/types'
import {
  canonicalReferencePath,
  parseWorkspaceReferenceUrl
} from './workspace-reference-url-parser'

export { parseWorkspaceReferenceUrl }

export type WorkspaceReferenceQuery =
  | { kind: 'url'; identity: string }
  // Self-hosted /owner/repo/issues/N cannot prove GitHub vs Gitea, so match type+host+path only.
  | { kind: 'issue-url'; route: string }
  | { kind: 'issue-key'; identifier: string }

export function getWorkspaceReferenceIdentifier(item: WorkspaceAttachment): string | undefined {
  return item.identifier ?? item.linearIdentifier ?? item.jiraIdentifier
}

function externalUrl(item: WorkspaceAttachment): string | undefined {
  if (item.url) {
    return item.url
  }
  const identity = item.taskSourceContext?.providerIdentity
  const identifier = getWorkspaceReferenceIdentifier(item)
  if (item.provider === 'linear' && item.linearOrganizationUrlKey && identifier) {
    return `https://linear.app/${encodeURIComponent(item.linearOrganizationUrlKey)}/issue/${encodeURIComponent(identifier)}`
  }
  if (!identity || identity.provider !== item.provider) {
    return undefined
  }
  switch (identity.provider) {
    case 'github':
      return `https://${identity.host ?? 'github.com'}/${identity.owner}/${identity.repo}/${item.type === 'pr' ? 'pull' : 'issues'}/${item.number}`
    case 'gitlab':
      return identity.webUrl
        ? `${identity.webUrl.replace(/\/+$/, '')}/-/${item.type === 'mr' ? 'merge_requests' : 'issues'}/${item.number}`
        : undefined
    case 'jira':
      return identity.siteUrl && identifier
        ? `${identity.siteUrl.replace(/\/+$/, '')}/browse/${identifier}`
        : undefined
    case 'linear':
      return undefined
  }
}

/** Provider-proven external identity, or undefined when the source cannot be proven. */
export function getProvenWorkspaceReferenceIdentity(item: WorkspaceAttachment): string | undefined {
  const candidate = externalUrl(item)
  if (candidate) {
    try {
      const parsed = parseWorkspaceReferenceUrl(candidate, item.provider)
      const identifier = getWorkspaceReferenceIdentifier(item)
      if (
        parsed.provider === item.provider &&
        parsed.type === item.type &&
        (parsed.identifier
          ? parsed.identifier === identifier?.toUpperCase()
          : parsed.number === item.number)
      ) {
        const url = new URL(parsed.url!)
        // These hosts route case-insensitively (and GitLab routes both `/-/` and legacy paths); stored URLs keep the user's casing/style.
        const path = canonicalReferencePath(
          parsed.provider,
          parsed.type,
          parsed.number,
          url.pathname
        )
        return JSON.stringify([parsed.provider, parsed.type, url.host, path])
      }
    } catch {
      // Legacy links without a provable source remain removable by their opaque key.
    }
  }
  return undefined
}

export function getWorkspaceReferenceIdentity(item: WorkspaceAttachment): string {
  return (
    getProvenWorkspaceReferenceIdentity(item) ??
    JSON.stringify([
      'legacy',
      item.provider,
      item.type,
      getWorkspaceReferenceIdentifier(item) ?? item.number,
      item.taskSourceContext ? getTaskSourceCacheScope(item.taskSourceContext) : '',
      item.repoId ?? '',
      item.linearWorkspaceId ?? '',
      item.linearOrganizationUrlKey ?? '',
      item.url ?? ''
    ])
  )
}

export function parseWorkspaceReferenceQuery(input: string): WorkspaceReferenceQuery {
  const value = input.trim()
  const linear = parseLinearIssueInput(value)
  if (JIRA_ISSUE_KEY_PATTERN.test(value) || (linear && !value.includes('://'))) {
    return { kind: 'issue-key', identifier: value.toUpperCase() }
  }
  try {
    return {
      kind: 'url',
      identity: getWorkspaceReferenceIdentity(parseWorkspaceReferenceUrl(value))
    }
  } catch (error) {
    try {
      const issue = parseWorkspaceReferenceUrl(value, 'github')
      const route = issue.type === 'issue' ? referenceRoute(issue) : undefined
      if (route) {
        return { kind: 'issue-url', route }
      }
    } catch {
      // Two-segment GitHub-shaped parser failed; try nested-group self-hosted GitLab issue routes.
    }
    try {
      const gitlabIssue = parseWorkspaceReferenceUrl(value, 'gitlab')
      if (gitlabIssue.type === 'issue') {
        return {
          kind: 'url',
          identity: getWorkspaceReferenceIdentity(gitlabIssue)
        }
      }
    } catch {
      // Fall through to throw the original error.
    }
    throw error
  }
}

function referenceRoute(item: WorkspaceAttachment): string | undefined {
  const identity = getProvenWorkspaceReferenceIdentity(item)
  const parsed: unknown = identity ? JSON.parse(identity) : undefined
  if (!Array.isArray(parsed)) {
    return undefined
  }
  const route = parsed.slice(1)
  if (parsed[0] === 'gitlab' && typeof route[2] === 'string') {
    route[2] = route[2].replace(/\/-\/(issues\/\d+)$/, '/$1')
  }
  return JSON.stringify(route)
}

export function matchesWorkspaceReferenceQuery(
  item: WorkspaceAttachment,
  query: WorkspaceReferenceQuery
): boolean {
  if (query.kind === 'url') {
    return getWorkspaceReferenceIdentity(item) === query.identity
  }
  if (query.kind === 'issue-url') {
    return (
      (item.provider === 'github' || item.provider === 'gitea' || item.provider === 'gitlab') &&
      referenceRoute(item) === query.route
    )
  }
  return (
    item.type === 'issue' &&
    getWorkspaceReferenceIdentifier(item)?.toUpperCase() === query.identifier
  )
}
