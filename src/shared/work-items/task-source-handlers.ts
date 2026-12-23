import {
  foldComparableGitLabHost,
  foldWwwHostAlias,
  normalizeForgeWebHost
} from '../git/remotes/git-remote-host-alias'
import { normalizeGitRemoteUrl } from '../git/remotes/git-remote-identity'
import { getPublicForgeProviderForHost } from '../git/remotes/public-forge-host'
import { isGitHubBackedRepo } from '../project/host-setup/project-host-setup-projection'
import type { Repo } from '../repository/repo-types'
import type { PluginTaskSourceRoutingCandidate, TaskProvider, TaskSourceId } from './task-providers'

export type TaskSourceRepoCandidate = Partial<
  Pick<Repo, 'id' | 'upstream' | 'repoIcon' | 'gitRemoteIdentity'>
>

export type TaskSourceRemoteInfo = {
  remoteUrl: string | null
  canonicalKey: string | null
  hostWithPort: string | null
  rawBareHost: string | null
  bareHost: string | null
  repoPath: string | null
}

/**
 * How a task source handler classifies a repository's git remote:
 * - `match`: the handler explicitly owns this remote.
 * - `fallback`: the handler does not claim it specifically, but can serve it when no handler matches.
 * - `none`: the handler does not consume this remote.
 */
export type TaskSourceRepoMatch = 'match' | 'fallback' | 'none'

export type TaskSourceHandler = {
  readonly id: TaskSourceId
  readonly kind: 'builtin' | 'plugin'
  readonly scope: 'repo' | 'account'
  readonly label: string
  readonly hasDeclaredHosts?: boolean
  readonly isFallback?: boolean
  matchRepo(repo: TaskSourceRepoCandidate, remote: TaskSourceRemoteInfo): TaskSourceRepoMatch
}

export type TaskSourceRepoSelection<R extends TaskSourceRepoCandidate> = {
  consumedRepos: R[]
  matchedBySelf: R[]
  excludedByOtherOwners: R[]
}

export type ResolvedTaskSourceHandlers = {
  matched: TaskSourceHandler[]
  fallbacks: TaskSourceHandler[]
  primaryMatched: TaskSourceHandler | null
}

export type TaskSourceHandlerRegistry = {
  readonly handlers: readonly TaskSourceHandler[]
  get(id: TaskSourceId): TaskSourceHandler | undefined
  resolveForRepos(repos: readonly TaskSourceRepoCandidate[]): ResolvedTaskSourceHandlers
  resolvePreferredSource(options: {
    requestedSource?: TaskSourceId
    defaultSource: TaskSourceId
    preselectedRepoId?: string
    selectedRepos: readonly TaskSourceRepoCandidate[]
  }): TaskSourceId
  selectReposForSource<R extends TaskSourceRepoCandidate>(
    sourceId: TaskSourceId,
    repos: readonly R[]
  ): TaskSourceRepoSelection<R>
}

const GITLAB_HOST_RE = /(?:^|\.)gitlab(?:\.|$)/i

function splitHostAndPath(key: string): { hostWithPort: string | null; repoPath: string | null } {
  const trimmed = key.trim().replace(/\/+$/, '')
  if (!trimmed) {
    return { hostWithPort: null, repoPath: null }
  }
  const slash = trimmed.indexOf('/')
  return {
    hostWithPort: (slash > 0 ? trimmed.slice(0, slash) : trimmed).trim().toLowerCase() || null,
    repoPath: slash > 0 && slash < trimmed.length - 1 ? trimmed.slice(slash + 1) : null
  }
}

/** Extracts normalized remote host/path metadata once so every handler evaluates the same view. */
export function extractTaskSourceRemoteInfo(repo: TaskSourceRepoCandidate): TaskSourceRemoteInfo {
  const remoteUrl = repo.gitRemoteIdentity?.remoteUrl?.trim() || null
  const canonicalKey = repo.gitRemoteIdentity?.canonicalKey?.trim() || null
  const keyForHost =
    (remoteUrl ? normalizeGitRemoteUrl(remoteUrl, { keepPort: true }) : null) ?? canonicalKey
  const { hostWithPort, repoPath } = keyForHost
    ? splitHostAndPath(keyForHost)
    : { hostWithPort: null, repoPath: null }
  const rawBareHost = hostWithPort ? hostWithPort.replace(/:\d+$/, '') : null
  const bareHost = rawBareHost ? normalizeForgeWebHost(foldWwwHostAlias(rawBareHost)) : null
  return { remoteUrl, canonicalKey, hostWithPort, rawBareHost, bareHost, repoPath }
}

export const githubTaskSourceHandler: TaskSourceHandler = {
  id: 'github',
  kind: 'builtin',
  scope: 'repo',
  label: 'GitHub',
  matchRepo: (repo, remote) =>
    isGitHubBackedRepo(repo) ||
    (remote.bareHost !== null && getPublicForgeProviderForHost(remote.bareHost) === 'github')
      ? 'match'
      : 'none'
}

export const gitlabTaskSourceHandler: TaskSourceHandler = {
  id: 'gitlab',
  kind: 'builtin',
  scope: 'repo',
  label: 'GitLab',
  matchRepo(repo, remote) {
    if (!remote.bareHost) {
      return 'none'
    }
    const comparable = foldComparableGitLabHost(remote.bareHost)
    if (comparable === 'gitlab.com' || GITLAB_HOST_RE.test(comparable)) {
      return 'match'
    }
    return !isGitHubBackedRepo(repo) && getPublicForgeProviderForHost(remote.bareHost) === null
      ? 'fallback'
      : 'none'
  }
}

export const linearTaskSourceHandler: TaskSourceHandler = {
  id: 'linear',
  kind: 'builtin',
  scope: 'account',
  label: 'Linear',
  matchRepo: () => 'none'
}

export const jiraTaskSourceHandler: TaskSourceHandler = {
  id: 'jira',
  kind: 'builtin',
  scope: 'account',
  label: 'Jira',
  matchRepo: () => 'none'
}

export const BUILTIN_TASK_SOURCE_HANDLERS: Readonly<Record<TaskProvider, TaskSourceHandler>> = {
  github: githubTaskSourceHandler,
  gitlab: gitlabTaskSourceHandler,
  linear: linearTaskSourceHandler,
  jira: jiraTaskSourceHandler
}

export function createPluginTaskSourceHandler(
  source: PluginTaskSourceRoutingCandidate
): TaskSourceHandler {
  const declaredHosts = (source.repoHosts ?? [])
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean)
  const exactPortHosts = new Set(declaredHosts.filter((host) => host.includes(':')))
  const bareHosts = new Set(declaredHosts.filter((host) => !host.includes(':')))
  const hasDeclaredHosts = declaredHosts.length > 0
  const isFallback = source.fallback === true
  return {
    id: source.sourceKey,
    kind: 'plugin',
    scope: 'repo',
    label: source.title,
    hasDeclaredHosts,
    isFallback,
    matchRepo(_repo, remote) {
      if (remote.hostWithPort && exactPortHosts.has(remote.hostWithPort)) {
        return 'match'
      }
      if (
        (remote.rawBareHost && bareHosts.has(remote.rawBareHost)) ||
        (remote.bareHost && bareHosts.has(remote.bareHost))
      ) {
        return 'match'
      }
      return isFallback ? 'fallback' : 'none'
    }
  }
}

export function createTaskSourceHandlerRegistry(options: {
  visibleTaskProviders: readonly TaskProvider[]
  pluginTaskSources: readonly PluginTaskSourceRoutingCandidate[]
}): TaskSourceHandlerRegistry {
  const handlers: TaskSourceHandler[] = [
    ...options.visibleTaskProviders.map((provider) => BUILTIN_TASK_SOURCE_HANDLERS[provider]),
    ...options.pluginTaskSources.map((source) => createPluginTaskSourceHandler(source))
  ]
  const byId = new Map<TaskSourceId, TaskSourceHandler>(handlers.map((h) => [h.id, h]))

  const resolveForRepos = (
    repos: readonly TaskSourceRepoCandidate[]
  ): ResolvedTaskSourceHandlers => {
    const remotes = repos.map((repo) => ({ repo, remote: extractTaskSourceRemoteInfo(repo) }))
    const matchedScored: { handler: TaskSourceHandler; hits: number; index: number }[] = []
    const fallbackHandlers: TaskSourceHandler[] = []

    handlers.forEach((handler, index) => {
      if (handler.scope !== 'repo') {
        return
      }
      let matchHits = 0
      let fallbackHits = 0
      for (const { repo, remote } of remotes) {
        const verdict = handler.matchRepo(repo, remote)
        if (verdict === 'match') {
          matchHits += 1
        } else if (verdict === 'fallback') {
          fallbackHits += 1
        }
      }
      if (matchHits > 0) {
        matchedScored.push({ handler, hits: matchHits, index })
      } else if (fallbackHits > 0 || (handler.kind === 'plugin' && handler.isFallback)) {
        fallbackHandlers.push(handler)
      }
    })

    // Higher match count wins; on ties, an explicit plugin host declaration takes precedence over built-ins.
    matchedScored.sort(
      (a, b) =>
        b.hits - a.hits ||
        Number(b.handler.kind === 'plugin') - Number(a.handler.kind === 'plugin') ||
        a.index - b.index
    )
    const matched = matchedScored.map((entry) => entry.handler)
    const seen = new Set(matched.map((handler) => handler.id))
    const fallbacks = [...matched, ...fallbackHandlers.filter((handler) => !seen.has(handler.id))]
    return { matched, fallbacks, primaryMatched: matched[0] ?? null }
  }

  const resolvePreferredSource: TaskSourceHandlerRegistry['resolvePreferredSource'] = ({
    requestedSource,
    defaultSource,
    preselectedRepoId,
    selectedRepos
  }) => {
    if (requestedSource) {
      return requestedSource
    }
    if (!preselectedRepoId || selectedRepos.length === 0) {
      return defaultSource
    }
    const defaultHandler = byId.get(defaultSource)
    if (defaultHandler?.scope === 'account') {
      return defaultSource
    }
    const defaultOwnsAny =
      defaultHandler !== undefined &&
      selectedRepos.some(
        (repo) => defaultHandler.matchRepo(repo, extractTaskSourceRemoteInfo(repo)) === 'match'
      )
    if (defaultOwnsAny) {
      return defaultSource
    }
    return resolveForRepos(selectedRepos).primaryMatched?.id ?? defaultSource
  }

  const selectReposForSource = <R extends TaskSourceRepoCandidate>(
    sourceId: TaskSourceId,
    repos: readonly R[]
  ): TaskSourceRepoSelection<R> => {
    const handler = byId.get(sourceId)
    if (!handler || handler.scope === 'account') {
      return { consumedRepos: [...repos], matchedBySelf: [], excludedByOtherOwners: [] }
    }
    const consumedRepos: R[] = []
    const matchedBySelf: R[] = []
    const excludedByOtherOwners: R[] = []

    for (const repo of repos) {
      const remote = extractTaskSourceRemoteInfo(repo)
      const selfMatch = handler.matchRepo(repo, remote)
      if (selfMatch === 'match') {
        matchedBySelf.push(repo)
        consumedRepos.push(repo)
        continue
      }
      const ownedByAnother = handlers.some(
        (other) =>
          other.id !== handler.id &&
          other.scope === 'repo' &&
          other.matchRepo(repo, remote) === 'match'
      )
      if (ownedByAnother) {
        excludedByOtherOwners.push(repo)
        continue
      }
      if (handler.kind === 'plugin') {
        if (!handler.hasDeclaredHosts || handler.isFallback) {
          consumedRepos.push(repo)
        }
      } else {
        consumedRepos.push(repo)
      }
    }
    return { consumedRepos, matchedBySelf, excludedByOtherOwners }
  }

  return {
    handlers,
    get: (id) => byId.get(id),
    resolveForRepos,
    resolvePreferredSource,
    selectReposForSource
  }
}

/** Convenience wrapper: matches plugin task sources to repos via their plugin handlers. */
export function matchPluginTaskSourcesForRepos<T extends PluginTaskSourceRoutingCandidate>(
  repos: readonly TaskSourceRepoCandidate[],
  pluginTaskSources: readonly T[]
): { matched: T[]; fallbacks: T[] } {
  if (pluginTaskSources.length === 0) {
    return { matched: [], fallbacks: [] }
  }
  const byKey = new Map<TaskSourceId, T>(pluginTaskSources.map((s) => [s.sourceKey, s]))
  const resolved = createTaskSourceHandlerRegistry({
    visibleTaskProviders: [],
    pluginTaskSources
  }).resolveForRepos(repos)
  const pick = (list: readonly TaskSourceHandler[]): T[] =>
    list.flatMap((h) => {
      const source = byKey.get(h.id)
      return source ? [source] : []
    })
  return { matched: pick(resolved.matched), fallbacks: pick(resolved.fallbacks) }
}
