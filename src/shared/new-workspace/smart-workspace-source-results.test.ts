import { expect, it } from 'vitest'
import type { GitHubWorkItem } from '../github/work-items/work-item-types'
import type { MatterIssue } from '../matter/matter-types'
import { buildSmartWorkspaceSourceRows } from './smart-workspace-source-results'

function githubItem(index: number): GitHubWorkItem {
  return {
    id: `issue:${index}`,
    repoId: 'repo-1',
    type: 'issue',
    number: index,
    title: `Issue ${index}`,
    state: 'open',
    url: `https://github.com/acme/app/issues/${index}`,
    labels: [],
    updatedAt: '2026-12-01T00:00:00Z',
    author: null
  }
}

function matterIssue(index: number): MatterIssue {
  return {
    id: `ISS-${index}`,
    workspaceId: 'ws-1',
    title: `Matter ${index}`,
    status: 'todo',
    state: 'open',
    issueType: 'task',
    areas: [],
    labels: [],
    assignees: [],
    rev: 1,
    contentRev: 1,
    url: `http://matter.local:3211/?issue=ISS-${index}`,
    createdAt: 1,
    updatedAt: 2
  }
}

it('limits matter rows on their own and keeps them beside a full page of GitHub results', () => {
  const rows = buildSmartWorkspaceSourceRows({
    branches: [],
    githubItems: Array.from({ length: 20 }, (_, index) => githubItem(index + 1)),
    gitlabAvailable: false,
    gitlabItems: [],
    linearAvailable: false,
    linearIssues: [],
    matterAvailable: true,
    matterIssues: Array.from({ length: 5 }, (_, index) => matterIssue(index + 1)),
    mode: 'smart',
    resultLimit: 3,
    value: 'issue'
  })
  const matterRows = rows.filter((row) => row.kind === 'matter')
  expect(matterRows.map((row) => (row.kind === 'matter' ? row.issue.id : ''))).toEqual([
    'ISS-1',
    'ISS-2',
    'ISS-3'
  ])
  expect(rows.filter((row) => row.kind === 'github').length).toBe(20)
})
