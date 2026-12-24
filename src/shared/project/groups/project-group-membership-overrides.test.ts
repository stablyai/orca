import { expect, it } from 'vitest'
import type { Repo } from '../../repository/repo-types'
import {
  normalizeProjectGroupMembershipOverrides,
  sidebarRepos
} from './project-group-membership-overrides'
import { createProjectGroup } from './project-groups'

it('round-trips local placement without rewriting the native group or a paired SSH twin', () => {
  const repo: Repo = {
    id: 'api',
    displayName: 'API',
    path: '/api',
    badgeColor: '#000',
    addedAt: 1,
    executionHostId: 'runtime:build',
    projectGroupId: 'native',
    projectGroupOrder: 7
  }
  const repos: Repo[] = [
    repo,
    { ...repo, connectionId: 'nested' },
    { ...repo, executionHostId: 'local' }
  ]
  const target = {
    ...createProjectGroup({ name: 'Demo', createdFrom: 'manual', tabOrder: 1 }),
    id: 'demo'
  }
  const move = {
    hostId: 'runtime:build',
    repoId: 'api',
    groupHostId: 'local',
    groupId: 'demo',
    order: 2
  }
  const projectGroupMembershipOverrides = normalizeProjectGroupMembershipOverrides([
    { ...move, order: 1 },
    move,
    { ...move, groupHostId: 'invalid' },
    { ...move, connectionId: 'nested', groupId: null, order: 4 }
  ])
  expect(projectGroupMembershipOverrides).toHaveLength(2)
  const state = { repos, projectGroupMembershipOverrides }
  const shown = sidebarRepos({ ...state, projectGroups: [target] })
  expect(shown.map((r) => [r.projectGroupId, r.projectGroupOrder])).toEqual([
    ['demo', 2],
    [null, 4],
    ['native', 7]
  ])
  expect(sidebarRepos({ ...state, projectGroups: [] })[0]).toBe(repo)
  expect(
    sidebarRepos({ ...state, projectGroups: [{ ...target, executionHostId: 'runtime:other' }] })[0]
  ).toBe(repo)
  expect(repo.projectGroupId).toBe('native')
  expect(
    sidebarRepos({
      ...state,
      projectGroups: [target, { ...target, executionHostId: 'runtime:other' }]
    })[0].projectGroupId
  ).toBe('demo')
})
