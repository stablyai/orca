import { describe, expect, it } from 'vitest'
import type { Repo } from '../repository/repo-types'
import { cloneDefaultWorkspaceStatuses } from '../workspace/status/workspace-statuses'
import type { DetectedWorktree, Worktree } from '../worktree/types'
import { planSidebarRows, type SidebarRowPlanInputs } from './sidebar-row-plan'

const repo = (id: string): Repo => ({
  id,
  path: `/src/${id}`,
  displayName: id,
  badgeColor: '#000000',
  addedAt: 0
})

const worktree = (id: string, repoId: string): Worktree => ({
  id,
  instanceId: `${id}-instance`,
  repoId,
  path: `/wt/${id}`,
  branch: `refs/heads/${id}`,
  head: 'abc',
  isBare: false,
  isMainWorktree: true,
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  comment: '',
  isUnread: false,
  isPinned: false,
  displayName: id,
  sortOrder: 0,
  lastActivityAt: 0
})

const detected = (row: Worktree): DetectedWorktree => ({
  ...row,
  ownership: 'external',
  selectedCheckout: false,
  visible: false
})

const baseInputs = (app: Repo, visible: Worktree[], stored: Worktree[]): SidebarRowPlanInputs => ({
  groupBy: 'repo',
  sortBy: 'smart',
  worktrees: visible,
  repoMap: new Map([[app.id, app]]),
  repos: [app],
  prGroupOf: () => 'in-progress',
  workspaceStatuses: cloneDefaultWorkspaceStatuses(),
  projectOrderBy: 'manual',
  lineageById: {},
  worktreeMap: new Map(stored.map((row) => [row.id, row])),
  nestLineage: true,
  projectGroups: [],
  placeholderRepoIds: new Set(),
  importedWorktreesByRepo: new Map(),
  newExternalWorktreesInboxByRepo: new Map(),
  pendingCreations: [],
  folderWorkspaces: [],
  defaultHostId: 'local',
  pinnedDisplayPolicy: 'single-location',
  filterRepoIds: []
})

const rowKinds = (inputs: SidebarRowPlanInputs) =>
  planSidebarRows(inputs)
    .render(new Set())
    .map((row) => (row.type === 'header' ? `header ${row.repo?.id}` : row.type))

describe('notice rows on projects filtered out by workspace filters', () => {
  const app = repo('app')
  const appMain = worktree('app-main', 'app')

  it('hides the project header and hidden-worktrees notice when the filter hid its only worktree', () => {
    const inputs = baseInputs(app, [], [appMain])
    inputs.importedWorktreesByRepo = new Map([
      ['app', { repo: app, hiddenWorktrees: [detected(worktree('ext', 'app'))] }]
    ])
    expect(rowKinds(inputs)).toEqual([])
  })

  it('hides the new-external-worktrees inbox line for a filtered-out project too', () => {
    const inputs = baseInputs(app, [], [appMain])
    inputs.newExternalWorktreesInboxByRepo = new Map([
      ['app', { repo: app, inboxWorktrees: [detected(worktree('ext', 'app'))] }]
    ])
    expect(rowKinds(inputs)).toEqual([])
  })

  it('keeps the notice when the project has a visible worktree', () => {
    const inputs = baseInputs(app, [appMain], [appMain])
    inputs.importedWorktreesByRepo = new Map([
      ['app', { repo: app, hiddenWorktrees: [detected(worktree('ext', 'app'))] }]
    ])
    expect(rowKinds(inputs)).toEqual(['header app', 'imported-worktrees-card', 'item'])
  })

  it('keeps the notice for a project with no own worktrees at all', () => {
    const inputs = baseInputs(app, [], [])
    inputs.importedWorktreesByRepo = new Map([
      ['app', { repo: app, hiddenWorktrees: [detected(worktree('ext', 'app'))] }]
    ])
    expect(rowKinds(inputs)).toEqual(['header app', 'imported-worktrees-card'])
  })
})
