import { getRuntimePathBasename } from '../file-access/cross-platform-path'
import type { Repo } from './repo-types'

// Saved projects and older hosts can omit the name that Settings search and sidebar initials require.
export function hydrateRepoDisplayName(repo: Repo): string {
  if (typeof repo.displayName === 'string') {
    return repo.displayName
  }
  const basename = typeof repo.path === 'string' ? getRuntimePathBasename(repo.path) : ''
  return basename || (typeof repo.id === 'string' ? repo.id : '')
}
