import { getRuntimePathBasename } from '../file-access/cross-platform-path'
import type { Repo } from './repo-types'

// Saved projects and older hosts can omit or blank the name that Settings search and sidebar initials require.
export function hydrateRepoDisplayName(repo: Repo): string {
  return typeof repo.displayName === 'string' && repo.displayName.trim()
    ? repo.displayName
    : getDefaultRepoDisplayName(repo)
}

export function getDefaultRepoDisplayName(repo: Pick<Repo, 'id' | 'path'>): string {
  const basename = typeof repo.path === 'string' ? getRuntimePathBasename(repo.path) : ''
  return basename || (typeof repo.id === 'string' ? repo.id : '')
}
