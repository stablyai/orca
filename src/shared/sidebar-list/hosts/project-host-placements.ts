import type { HostProjectGroups } from './host-project-groups'
import {
  getRepoExecutionHostIdOrDefault,
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import type { Repo } from '../../repository/repo-types'
import type { Worktree } from '../../worktree/types'
import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'
import type { SectionAppendContext } from '../sections/group-sections'
import type { OrderedGroupEntry, WorktreeGroupEntry } from '../sections/worktree-group-entry'
import { getProjectHeaderHostRepos } from './host-labels'

type ProjectHostContext = Pick<
  SectionAppendContext,
  | 'repoMap'
  | 'repoOf'
  | 'defaultHostId'
  | 'importedWorktreesByRepo'
  | 'newExternalWorktreesInboxByRepo'
  | 'pendingByRepo'
>

const EMPTY_REPOS: readonly Repo[] = []

export function getProjectHostRegistrations(
  ctx: ProjectHostContext,
  group: WorktreeGroupEntry
): Map<ExecutionHostId, Repo> | undefined {
  const hasNoticeRepos =
    ctx.importedWorktreesByRepo.size > 0 || ctx.newExternalWorktreesInboxByRepo.size > 0
  return getProjectHeaderHostRepos({
    group,
    repoMap: ctx.repoMap,
    repoOf: ctx.repoOf,
    noticeRepoOf: hasNoticeRepos
      ? (repoId) => {
          const imported = ctx.importedWorktreesByRepo.get(repoId)?.repo
          const inbox = ctx.newExternalWorktreesInboxByRepo.get(repoId)?.repo
          if (imported && inbox) {
            return [imported, inbox]
          }
          if (imported) {
            return [imported]
          }
          return inbox ? [inbox] : EMPTY_REPOS
        }
      : () => EMPTY_REPOS,
    hasPendingCreation:
      ctx.pendingByRepo.size > 0 ? (repoId) => ctx.pendingByRepo.has(repoId) : () => false,
    defaultHostId: ctx.defaultHostId
  })
}

// A merged project's registrations can live under different groups. Keep each lineage with its root.
export function placeProjectsByHost(
  groups: OrderedGroupEntry[],
  ctx: ProjectHostContext & {
    groupIndex: HostProjectGroups
    placeholderRepoIds: ReadonlySet<string>
  },
  displayRootByIdentity: ReadonlyMap<string, Worktree>
): OrderedGroupEntry[] {
  const hostOf = (repo: Repo) => getRepoExecutionHostIdOrDefault(repo, ctx.defaultHostId)
  const groupOf = (repo: Repo) => ctx.groupIndex.repoGroupId(repo) ?? null
  return groups.flatMap((entry): OrderedGroupEntry[] => {
    const [projectKey, group] = entry
    if (!group.repo) {
      return [entry]
    }
    const registrations = getProjectHostRegistrations(ctx, group)
    const placeholders: Repo[] = []
    for (const repoId of group.repoIds) {
      const repo = ctx.placeholderRepoIds.has(repoId) && ctx.repoMap.get(repoId)
      if (repo) {
        placeholders.push(repo)
      }
    }
    if (!registrations && placeholders.length === 0) {
      return [entry]
    }
    const anchorHost = hostOf(group.repo)
    const anchorGroup = groupOf(group.repo)
    const separate = (repo: Repo) => hostOf(repo) !== anchorHost && groupOf(repo) !== anchorGroup
    if (
      !placeholders.some(separate) &&
      !(registrations && [...registrations.values()].some(separate))
    ) {
      return [entry]
    }
    const roots =
      displayRootByIdentity.size === 0
        ? group.items
        : group.items.map(
            (item) => displayRootByIdentity.get(getWorktreeHostIdentity(item)) ?? item
          )
    const rootRepos =
      roots === group.items
        ? registrations
        : getProjectHostRegistrations(ctx, { ...group, items: roots })
    const repos = rootRepos ?? new Map([[anchorHost, group.repo]])
    for (const repo of placeholders) {
      if (!repos.has(hostOf(repo))) {
        repos.set(hostOf(repo), repo)
      }
    }
    const itemsByHost = new Map<ExecutionHostId, Worktree[]>()
    for (let i = 0; i < roots.length; i++) {
      const root = roots[i]
      const hostId = getWorktreeExecutionHostId(root, ctx.repoOf(root), ctx.defaultHostId)
      if (!repos.has(hostId)) {
        return [entry]
      }
      const items = itemsByHost.get(hostId) ?? []
      items.push(group.items[i])
      itemsByHost.set(hostId, items)
    }
    return [...repos].map(([hostId, repo]): OrderedGroupEntry => {
      const items = itemsByHost.get(hostId) ?? []
      const key = hostId === 'local' ? projectKey : `${projectKey}:host:${hostId}`
      return [
        key,
        { ...group, repo, items, activityItems: items, hostPlacement: { projectKey, hostId } }
      ]
    })
  })
}
