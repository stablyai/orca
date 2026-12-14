import { describe, expect, it } from 'vitest'
import {
  hiddenProjectRowFacts,
  indexHiddenProjects,
  type HiddenProjects
} from '../project/catalog/hidden-projects'
import type { Repo } from '../repository/repo-types'
import { cloneDefaultWorkspaceStatuses } from '../workspace/status/workspace-statuses'
import {
  NO_WORKSPACE_ROW_FILTERS,
  type WorkspaceRowFactReader
} from '../workspace-view/workspace-row-filters'
import { getWorktreeHostIdentity } from '../worktree/host-qualified-identity'
import type { WorktreeLineage } from '../worktree/lineage-types'
import type { Worktree } from '../worktree/types'
import { selectVisibleSidebarWorktrees } from './selection/visible-worktrees'
import { planSidebarRows } from './sidebar-row-plan'

const BOX = { connectionId: 'box' }
const repo = (id: string, extra: Partial<Repo> = {}): Repo => ({
  id,
  path: `/src/${id}`,
  displayName: id,
  badgeColor: '#000000',
  addedAt: 0,
  ...extra
})
const worktree = (id: string, repoId: string, extra: Partial<Worktree> = {}): Worktree => ({
  id,
  instanceId: `${id}-instance`,
  repoId,
  path: `/wt/${id}`,
  branch: `refs/heads/${id}`,
  head: 'abc',
  isBare: false,
  isMainWorktree: false,
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  comment: '',
  isUnread: false,
  isPinned: false,
  displayName: id,
  sortOrder: 0,
  lastActivityAt: 0,
  ...extra
})
const lineageUnder = (child: Worktree, parent: Worktree): WorktreeLineage => ({
  worktreeId: child.id,
  worktreeInstanceId: child.instanceId ?? '',
  parentWorktreeId: parent.id,
  parentWorktreeInstanceId: parent.instanceId ?? '',
  origin: 'cli',
  capture: { source: 'explicit-cli-flag', confidence: 'explicit' },
  createdAt: 0
})

function rowFacts(hiddenProjects: HiddenProjects): WorkspaceRowFactReader<Worktree> {
  return {
    isArchived: () => false,
    ...hiddenProjectRowFacts(hiddenProjects),
    isFolderWorkspace: () => false,
    repoId: (row) => row.repoId,
    hostId: (row) => row.hostId ?? 'local',
    isOtherClient: () => false,
    isDefaultBranch: () => false,
    isAutomationCreated: () => false,
    isCliCreated: () => false,
    isDetachedHead: () => false,
    isMainWorktree: (row) => row.isMainWorktree,
    isSleeping: () => false
  }
}

/** The sidebar as the user sees it: project headers, then each row indented by its nesting depth. */
function renderedSidebar(
  repos: Repo[],
  rows: Worktree[],
  parentOf: [Worktree, Worktree][],
  filterRepoIds: readonly string[] = []
) {
  const lineageById = Object.fromEntries(
    parentOf.map(([child, parent]) => [child.id, lineageUnder(child, parent)])
  )
  const hiddenProjects = indexHiddenProjects(repos, 'local')
  const visible = selectVisibleSidebarWorktrees({
    rows,
    ancestorByIdentity: new Map(rows.map((row) => [getWorktreeHostIdentity(row), row])),
    rankOf: () => undefined,
    filters: { ...NO_WORKSPACE_ROW_FILTERS, filterRepoIds },
    facts: rowFacts(hiddenProjects),
    worktreeLineageById: lineageById,
    isFolderProjectAnchor: hiddenProjects.isFolderProjectAnchor,
    filterRepoIds
  })
  return planSidebarRows({
    groupBy: 'repo',
    sortBy: 'smart',
    worktrees: visible,
    repoMap: new Map(repos.map((entry) => [entry.id, entry])),
    repos,
    prGroupOf: () => 'in-progress',
    workspaceStatuses: cloneDefaultWorkspaceStatuses(),
    projectOrderBy: 'manual',
    lineageById,
    worktreeMap: new Map(rows.map((row) => [row.id, row])),
    nestLineage: true,
    projectGroups: [],
    placeholderRepoIds: new Set(),
    importedWorktreesByRepo: new Map(),
    newExternalWorktreesInboxByRepo: new Map(),
    pendingCreations: [],
    folderWorkspaces: [],
    defaultHostId: 'local',
    pinnedDisplayPolicy: 'single-location',
    filterRepoIds,
    hiddenProjects
  })
    .render(new Set())
    .flatMap((row) => {
      switch (row.type) {
        case 'header':
          return [`header ${row.repo?.id ?? row.key}`]
        case 'item':
          return [`${'  '.repeat(row.depth)}item ${row.worktree.id}`]
        case 'folder-workspace':
        case 'imported-worktrees-card':
        case 'new-external-worktrees-inbox':
        case 'pending-creation':
        case 'project-window-marker':
          return []
      }
    })
}

it('preserves visible lineage when the selected project is hidden', () => {
  const parent = worktree('parent', 'visible')
  const child = worktree('child', 'visible')
  expect(
    renderedSidebar(
      [repo('hidden', { hiddenAt: 1 }), repo('visible')],
      [worktree('hidden-main', 'hidden'), parent, child],
      [[child, parent]],
      ['hidden']
    )
  ).toEqual(['header visible', 'item parent', '  item child'])
})

// A plain folder project's checkout is the parent; the Git project's checkouts nest under it (#64345).
describe('a hidden project nested under a folder project', () => {
  const notesMain = worktree('notes-main', 'notes', { isMainWorktree: true })
  const appMain = worktree('app-main', 'app', { isMainWorktree: true })
  const appFeature = worktree('app-feature', 'app')
  const rows = [notesMain, appMain, appFeature]
  const nesting: [Worktree, Worktree][] = [
    [appMain, notesMain],
    [appFeature, notesMain]
  ]
  const underNotes = ['header notes', 'item notes-main', '  item app-main', '  item app-feature']

  it('keeps its checkouts listed under the folder', () => {
    expect(
      renderedSidebar(
        [repo('notes', { kind: 'folder' }), repo('app', { kind: 'git', hiddenAt: 1 })],
        rows,
        nesting
      )
    ).toEqual(underNotes)
  })

  it('nests them the same way while the project is shown', () => {
    expect(
      renderedSidebar(
        [repo('notes', { kind: 'folder' }), repo('app', { kind: 'git' })],
        rows,
        nesting
      )
    ).toEqual(underNotes)
  })

  it('anchors only on the host where the project is a folder', () => {
    const boxNotesMain = worktree('box-notes-main', 'notes', {
      isMainWorktree: true,
      hostId: 'ssh:box'
    })
    const boxAppMain = worktree('box-app-main', 'app', { isMainWorktree: true, hostId: 'ssh:box' })
    expect(
      renderedSidebar(
        [
          repo('notes', { kind: 'folder' }),
          repo('notes', { ...BOX, kind: 'git' }),
          repo('app', { kind: 'git', hiddenAt: 1 }),
          repo('app', { ...BOX, kind: 'git', hiddenAt: 1 })
        ],
        [...rows, boxNotesMain, boxAppMain],
        [...nesting, [boxAppMain, boxNotesMain]]
      )
    ).toEqual([...underNotes, 'item box-notes-main'])
  })
})

class CountingParentIdentities extends Map<string, string> {
  reads = 0

  override get(identity: string): string | undefined {
    this.reads += 1
    return super.get(identity)
  }
}

// One list read walks each parent link once, however deep the nesting: O(rows), not O(rows x depth).
it('reads each parent link once for a deep chain below a folder project', () => {
  const depth = 2000
  const notesMain = worktree('notes-main', 'notes', { isMainWorktree: true })
  const chain = Array.from({ length: depth }, (_, i) => worktree(`app-${i}`, 'app'))
  const parents = new CountingParentIdentities(
    chain.map((row, i) => [
      getWorktreeHostIdentity(row),
      getWorktreeHostIdentity(i === 0 ? notesMain : chain[i - 1])
    ])
  )
  const hiddenProjects = indexHiddenProjects(
    [repo('notes', { kind: 'folder' }), repo('app', { kind: 'git', hiddenAt: 1 })],
    'local'
  )
  // Deepest first, so the first read walks the whole chain.
  const rows = [...chain.toReversed(), notesMain]
  const visible = selectVisibleSidebarWorktrees({
    rows,
    ancestorByIdentity: new Map(rows.map((row) => [getWorktreeHostIdentity(row), row])),
    rankOf: () => undefined,
    filters: NO_WORKSPACE_ROW_FILTERS,
    facts: rowFacts(hiddenProjects),
    worktreeLineageById: {},
    lineageParentIdentities: parents,
    isFolderProjectAnchor: hiddenProjects.isFolderProjectAnchor,
    filterRepoIds: [],
    injectLineageAncestors: false
  })
  expect(visible).toHaveLength(depth + 1)
  expect(parents.reads).toBeLessThanOrEqual(depth + 1)
})
