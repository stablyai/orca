import { getPublicForgeProviderForHost } from '../git/remotes/public-forge-host'
import { parseGitLabIssueOrMRLink } from '../new-workspace/gitlab-links'
import type { GitLabProjectRef } from '../gitlab/gitlab-types'
import { normalizeGitRemoteUrl, splitGitRemoteKey } from '../git/remotes/git-remote-identity'
import {
  foldGitHubWwwRemoteHost,
  normalizeGitLabRemoteHost
} from '../git/remotes/git-remote-host-alias'
import { parseSavedGitHubItemLink } from '../github/repositories/links'
import type { TaskRepo } from './task-repo-selection'

// A missing URL permits a number-only match. A malformed one proves nothing across registrations.
export function repositoryUrlScope(
  provider: 'github' | 'gitlab',
  { url, type, number }: { url?: string; type: string; number: number }
): string | null {
  if (url == null || url === '') {
    return ''
  }
  if (typeof url !== 'string') {
    return null
  }
  const scheme = /^\s*http:/i.test(url) ? 'http' : 'https'
  if (provider === 'github') {
    const link = parseSavedGitHubItemLink(url)
    if (!link || link.type !== type || link.number !== number) {
      return null
    }
    const { host, owner, repo } = link.slug
    return `${scheme}://${host ?? 'github.com'}/${owner}/${repo}`.toLowerCase()
  }
  let link = parseGitLabIssueOrMRLink(url)
  if (!link) {
    // Old GitLab links omitted /-/ and can look like GitHub issues.
    const legacy = url.replace(/\/(issues|merge_requests)\/(?=\d)/i, '/-/$1/')
    link = legacy === url ? null : parseGitLabIssueOrMRLink(legacy)
    const forge = link && getPublicForgeProviderForHost(link.slug.host)
    if (forge && forge !== 'gitlab') {
      return null
    }
  }
  return link && link.type === type && link.number === number
    ? `${scheme}://${link.slug.host}/${link.slug.path}`.toLowerCase()
    : null
}

export function checkoutScope(
  remote: NonNullable<TaskRepo['gitRemoteIdentity']>,
  provider: 'github' | 'gitlab'
): string | undefined {
  if (remote.webOrigin) {
    return (
      remote.webOrigin.replace(/^https?:\/\//, '') +
      remote.canonicalKey.slice(remote.canonicalKey.indexOf('/'))
    )
  }
  const key = normalizeGitRemoteUrl(remote.remoteUrl, {
    keepPort: /^https?:/i.test(remote.remoteUrl)
  })
  return key?.replace(
    /^[^/]+/,
    provider === 'gitlab' ? normalizeGitLabRemoteHost : foldGitHubWwwRemoteHost
  )
}

export function matchesGitLabProject(
  scope: string,
  web: string,
  ssh: boolean,
  { host, path, subfolder }: GitLabProjectRef
): boolean {
  if (!host || typeof host !== 'string' || !path || typeof path !== 'string') {
    return false
  }
  if (subfolder !== undefined && typeof subfolder !== 'string') {
    return false
  }
  const site = normalizeGitLabRemoteHost(host)
  const origin = scope.slice(0, scope.indexOf('/'))
  if (origin !== site && !origin.startsWith(`${site}:`)) {
    return false
  }
  const project = `/${path.toLowerCase()}`
  const urlPath = subfolder ? `/${subfolder.toLowerCase()}${project}` : project
  if (scope !== origin + (ssh ? project : urlPath)) {
    return false
  }
  // An SSH clone may omit a self-hosted GitLab installation's web prefix.
  return (
    !web ||
    web === origin + urlPath ||
    (ssh &&
      !subfolder &&
      site !== 'gitlab.com' &&
      web.startsWith(`${origin}/`) &&
      web.endsWith(project))
  )
}

// A self-hosted SSH clone omits the installation prefix. A suffix can suggest a match, never prove one.
export function gitLabMountProject(repo: TaskRepo, page: string, ref?: GitLabProjectRef) {
  const remote = repo.gitRemoteIdentity
  if (!remote || /^https?:/i.test(remote.remoteUrl)) {
    return
  }
  const project = splitGitRemoteKey(remote.canonicalKey, normalizeGitLabRemoteHost)
  if (!project || getPublicForgeProviderForHost(project.host) || !project.tail.includes('/')) {
    return
  }
  const scheme = page.startsWith('http:') ? 'http' : 'https'
  const origin = remote.webOrigin ?? `${scheme}://${project.host}`
  if (page === `${origin}/${project.tail}` || !page.endsWith(`/${project.tail}`)) {
    return
  }
  if (!page.startsWith(`${origin}/`)) {
    // The catalog's scheme or port may be stale. A competing link can veto a guess, never win it.
    if (!ref) {
      const url = new URL(page)
      const host = origin.replace(/^https?:\/\//, '').replace(/:\d+$/, '')
      if (url.hostname === host && url.pathname !== `/${project.tail}`) {
        return null
      }
    }
    return
  }
  if (ref) {
    const scope = checkoutScope(remote, 'gitlab')?.toLowerCase()
    if (!scope || !matchesGitLabProject(scope, page.replace(/^https?:\/\//, ''), true, ref)) {
      return
    }
    return ref.path
  }
  return project.tail
}

export function mountedGitLabIssueIdentity(
  repo: TaskRepo,
  item: { type: string; number: number; url?: string; projectRef?: GitLabProjectRef | null }
) {
  if (item.type !== 'issue' || !item.projectRef) {
    return null
  }
  const webUrl = repositoryUrlScope('gitlab', item)
  const projectId = webUrl && gitLabMountProject(repo, webUrl, item.projectRef)
  return projectId && webUrl ? { provider: 'gitlab' as const, webUrl, projectId } : null
}
