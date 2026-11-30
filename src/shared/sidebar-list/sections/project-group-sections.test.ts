import { expect, it } from 'vitest'
import { getProjectGroupHostWorktreeScope } from './project-group-sections'
import type { ProjectGroup } from '../../project/groups/project-group-types'
import type { OrderedGroupEntry } from './worktree-group-entry'

const group = { id: 'g1', name: 'Group', tabOrder: 0 } as ProjectGroup

function entry(repoId: string, hostId: string, projectGroupId: string | null): OrderedGroupEntry {
  return [
    `${repoId}:${hostId}`,
    {
      label: repoId,
      items: [{ id: `${repoId}-${hostId}`, hostId }] as never,
      repoIds: new Set([repoId]),
      repo: { id: repoId, displayName: repoId, path: '', projectGroupId }
    }
  ] as unknown as OrderedGroupEntry
}

it('gives a project group header the hosts of its own projects, including when collapsed', () => {
  const scope = getProjectGroupHostWorktreeScope({
    projectGroup: group,
    orderedGroups: [entry('a', 'local', null), entry('b', 'ssh:box', 'g1')],
    projectGroups: [group],
    folderWorkspaces: [],
    repoOf: () => undefined,
    defaultHostId: 'local'
  })

  expect([...(scope.hostWorktreeCounts ?? [])]).toEqual([['ssh:box', 1]])
  expect([...(scope.hostWorktreeIds ?? [])]).toEqual([['ssh:box', ['b-ssh:box']]])
})
