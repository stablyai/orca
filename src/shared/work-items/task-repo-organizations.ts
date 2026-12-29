import { splitGitRemoteKey } from '../git/remotes/git-remote-identity'
import { normalizeForgeWebHost } from '../git/remotes/git-remote-host-alias'
import { getPublicForgeProviderForHost } from '../git/remotes/public-forge-host'
import { getProjectProviderIdentity } from '../project/host-setup/project-host-setup-projection'
import { getTaskRepoProjectKey, type TaskRepo } from './task-repo-selection'

export type TaskRepoOrganization<T extends TaskRepo = TaskRepo> = {
  key: string
  label: string
  repos: T[]
}

type OrganizationIdentity = { host: string; owner: string }

function getTaskRepoOrganizationIdentity(repo: TaskRepo): OrganizationIdentity | null {
  const github = getProjectProviderIdentity(repo)
  if (github) {
    return { host: (github.host ?? 'github.com').toLowerCase(), owner: github.owner }
  }
  const canonicalKey = repo.gitRemoteIdentity?.canonicalKey
  const remote = splitGitRemoteKey(canonicalKey, normalizeForgeWebHost)
  const ownerEnd = remote?.tail.indexOf('/') ?? -1
  if (!remote || ownerEnd <= 0) {
    return null
  }
  // Only GitHub and GitLab repos list tasks; a host we don't know may be a self-hosted GitLab.
  const forge = getPublicForgeProviderForHost(remote.host)
  if (forge && forge !== 'github' && forge !== 'gitlab') {
    return null
  }
  // The split lowercases, so read the name to show from the key itself.
  const owner = canonicalKey?.trim().split('/')[1]
  return { host: remote.host, owner: owner || remote.tail.slice(0, ownerEnd) }
}

/** The GitHub owners and top-level GitLab groups to choose between; empty when there is no choice. */
export function getTaskRepoOrganizations<T extends TaskRepo>(
  repos: readonly T[]
): TaskRepoOrganization<T>[] {
  const byKey = new Map<string, OrganizationIdentity & { repos: T[] }>()
  for (const repo of repos) {
    const identity = getTaskRepoOrganizationIdentity(repo)
    if (!identity) {
      continue
    }
    const key = `${identity.host}/${identity.owner.toLowerCase()}`
    const current = byKey.get(key)
    if (current) {
      current.repos.push(repo)
    } else {
      byKey.set(key, { ...identity, repos: [repo] })
    }
  }
  if (byKey.size < 2) {
    return []
  }
  const hostsByOwner = new Map<string, number>()
  for (const { owner } of byKey.values()) {
    const name = owner.toLowerCase()
    hostsByOwner.set(name, (hostsByOwner.get(name) ?? 0) + 1)
  }
  return [...byKey]
    .map(([key, { host, owner, repos: owned }]) => ({
      key,
      label: hostsByOwner.get(owner.toLowerCase()) === 1 ? owner : `${owner} (${host})`,
      repos: owned
    }))
    .sort((a, b) => a.label.localeCompare(b.label))
}

/** The organization whose projects are all selected, with nothing else selected. */
export function getSelectedTaskRepoOrganization<T extends TaskRepo>(
  organizations: readonly TaskRepoOrganization<T>[],
  selection: ReadonlySet<string>
): TaskRepoOrganization<T> | null {
  if (selection.size === 0) {
    return null
  }
  return (
    organizations.find(({ repos }) => {
      const selected = repos.filter((repo) => selection.has(repo.id))
      // One project can be checked out on several hosts; any of its checkouts selects it.
      const selectedProjects = new Set(selected.map(getTaskRepoProjectKey))
      return (
        selected.length === selection.size &&
        repos.every((repo) => selectedProjects.has(getTaskRepoProjectKey(repo)))
      )
    }) ?? null
  )
}
