import {
  getRepoExecutionHostId,
  getRepoSshConnectionId,
  normalizeExecutionHostId,
  normalizeHostPart,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import type { Repo } from '../../repository/repo-types'
import type { ProjectGroup } from './project-group-types'

// null pins the project at the root even if the server has its own membership.
export type ProjectGroupMembershipOverride = {
  hostId: ExecutionHostId
  repoId: string
  connectionId?: string
  groupId: string | null
  groupHostId?: ExecutionHostId
  order?: number
}

export type MembershipWrite = {
  expected: ProjectGroupMembershipOverride[]
  entries: ProjectGroupMembershipOverride[]
}

export type SaveSidebarMemberships = (
  write: MembershipWrite
) => Promise<{ saved: boolean; entries: ProjectGroupMembershipOverride[] }>

function key(host: string, repo: string, connection?: string | null): string {
  return JSON.stringify([host, repo, normalizeHostPart(connection)])
}

export function matchesMembership(entry: ProjectGroupMembershipOverride, repo: Repo): boolean {
  return (
    entry.repoId === repo.id &&
    entry.hostId === getRepoExecutionHostId(repo) &&
    (entry.connectionId ?? null) === getRepoSshConnectionId(repo)
  )
}

export function normalizeProjectGroupMembershipOverrides(
  value: unknown
): ProjectGroupMembershipOverride[] {
  if (!Array.isArray(value)) {
    return []
  }
  const entries = new Map<string, ProjectGroupMembershipOverride>()
  for (const candidate of value) {
    if (!candidate || typeof candidate !== 'object') {
      continue
    }
    const raw: Record<string, unknown> = candidate
    const hostId = typeof raw.hostId === 'string' && normalizeExecutionHostId(raw.hostId)
    const repoId = typeof raw.repoId === 'string' && raw.repoId.trim()
    const groupId = typeof raw.groupId === 'string' ? raw.groupId.trim() : null
    const groupHostId =
      typeof raw.groupHostId === 'string' && normalizeExecutionHostId(raw.groupHostId)
    const connectionId = typeof raw.connectionId === 'string' && normalizeHostPart(raw.connectionId)
    if (
      !hostId ||
      !repoId ||
      (raw.groupId !== null && (!groupId || !groupHostId)) ||
      (raw.connectionId !== undefined && !connectionId)
    ) {
      continue
    }
    entries.set(key(hostId, repoId, connectionId || null), {
      hostId,
      repoId,
      groupId,
      ...(groupId && groupHostId ? { groupHostId } : {}),
      ...(connectionId ? { connectionId } : {}),
      ...(typeof raw.order === 'number' && Number.isFinite(raw.order) ? { order: raw.order } : {})
    })
  }
  return [...entries.values()]
}

// Project only the sidebar view. A missing destination leaves the original row intact.
export function sidebarRepos(state: {
  repos: readonly Repo[]
  projectGroups: readonly ProjectGroup[]
  projectGroupMembershipOverrides?: readonly ProjectGroupMembershipOverride[]
}): readonly Repo[] {
  const { repos, projectGroups, projectGroupMembershipOverrides: overrides } = state
  if (!overrides?.length) {
    return repos
  }
  const owners = new Set<string>()
  for (const group of projectGroups) {
    owners.add(key(getRepoExecutionHostId(group), group.id))
  }
  const byRow = new Map(
    overrides.map((entry) => [key(entry.hostId, entry.repoId, entry.connectionId), entry])
  )
  return repos.map((repo) => {
    const entry = byRow.get(
      key(getRepoExecutionHostId(repo), repo.id, getRepoSshConnectionId(repo))
    )
    if (
      !entry ||
      (entry.groupId && (!entry.groupHostId || !owners.has(key(entry.groupHostId, entry.groupId))))
    ) {
      return repo
    }
    return { ...repo, projectGroupId: entry.groupId, projectGroupOrder: entry.order }
  })
}
