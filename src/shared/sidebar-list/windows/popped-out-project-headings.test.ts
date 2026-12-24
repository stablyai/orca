import { expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../execution-host/execution-host'
import type { ProjectGroup } from '../../project/groups/project-group-types'
import type { Repo } from '../../repository/repo-types'
import { EMPTY_SIDEBAR_FEED_DOMAINS } from '../../sidebar-feed-client/sidebar-feed-snapshot'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowClaims
} from '../../window-ownership/window-claims'
import { buildWindowOwnershipLookup } from '../../window-ownership/window-ownership-lookup'
import { NO_WORKSPACE_ROW_FILTERS } from '../../workspace-view/workspace-row-filters'
import type { Worktree } from '../../worktree/types'
import { indexSidebarFeed } from '../feed/sidebar-feed-index'
import { planSidebarFeedRows } from '../feed/plan-sidebar-feed-rows'
import { buildWorkspaceRows } from '../feed-facts/workspace-rows'
import { applySidebarWindowMarkers } from './sidebar-window-markers'

const repo = (id: string, projectGroupId: string | null = null): Repo => ({
  id,
  path: `/repos/${id}`,
  displayName: id,
  badgeColor: '#3b82f6',
  addedAt: 1,
  projectGroupId
})
const group = (id: string, parentGroupId: string | null = null): ProjectGroup => ({
  id,
  name: id,
  parentPath: null,
  parentGroupId,
  createdFrom: 'manual',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 1,
  updatedAt: 1
})
/** `api/a1` is a workspace of project api. */
const worktree = (id: string, extra: Partial<Worktree> = {}): Worktree => ({
  id,
  repoId: id.split('/')[0]!,
  path: `/wt/${id}`,
  head: 'abc',
  branch: `refs/heads/${id}`,
  isBare: false,
  isMainWorktree: false,
  displayName: id,
  comment: '',
  linkedIssue: null,
  linkedLinearIssue: null,
  linkedPR: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 100,
  hostId: LOCAL_EXECUTION_HOST_ID,
  ...extra
})

// Studio holds api and web; Vacant and bare never had anything; zed stands alone.
const REPOS = [repo('api', 'Studio'), repo('web', 'Studio'), repo('zed'), repo('bare')]
const GROUPS = [group('Studio'), group('Vacant')]
const WORKTREES = ['api/a1', 'api/a2', 'web/w1', 'zed/z1'].map((id) => worktree(id))

function headings(args: {
  away?: string[]
  claimed?: string[]
  hide?: boolean
  repos?: Repo[]
  groups?: ProjectGroup[]
  worktrees?: Worktree[]
  creatingIn?: string
  hideSleeping?: boolean
  botListed?: string[]
}): string[] {
  const { away = [], claimed = [], hide = true, repos = REPOS, worktrees = WORKTREES } = args
  const identity = (id: string) => workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, id)
  const hostId = LOCAL_EXECUTION_HOST_ID
  const claims: WindowClaims[] = [
    {
      windowKey: 'win-2',
      claims: [
        ...claimed.map((repoId) => ({ kind: 'project', hostId, repoId }) as const),
        ...away.map((workspaceKey) => ({ kind: 'workspace', hostId, workspaceKey }) as const)
      ]
    }
  ]
  const gone = worktrees.filter(({ id, repoId }) => away.includes(id) || claimed.includes(repoId))
  const ownership = buildWindowOwnershipLookup({
    claims,
    ownerByWorkspace: Object.fromEntries(gone.map(({ id }) => [identity(id), 'win-2']))
  })
  const domains = {
    ...EMPTY_SIDEBAR_FEED_DOMAINS,
    workspaces: buildWorkspaceRows({ worktrees, folderWorkspaces: [], repos, lineageById: {} }),
    creations: new Map(args.creatingIn ? [['new', { repoId: args.creatingIn }]] : [])
  }
  const planned = planSidebarFeedRows(
    domains,
    indexSidebarFeed(domains, repos),
    {
      repos,
      projectGroups: args.groups ?? GROUPS,
      projectGrouping: { projects: [], projectHostSetups: [] }
    },
    {
      groupBy: 'repo',
      sortBy: 'manual',
      projectOrderBy: 'manual',
      collapsedGroups: new Set(),
      filters: { ...NO_WORKSPACE_ROW_FILTERS, hideSleepingWorkspaces: args.hideSleeping === true },
      workspaceHostScope: 'all',
      visibleWorkspaceHostIds: null,
      workspaceStatuses: [],
      pinnedDisplayPolicy: 'single-location',
      defaultHostId: hostId,
      hostLabelOverrides: new Map(),
      localHostLabel: 'Local'
    },
    worktrees.map(({ id }) => `${hostId}|${id}`),
    {
      windowOwnership: ownership,
      thisWindowKey: MAIN_WINDOW_KEY,
      hidePoppedOutWorkspaces: hide,
      botListedWorktreeIdentities: new Set(args.botListed?.map((id) => `${hostId}|${id}`))
    }
  )
  const rows = applySidebarWindowMarkers({
    rows: planned.plan.render(new Set()),
    visibleWorktrees: planned.visibleWorktrees,
    groupBy: 'repo',
    thisWindowKey: MAIN_WINDOW_KEY,
    ownership,
    repoMap: new Map(repos.map((entry) => [entry.id, entry])),
    repos,
    hasFilters: hide || args.hideSleeping,
    hidePoppedOut: hide
  })
  return rows.flatMap((row) => {
    if (row.type === 'project-window-marker') {
      return [`marker:${row.repoId}`]
    }
    if (row.type === 'item' && row.inlineProjectName !== undefined) {
      return [row.worktree.repoId]
    }
    return row.type === 'header' ? [row.repo?.id ?? row.projectGroup?.id ?? row.key] : []
  })
}

const ALL = ['Studio', 'api', 'web', 'Vacant', 'zed', 'bare']
const STUDIO = ['api/a1', 'api/a2', 'web/w1']

it('hides a project, and then its group, however its workspaces left', () => {
  const withoutStudio = ['Vacant', 'zed', 'bare']
  expect(headings({ away: STUDIO })).toEqual(withoutStudio)
  expect(headings({ claimed: ['api', 'web'] })).toEqual(withoutStudio)
  expect(headings({ claimed: ['api'], away: ['web/w1'] })).toEqual(withoutStudio)
  expect(headings({ away: ['api/a1', 'api/a2'] })).toEqual([
    'Studio',
    'web',
    'Vacant',
    'zed',
    'bare'
  ])
  expect(headings({ away: ['api/a1'] })).toEqual(ALL)
  expect(headings({ away: ['zed/z1'] })).toEqual(['Studio', 'api', 'web', 'Vacant', 'bare'])
})

it('keeps every heading with the option off', () => {
  expect(headings({ away: STUDIO, hide: false })).toEqual(ALL)
  expect(headings({ claimed: ['web'], hide: false })).toEqual([
    'Studio',
    'api',
    'marker:web',
    'Vacant',
    'zed',
    'bare'
  ])
})

it('keeps a project another filter empties, one with a workspace being made, and an empty nested group', () => {
  // All asleep: a2 is still in this window, so Hide sleeping decides, as it does for zed.
  expect(headings({ away: ['api/a1'], hideSleeping: true })).toEqual(
    headings({ away: [], hideSleeping: true })
  )
  expect(headings({ away: STUDIO, creatingIn: 'web' })).toEqual([
    'Studio',
    'web',
    'Vacant',
    'zed',
    'bare'
  ])
  const nested = [...GROUPS, group('Inner', 'Studio')]
  expect(headings({ away: STUDIO, groups: nested })).toEqual([
    'Studio',
    'Inner',
    'Vacant',
    'zed',
    'bare'
  ])
})

it('does not keep a heading for an archived workspace or one a bot lists', () => {
  const worktrees = [
    ...WORKTREES,
    worktree('api/old', { isArchived: true }),
    worktree('web/bot-made')
  ]
  expect(headings({ away: STUDIO, worktrees, botListed: ['web/bot-made'] })).toEqual([
    'Vacant',
    'zed',
    'bare'
  ])
})
