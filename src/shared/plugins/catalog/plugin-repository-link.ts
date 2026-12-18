import {
  isOfficialOrganizationGitSource,
  isSameGitRepository,
  parseGitRepositoryIdentity,
  splitQualifiedPluginKey
} from './plugin-marketplace'
import { COMMUNITY_MARKETPLACE_GIT_SOURCE } from './plugin-install-link'
import { gitUrlPluginPublisher } from '../installation/plugin-publisher-derivation'

const LINKABLE_GIT_HOSTS = new Set(['github.com', 'gitlab.com'])
// Why any name of these characters but `.` and `..`: repositories such as `.github` exist.
const PATH_SEGMENT_RE = /^(?!\.\.?$)[\w.-]+$/

/** The web page of the git repository Topo installs a plugin from, built by Topo itself; null
 *  unless it is on github.com or gitlab.com. Why: plugin- and catalog-supplied URLs are never
 *  opened, so a listing cannot turn its page into a link to anywhere. */
export function pluginRepositoryPageUrl(gitUrl: string): string | null {
  const identity = parseGitRepositoryIdentity(gitUrl)
  if (!identity || !LINKABLE_GIT_HOSTS.has(identity.host)) {
    return null
  }
  const segments = identity.path.split('/')
  if (!segments.every((segment) => PATH_SEGMENT_RE.test(segment))) {
    return null
  }
  return `https://${identity.host}/${segments.join('/')}`
}

/** Which host a page from `pluginRepositoryPageUrl` is on, as its name reads. */
export function pluginRepositoryHostName(pageUrl: string): 'GitHub' | 'GitLab' {
  return pageUrl.startsWith('https://gitlab.com/') ? 'GitLab' : 'GitHub'
}

const COMMIT_RE = /^[0-9a-f]{40}$/

type PluginSourceAtCommit = { gitUrl: string; commit: string; path?: string }

/** A host page for the plugin's folder at an exact source commit; built like
 *  `pluginRepositoryPageUrl`, so a listing cannot point it elsewhere. */
function pluginSourcePageUrl(
  source: PluginSourceAtCommit,
  page: 'tree' | 'commits'
): string | null {
  const repository = pluginRepositoryPageUrl(source.gitUrl)
  if (!repository || !COMMIT_RE.test(source.commit)) {
    return null
  }
  const pathSegments = source.path ? source.path.split('/') : []
  if (!pathSegments.every((segment) => PATH_SEGMENT_RE.test(segment))) {
    return null
  }
  const route = pluginRepositoryHostName(repository) === 'GitLab' ? `-/${page}` : page
  return [repository, route, source.commit, ...pathSegments].join('/')
}

/** The plugin's folder at its source commit, where the host renders its README. */
export function pluginReadmePageUrl(source: PluginSourceAtCommit): string | null {
  const page = pluginSourcePageUrl(source, 'tree')
  return page && `${page}#readme`
}

/** The history of the plugin's folder up to its source commit. Why the commit, not the ref: a
 *  mirror tag has slashes the host would read as a path, and the commit is what was reviewed. */
export function pluginSourceHistoryUrl(source: PluginSourceAtCommit): string | null {
  return pluginSourcePageUrl(source, 'commits')
}

/** The repository an install records from a release: its catalog claim, unless its source is gone. */
export function releaseAuthorRepository(release?: {
  repository?: string
  sourceUnavailable?: true
}): string | undefined {
  return release?.sourceUnavailable ? undefined : release?.repository
}

/** The catalog's repository claim when its namespace matches; otherwise the fetch source.
 *  Neither the claim nor a matching namespace establishes who authored the plugin. */
export function pluginListingRepositoryUrl(listing: {
  pluginKey: string
  source: { url: string }
  release?: { repository?: string; sourceUnavailable?: true }
}): string {
  const authored = releaseAuthorRepository(listing.release)
  if (
    authored &&
    pluginRepositoryPageUrl(authored) &&
    gitUrlPluginPublisher(authored) === splitQualifiedPluginKey(listing.pluginKey)?.publisher
  ) {
    return authored
  }
  return listing.source.url
}

/** Topo's own reading of a Git URL: `host/owner/repo` plus the owner, never the manifest's claim. */
export function pluginRepositoryOrigin(
  url: string,
  path?: string
): { owner: string; repository: string } | null {
  const identity = parseGitRepositoryIdentity(url)
  if (!identity) {
    return null
  }
  const repository = `${identity.host}/${identity.path}`
  return { owner: identity.owner, repository: path ? `${repository} (${path})` : repository }
}

/** Who an install confirmation asks the reader to trust: the repository owner Topo parsed, else
 *  the publisher. Why the community catalog's Topo-hosted sources name the publisher: Topo mirrors
 *  community plugins there, so the owner would read stablyai; any other catalog cannot use an
 *  Topo repository to put a publisher of its choosing in the prompt. */
export function pluginInstallTrustee(source: {
  url: string
  publisher: string | null
  catalogUrl: string | null
}): string | null {
  const { url, publisher, catalogUrl } = source
  if (
    publisher &&
    catalogUrl &&
    isSameGitRepository(catalogUrl, COMMUNITY_MARKETPLACE_GIT_SOURCE.url) &&
    isOfficialOrganizationGitSource(url)
  ) {
    return publisher
  }
  return pluginRepositoryOrigin(url)?.owner ?? publisher
}
