import { isRepoOnCatalogHost } from '../execution-host/execution-host'
import { isWslUncPath } from '../file-access/wsl-paths'
import { normalizeGitRemoteUrl } from '../git/remotes/git-remote-identity'
import type { Repo } from '../repository/repo-types'

export type CnbTaskQuery = {
  repoId: string
  project: string
  kind: 'issues' | 'pulls'
  state: 'open' | 'closed'
  page: number
}

export type CnbTaskPage = {
  project: string
  total: number
  items: { number: string; title: string; author: string; url: string }[]
}

export const CNB_PAGE_SIZE = 20

export function localCnbProject(
  repo: Pick<Repo, 'path' | 'kind' | 'connectionId' | 'executionHostId' | 'gitRemoteIdentity'>
): string | null {
  if (repo.kind === 'folder' || !isRepoOnCatalogHost(repo) || isWslUncPath(repo.path)) {
    return null
  }
  const url = repo.gitRemoteIdentity?.remoteUrl
  if (!url || !/^(?:https:\/\/|ssh:\/\/|(?:git@)?cnb\.cool:)/i.test(url)) {
    return null
  }
  const key = normalizeGitRemoteUrl(url)
  if (!key?.startsWith('cnb.cool/')) {
    return null
  }
  const path = key.slice('cnb.cool/'.length)
  const parts = path.split('/')
  return parts.length >= 2 && parts.every((part) => /^[\w][\w.-]*$/.test(part)) ? path : null
}
