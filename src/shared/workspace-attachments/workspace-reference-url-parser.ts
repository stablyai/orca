import { parseJiraIssueUrl } from '../jira/jira-issue-url'
import { parseLinearIssueUrlIntent } from '../linear/links'
import type { WorkspaceAttachment } from '../worktree/types'
import { getPublicForgeProviderForHost } from '../git/remotes/public-forge-host'
import { toGitLabIssueRoutePath } from '../new-workspace/gitlab-links'

// Keep existing saved-reference URL normalization separate from remote-host ownership.
const PUBLIC_REFERENCE_HOSTS = new Set([
  'github.com',
  'gitlab.com',
  'codeberg.org',
  'bitbucket.org',
  'dev.azure.com'
])

const CASE_INSENSITIVE_PATH_PROVIDERS: ReadonlySet<WorkspaceAttachment['provider']> = new Set([
  'github',
  'gitlab',
  'gitea'
])

function referenceHostProvider(host: string): WorkspaceAttachment['provider'] | undefined {
  if (host === 'linear.app') {
    return 'linear'
  }
  return PUBLIC_REFERENCE_HOSTS.has(host)
    ? (getPublicForgeProviderForHost(host) ?? undefined)
    : undefined
}

function referenceUrl(input: string): URL {
  let url: URL
  try {
    url = new URL(input.trim())
  } catch {
    throw new Error('Expected a full reference URL (https://…).')
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Reference URLs must use HTTP or HTTPS and must not contain credentials.')
  }
  url.search = ''
  url.hash = ''
  url.pathname = url.pathname.replace(/\/+$/, '')
  if (url.hostname.startsWith('www.') && referenceHostProvider(url.hostname.slice(4))) {
    url.hostname = url.hostname.slice(4)
  }
  return url
}

function numberedReference(
  url: URL,
  provider: WorkspaceAttachment['provider'],
  type: WorkspaceAttachment['type'],
  path: string,
  rawNumber: string
): WorkspaceAttachment {
  const number = Number(rawNumber)
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw new Error('Reference numbers must be positive safe integers.')
  }
  url.pathname = `${path}/${number}`
  return { provider, type, number, url: url.href }
}

export function canonicalReferencePath(
  provider: WorkspaceAttachment['provider'],
  type: WorkspaceAttachment['type'],
  number: number,
  pathname: string
): string {
  if (provider === 'gitlab') {
    const projectPath = pathname
      .toLowerCase()
      .replace(/(?:\/-)?\/(?:merge_requests|issues|work_items)\/\d+$/, '')
    return `${projectPath}/-/${type === 'mr' ? 'merge_requests' : 'issues'}/${number}`
  }
  return CASE_INSENSITIVE_PATH_PROVIDERS.has(provider) ? pathname.toLowerCase() : pathname
}

export function parseWorkspaceReferenceUrl(
  input: string,
  providerHint?: WorkspaceAttachment['provider']
): WorkspaceAttachment {
  const url = referenceUrl(input)
  const knownProvider = referenceHostProvider(url.hostname)
  const item = parseReferenceRoute(url, knownProvider ?? providerHint, input)
  if (
    (knownProvider && item.provider !== knownProvider) ||
    (providerHint && item.provider !== providerHint)
  ) {
    throw new Error('The reference URL does not match its provider.')
  }
  return item
}

function parseReferenceRoute(
  url: URL,
  providerHint: WorkspaceAttachment['provider'] | undefined,
  input: string
): WorkspaceAttachment {
  const linear = parseLinearIssueUrlIntent(url.href)
  if (linear) {
    url.pathname = `/${linear.organizationUrlKey.toLowerCase()}/issue/${linear.identifier}`
    return {
      provider: 'linear',
      type: 'issue',
      number: 0,
      identifier: linear.identifier,
      linearIdentifier: linear.identifier,
      linearOrganizationUrlKey: linear.organizationUrlKey.toLowerCase(),
      url: url.href
    }
  }
  // Git hosts (and Bitbucket Server /repos/ file views) also serve /browse/KEY-1 paths.
  const jira =
    (!providerHint || providerHint === 'jira') && !url.pathname.includes('/repos/')
      ? parseJiraIssueUrl(input)
      : null
  if (jira) {
    url.pathname = `${jira.sitePath}/browse/${jira.issueKey}`
    return {
      provider: 'jira',
      type: 'issue',
      number: 0,
      identifier: jira.issueKey,
      jiraIdentifier: jira.issueKey,
      url: url.href
    }
  }
  const hostProvider = referenceHostProvider(url.hostname)
  const gitlabScoped =
    /^(\/[^/]+\/.+?)\/-\/(merge_requests|issues|work_items)\/(\d+)(?:\/.*)?$/i.exec(
      toGitLabIssueRoutePath(url.pathname)
    )
  if (gitlabScoped && (!hostProvider || hostProvider === 'gitlab')) {
    const segment = gitlabScoped[2].toLowerCase()
    return numberedReference(
      url,
      'gitlab',
      segment === 'merge_requests' ? 'mr' : 'issue',
      `${gitlabScoped[1]}/-/${segment}`,
      gitlabScoped[3]
    )
  }
  const gitlabLegacy = /^(\/[^/]+\/.+?)\/(merge_requests|issues|work_items)\/(\d+)(?:\/.*)?$/i.exec(
    url.pathname
  )
  if (
    gitlabLegacy &&
    (!hostProvider || hostProvider === 'gitlab') &&
    !gitlabLegacy[1].endsWith('/-')
  ) {
    const segment = gitlabLegacy[2].toLowerCase()
    if (
      segment === 'merge_requests' ||
      segment === 'work_items' ||
      hostProvider === 'gitlab' ||
      providerHint === 'gitlab'
    ) {
      return numberedReference(
        url,
        'gitlab',
        segment === 'merge_requests' ? 'mr' : 'issue',
        `${gitlabLegacy[1]}/${segment}`,
        gitlabLegacy[3]
      )
    }
  }
  const azure = /^(\/.+\/_git\/[^/]+)\/pullrequest\/(\d+)(?:\/.*)?$/.exec(url.pathname)
  if (azure) {
    return numberedReference(url, 'azure-devops', 'pr', `${azure[1]}/pullrequest`, azure[2])
  }
  const bitbucket = /^(\/.+)\/pull-requests\/(\d+)(?:\/.*)?$/.exec(url.pathname)
  if (
    bitbucket &&
    (url.hostname === 'bitbucket.org' ||
      /\/projects\/[^/]+\/repos\/[^/]+$/.test(bitbucket[1]) ||
      providerHint === 'bitbucket')
  ) {
    return numberedReference(url, 'bitbucket', 'pr', `${bitbucket[1]}/pull-requests`, bitbucket[2])
  }
  const git = /^(\/[^/]+\/[^/]+)\/(pull|pulls|issues)\/(\d+)(?:\/.*)?$/.exec(url.pathname)
  if (git && url.hostname !== 'linear.app' && url.hostname !== 'gitlab.com') {
    const provider =
      url.hostname === 'github.com' || git[2] === 'pull'
        ? 'github'
        : url.hostname === 'codeberg.org' || git[2] === 'pulls'
          ? 'gitea'
          : url.hostname === 'bitbucket.org'
            ? 'bitbucket'
            : providerHint
    if (provider === 'github' || provider === 'gitea' || provider === 'bitbucket') {
      if (
        (git[2] === 'pulls' && provider !== 'gitea') ||
        (git[2] === 'pull' && provider !== 'github')
      ) {
        throw new Error('The reference URL does not match its provider.')
      }
      return numberedReference(
        url,
        provider,
        git[2] === 'issues' ? 'issue' : 'pr',
        `${git[1]}/${git[2]}`,
        git[3]
      )
    }
  }
  throw new Error(
    'Unsupported reference URL. Use a PR, MR or issue URL with an identifiable provider route.'
  )
}
