import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../execution-host/execution-host'
import type { FolderWorkspace } from '../folder-workspaces/folder-workspace-types'
import { indexHiddenProjects } from '../project/catalog/hidden-projects'
import type { ProjectGroup } from '../project/groups/project-group-types'
import type { Repo } from '../repository/repo-types'
import { planSidebarRows } from './sidebar-row-plan'

type RowPlanInputs = Parameters<typeof planSidebarRows>[0]

function group(id: string, parentGroupId: string | null = null, tabOrder = 0): ProjectGroup {
  return {
    id,
    name: id,
    parentPath: null,
    parentGroupId,
    createdFrom: 'manual',
    tabOrder,
    isCollapsed: false,
    color: null,
    createdAt: 1,
    updatedAt: 1
  }
}

function repo(id: string, projectGroupId: string, hidden = false): Repo {
  return {
    id,
    path: `/repos/${id}`,
    displayName: id,
    badgeColor: '#999999',
    addedAt: 1,
    projectGroupId,
    ...(hidden ? { hiddenAt: 1 } : {})
  }
}

function folder(projectGroupId: string): FolderWorkspace {
  return {
    id: `folder-${projectGroupId}`,
    projectGroupId,
    name: projectGroupId,
    folderPath: `/folders/${projectGroupId}`,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    createdAt: 1,
    updatedAt: 1
  }
}

function projectGroupHeaders(
  projectGroups: ProjectGroup[],
  repos: Repo[],
  folderWorkspaces: FolderWorkspace[] = [],
  view: Pick<RowPlanInputs, 'hostScoped' | 'projectGrouping'> & { pinnedRepoIds?: string[] } = {}
): string[] {
  const { pinnedRepoIds = [], ...planView } = view
  const rows = planSidebarRows({
    groupBy: 'repo',
    sortBy: 'manual',
    worktrees: [],
    repoMap: new Map(repos.map((entry) => [entry.id, entry])),
    prGroupOf: () => 'done',
    workspaceStatuses: [],
    projectOrderBy: 'manual',
    lineageById: {},
    worktreeMap: new Map(),
    nestLineage: false,
    projectGroups,
    repos,
    // A listed project without workspaces shows as a placeholder header; a hidden or fully pinned one never does.
    placeholderRepoIds: new Set(
      repos
        .filter((entry) => !entry.hiddenAt && !pinnedRepoIds.includes(entry.id))
        .map((entry) => entry.id)
    ),
    importedWorktreesByRepo: new Map(),
    newExternalWorktreesInboxByRepo: new Map(),
    pendingCreations: [],
    folderWorkspaces,
    defaultHostId: LOCAL_EXECUTION_HOST_ID,
    pinnedDisplayPolicy: 'single-location',
    filterRepoIds: [],
    hiddenProjects: indexHiddenProjects(repos, LOCAL_EXECUTION_HOST_ID),
    ...planView
  }).render(new Set())
  return rows.flatMap((row) =>
    row.type === 'header' && row.projectGroup?.id ? [row.projectGroup.id] : []
  )
}

describe('project groups whose projects are all hidden', () => {
  it('omits the group when every project in it is hidden, and keeps the others', () => {
    const groups = [
      group('all-hidden', null, 0),
      group('one-listed', null, 1),
      group('new', null, 2)
    ]
    const repos = [
      repo('a', 'all-hidden', true),
      repo('b', 'all-hidden', true),
      repo('c', 'one-listed', true),
      repo('d', 'one-listed')
    ]

    expect(projectGroupHeaders(groups, repos)).toEqual(['one-listed', 'new'])
  })

  it('shows the group again, in its place, once one project is unhidden', () => {
    const groups = [group('first', null, 0), group('second', null, 1)]

    expect(projectGroupHeaders(groups, [repo('a', 'first'), repo('b', 'second', true)])).toEqual([
      'first'
    ])
    expect(projectGroupHeaders(groups, [repo('a', 'first'), repo('b', 'second')])).toEqual([
      'first',
      'second'
    ])
  })

  it('judges a nested group by its whole subtree', () => {
    const groups = [group('parent'), group('child', 'parent')]
    const hiddenParent = repo('a', 'parent', true)

    expect(projectGroupHeaders(groups, [hiddenParent, repo('b', 'child')])).toEqual([
      'parent',
      'child'
    ])
    expect(projectGroupHeaders(groups, [hiddenParent, repo('b', 'child', true)])).toEqual([])
    // A just-created child keeps its parent, so it is not promoted to the root.
    expect(projectGroupHeaders(groups, [hiddenParent])).toEqual(['parent', 'child'])
  })

  it('keeps a group that still lists a folder workspace', () => {
    expect(
      projectGroupHeaders([group('folders')], [repo('a', 'folders', true)], [folder('folders')])
    ).toEqual(['folders'])
  })
})

describe("a paired host's group (#22022)", () => {
  const onPeer = <T extends Repo | ProjectGroup>(entry: T) => ({
    ...entry,
    executionHostId: 'runtime:peer' as const
  })
  const peerGroup = (id: string, name: string, parentGroupId: string | null = null) =>
    onPeer({ ...group(id, parentGroupId), name })
  const project = (name: string): NonNullable<RowPlanInputs['projectGrouping']> => ({
    projects: [{ id: name, displayName: name }],
    projectHostSetups: [name, `peer-${name}`].map((repoId) => ({
      id: repoId,
      projectId: name,
      hostId: repoId === name ? LOCAL_EXECUTION_HOST_ID : 'runtime:peer',
      repoId,
      path: `/repos/${repoId}`,
      displayName: name,
      setupMethod: 'imported-existing-folder'
    }))
  })
  const [app, lib] = [project('app'), project('lib')]
  const projectGrouping = {
    projects: [...app.projects, ...lib.projects],
    projectHostSetups: [...app.projectHostSetups, ...lib.projectHostSetups]
  }

  it('is left out only while its twin shows all its projects', () => {
    const groups = [
      group('work'),
      group('tools', 'work'),
      peerGroup('peer-work', 'work'),
      peerGroup('peer-tools', 'tools', 'peer-work'),
      // Same name as a shown group, under another parent.
      peerGroup('peer-root-tools', 'tools'),
      peerGroup('peer-new', 'work')
    ]
    const repos = [
      repo('app', 'tools'),
      onPeer(repo('peer-app', 'peer-tools')),
      repo('lib', 'tools'),
      onPeer(repo('peer-lib', 'peer-root-tools'))
    ]
    const headers = (view: Pick<RowPlanInputs, 'hostScoped'>) =>
      projectGroupHeaders(groups, repos, [], { projectGrouping, ...view }).toSorted()

    expect(headers({})).toEqual(['peer-new', 'peer-root-tools', 'tools', 'work'])
    expect(headers({ hostScoped: true })).toEqual(groups.map(({ id }) => id).toSorted())
  })

  it('stays left out while pinned projects have no row in either group', () => {
    const groups = [peerGroup('peer-tools', 'tools'), group('tools')]
    const shared = [
      repo('app', 'tools'),
      repo('lib', 'tools'),
      onPeer(repo('peer-app', 'peer-tools')),
      onPeer(repo('peer-lib', 'peer-tools'))
    ]
    const headers = (repos: Repo[], pinnedRepoIds: string[]) =>
      projectGroupHeaders(groups, repos, [], { projectGrouping, pinnedRepoIds }).toSorted()

    expect(headers(shared, ['lib', 'peer-lib'])).toEqual(['tools'])
    expect(headers(shared, ['app', 'peer-app', 'lib', 'peer-lib'])).toEqual(['tools'])
    // A pinned project only the peer has keeps the peer's group.
    const withPeerOnly = [...shared, onPeer(repo('peer-only', 'peer-tools'))]
    expect(headers(withPeerOnly, ['peer-only'])).toContain('peer-tools')
  })
})
