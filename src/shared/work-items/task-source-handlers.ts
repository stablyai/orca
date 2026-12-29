import { foldComparableGitLabHost } from '../git/remotes/git-remote-host-alias'
import { getPublicForgeProviderForHost } from '../git/remotes/public-forge-host'
import { isGitHubBackedRepo } from '../project/host-setup/project-host-setup-projection'
import type { PluginTaskSourceRoutingCandidate, TaskProvider, TaskSourceId } from './task-providers'
import {
  extractTaskSourceRemoteInfo,
  type TaskSourceRemoteInfo,
  type TaskSourceRepoCandidate
} from './task-source-remote'

export {
  extractTaskSourceRemoteInfo,
  sanitizeRemoteUrlForPlugin,
  type TaskSourceRemoteInfo,
  type TaskSourceRepoCandidate
} from './task-source-remote'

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
    repos: readonly R[],
    options?: { mode?: 'manual' | 'auto' }
  ): TaskSourceRepoSelection<R>
}

const GITLAB_HOST_RE = /(?:^|\.)gitlab(?:\.|$)/i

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
      if (
        (remote.hostWithPort && exactPortHosts.has(remote.hostWithPort)) ||
        (remote.effectiveHostWithPort && exactPortHosts.has(remote.effectiveHostWithPort))
      ) {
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

  const primaryOwnerForRepo = (
    repo: TaskSourceRepoCandidate,
    remote: TaskSourceRemoteInfo
  ): TaskSourceHandler | null => {
    let winner: TaskSourceHandler | null = null
    for (const candidate of handlers) {
      if (candidate.scope !== 'repo' || candidate.matchRepo(repo, remote) !== 'match') {
        continue
      }
      if (!winner || (candidate.kind === 'plugin' && winner.kind !== 'plugin')) {
        winner = candidate
      }
    }
    return winner
  }

  const fallbackOwnerForRepo = (
    repo: TaskSourceRepoCandidate,
    remote: TaskSourceRemoteInfo
  ): TaskSourceHandler | null => {
    for (const candidate of handlers) {
      if (candidate.scope === 'repo' && candidate.matchRepo(repo, remote) === 'fallback') {
        return candidate
      }
    }
    return null
  }

  const selectReposForSource = <R extends TaskSourceRepoCandidate>(
    sourceId: TaskSourceId,
    repos: readonly R[],
    options?: { mode?: 'manual' | 'auto' }
  ): TaskSourceRepoSelection<R> => {
    const handler = byId.get(sourceId)
    if (!handler || handler.scope === 'account') {
      return { consumedRepos: [...repos], matchedBySelf: [], excludedByOtherOwners: [] }
    }
    const consumedRepos: R[] = []
    const matchedBySelf: R[] = []
    const excludedByOtherOwners: R[] = []
    const autoMode = options?.mode === 'auto'

    for (const repo of repos) {
      const remote = extractTaskSourceRemoteInfo(repo)
      const selfMatch = handler.matchRepo(repo, remote)
      const primaryOwner = primaryOwnerForRepo(repo, remote)
      if (selfMatch === 'match') {
        matchedBySelf.push(repo)
        if (!autoMode || primaryOwner?.id === handler.id) {
          consumedRepos.push(repo)
        } else {
          excludedByOtherOwners.push(repo)
        }
        continue
      }
      if (primaryOwner && primaryOwner.id !== handler.id) {
        excludedByOtherOwners.push(repo)
        continue
      }
      if (autoMode) {
        // Automatic routing gives each unmatched repo to at most one fallback owner.
        if (fallbackOwnerForRepo(repo, remote)?.id === handler.id) {
          consumedRepos.push(repo)
        }
      } else if (handler.kind === 'plugin') {
        if (handler.isFallback || !handler.hasDeclaredHosts) {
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
