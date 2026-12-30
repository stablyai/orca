import { hydrateRepoDisplayName } from './repo-display-name'
import type { Repo } from './repo-types'

export function sanitizeRepoUpstream(value: unknown): Repo['upstream'] | undefined {
  if (value === null) {
    return null
  }
  if (!value || typeof value !== 'object') {
    return undefined
  }
  const candidate: { owner?: unknown; repo?: unknown; host?: unknown } = value
  const owner = typeof candidate.owner === 'string' ? candidate.owner.trim() : ''
  const repo = typeof candidate.repo === 'string' ? candidate.repo.trim() : ''
  if (!owner || !repo) {
    return undefined
  }
  // Preserve upstream host identity to distinguish GHES forks from same-named github.com repos.
  const host = typeof candidate.host === 'string' ? candidate.host.trim() : ''
  return host ? { owner, repo, host } : { owner, repo }
}

/** Repairs the fields UI code reads as strings; saved rows and older hosts can omit them. */
export function normalizeRepoRow(repo: Repo): Repo {
  const displayName = hydrateRepoDisplayName(repo)
  const path = typeof repo.path === 'string' ? repo.path : ''
  const { upstream, ...rest } = repo
  const cleanUpstream = sanitizeRepoUpstream(upstream)
  const upstreamIsClean =
    cleanUpstream === upstream ||
    (!!cleanUpstream &&
      cleanUpstream.owner === upstream?.owner &&
      cleanUpstream.repo === upstream.repo &&
      cleanUpstream.host === upstream.host)
  if (displayName === repo.displayName && path === repo.path && upstreamIsClean) {
    return repo
  }
  return {
    ...rest,
    ...(cleanUpstream === undefined ? {} : { upstream: cleanUpstream }),
    displayName,
    path
  }
}
