import { describe, expect, it } from 'vitest'
import {
  normalizeGitHubWorkItemToUnifiedTask,
  normalizeGitLabWorkItemToUnifiedTask,
  normalizeJiraIssueToUnifiedTask,
  normalizeLinearIssueToUnifiedTask,
  normalizePluginTaskItems,
  sortUnifiedTaskItems
} from './unified-task-item'

describe('unified-task-item normalization', () => {
  it('normalizes built-in GitHub, GitLab, Linear, and Jira items into one schema', () => {
    const gh = normalizeGitHubWorkItemToUnifiedTask(
      {
        id: 'gh-1',
        type: 'pr',
        number: 42,
        title: 'Add plugin task sources',
        state: 'open',
        url: 'https://github.com/acme/orca/pull/42',
        labels: ['feature'],
        updatedAt: '2026-12-22T10:00:00Z',
        author: 'alice',
        assignees: [{ login: 'bob', name: 'Bob', avatarUrl: '' }],
        branchName: 'feat/task-sources'
      },
      { id: 'repo-gh', displayName: 'orca' }
    )
    expect(gh).toMatchObject({
      key: '#42',
      kind: 'pr',
      sourceId: 'github',
      sourceKind: 'builtin',
      repoId: 'repo-gh',
      repoName: 'orca',
      assignees: ['bob'],
      branchName: 'feat/task-sources'
    })

    const gl = normalizeGitLabWorkItemToUnifiedTask(
      {
        id: 'gl-1',
        type: 'mr',
        number: 18,
        title: 'Fix runner cache',
        state: 'opened',
        url: 'https://gitlab.example.com/group/app/-/merge_requests/18',
        labels: ['ci'],
        updatedAt: '2026-12-22T09:00:00Z',
        author: 'carol'
      },
      { id: 'repo-gl', displayName: 'app' }
    )
    expect(gl).toMatchObject({
      key: '!18',
      kind: 'mr',
      sourceId: 'gitlab',
      repoId: 'repo-gl'
    })

    const linear = normalizeLinearIssueToUnifiedTask({
      id: 'lin-1',
      identifier: 'ENG-101',
      title: 'Standardize CLI task output',
      url: 'https://linear.app/acme/issue/ENG-101',
      state: { name: 'In Progress', type: 'started', color: '#000' },
      team: { id: 't1', name: 'Eng', key: 'ENG' },
      labels: ['cli'],
      labelIds: ['l1'],
      assignee: { id: 'u1', displayName: 'Dave' },
      priority: 2,
      updatedAt: '2026-12-22T11:00:00Z'
    })
    expect(linear).toMatchObject({
      key: 'ENG-101',
      kind: 'issue',
      state: 'In Progress',
      sourceId: 'linear',
      assignees: ['Dave']
    })

    const jira = normalizeJiraIssueToUnifiedTask({
      id: '10001',
      key: 'OPS-7',
      title: 'Rotate deploy key',
      url: 'https://acme.atlassian.net/browse/OPS-7',
      project: { id: 'p1', key: 'OPS', name: 'Ops' },
      issueType: { id: 'it1', name: 'Task' },
      status: { id: 's1', name: 'To Do', categoryKey: 'new', categoryName: 'To Do' },
      labels: ['sec'],
      assignee: { accountId: 'a1', displayName: 'Eve' },
      reporter: { accountId: 'a2', displayName: 'Frank' },
      updatedAt: '2026-12-22T08:00:00Z',
      createdAt: '2026-12-20T08:00:00Z'
    })
    expect(jira).toMatchObject({
      key: 'OPS-7',
      kind: 'issue',
      sourceId: 'jira',
      author: 'Frank',
      assignees: ['Eve']
    })

    const sorted = sortUnifiedTaskItems([jira, gl, gh, linear])
    expect(sorted.map((item) => item.key)).toEqual(['ENG-101', '#42', '!18', 'OPS-7'])
  })

  it('sanitizes plugin responses, rejects unsafe URLs, and normalizes aliases', () => {
    const reposById = new Map([['repo-gf', { id: 'repo-gf', displayName: 'wechat-core' }]])
    const items = normalizePluginTaskItems(
      {
        items: [
          {
            number: 88,
            title: 'Support Gongfeng MR review',
            type: 'merge_request',
            status: 'opened',
            webUrl: 'https://git.woa.com/team/wechat-core/-/merge_requests/88',
            projectId: 'repo-gf',
            author: { displayName: 'zhangsan' },
            assignee: 'lisi',
            labels: [{ name: 'urgent' }, 'backend', 'urgent'],
            updated_at: '2026-12-22T12:00:00Z'
          },
          {
            id: 'tapd-9',
            identifier: 'TAPD-9',
            title: 'Reject unsafe link',
            url: 'javascript:alert(1)',
            state: 'open'
          },
          {
            id: 'missing-title'
          }
        ]
      },
      {
        sourceId: 'plugin:tencent.gongfeng/gongfeng',
        sourceLabel: 'Gongfeng',
        pluginKey: 'tencent.gongfeng',
        pluginSourceId: 'gongfeng',
        reposById
      }
    )

    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({
      id: '88',
      key: '#88',
      kind: 'mr',
      state: 'opened',
      url: 'https://git.woa.com/team/wechat-core/-/merge_requests/88',
      sourceId: 'plugin:tencent.gongfeng/gongfeng',
      sourceKind: 'plugin',
      pluginKey: 'tencent.gongfeng',
      pluginSourceId: 'gongfeng',
      repoId: 'repo-gf',
      repoName: 'wechat-core',
      author: 'zhangsan',
      assignees: ['lisi'],
      labels: ['urgent', 'backend']
    })
    expect(items[1]).toMatchObject({
      id: 'tapd-9',
      key: 'TAPD-9',
      kind: 'task',
      url: undefined
    })

    // Opaque IDs longer than 200 chars must remain distinct instead of colliding after truncation.
    const prefix = 'x'.repeat(210)
    const longIdItems = normalizePluginTaskItems(
      [
        { id: `${prefix}-a`, title: 'First' },
        { id: `${prefix}-b`, title: 'Second' }
      ],
      {
        sourceId: 'plugin:tencent.gongfeng/gongfeng',
        sourceLabel: 'Gongfeng',
        pluginKey: 'tencent.gongfeng',
        pluginSourceId: 'gongfeng'
      }
    )
    expect(longIdItems.map((entry) => entry.id)).toEqual([`${prefix}-a`, `${prefix}-b`])
  })
})
