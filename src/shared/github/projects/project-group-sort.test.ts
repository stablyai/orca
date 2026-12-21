import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GitHubProjectField, GitHubProjectRow, GitHubProjectTable } from './project-types'
import { isIterationCurrent, sortRows } from './project-group-sort'

describe('isIterationCurrent', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  // Windows Node may ignore runtime TZ changes.
  it.skipIf(process.platform === 'win32')('runs an iteration over the local calendar days', () => {
    const sprint = { startDate: '2026-12-01', duration: 14 }
    vi.useFakeTimers({ toFake: ['Date'] })

    vi.stubEnv('TZ', 'Asia/Seoul')
    vi.setSystemTime(new Date('2026-12-01T08:00:00+09:00'))
    expect(isIterationCurrent(sprint)).toBe(true)

    vi.stubEnv('TZ', 'America/Los_Angeles')
    vi.setSystemTime(new Date('2026-11-30T17:00:00-08:00'))
    expect(isIterationCurrent(sprint)).toBe(false)
  })
})

const priorityField: GitHubProjectField = {
  kind: 'single-select',
  id: 'priority',
  name: 'Priority',
  dataType: 'SINGLE_SELECT',
  options: [
    { id: 'opt-urgent', name: 'Urgent', color: 'RED' },
    { id: 'opt-high', name: 'High', color: 'ORANGE' },
    { id: 'opt-medium', name: 'Medium', color: 'YELLOW' },
    { id: 'opt-low', name: 'Low', color: 'GREEN' }
  ]
}

function priorityRow(
  id: string,
  position: number,
  optionId: string,
  name: string
): GitHubProjectRow {
  return {
    id,
    itemType: 'ISSUE',
    position,
    updatedAt: '',
    content: {
      number: position + 1,
      title: id,
      body: null,
      url: null,
      state: 'OPEN',
      stateReason: null,
      isDraft: null,
      repository: 'acme/repo',
      assignees: [],
      labels: [],
      parentIssue: null,
      issueType: null
    },
    fieldValuesByFieldId: {
      priority: { kind: 'single-select', fieldId: 'priority', optionId, name, color: '' }
    }
  }
}

function priorityTable(rows: GitHubProjectRow[], direction: 'ASC' | 'DESC'): GitHubProjectTable {
  return {
    project: {
      id: 'project-1',
      owner: 'acme',
      ownerType: 'organization',
      number: 1,
      title: 'Roadmap',
      url: 'https://github.com/orgs/acme/projects/1'
    },
    selectedView: {
      id: 'view-1',
      number: 1,
      name: 'Table',
      layout: 'TABLE_LAYOUT',
      filter: 'label:bug',
      fields: [priorityField],
      groupByFields: [],
      sortByFields: [{ field: priorityField, direction }]
    },
    rows,
    totalCount: rows.length,
    parentFieldDropped: false
  }
}

describe('sortRows single-select', () => {
  const mixed = [
    priorityRow('low', 0, 'IFSSO_low', 'Low'),
    priorityRow('urgent', 1, 'IFSSO_urgent', 'Urgent'),
    priorityRow('high', 2, 'IFSSO_high', 'High'),
    priorityRow('medium', 3, 'IFSSO_medium', 'Medium'),
    priorityRow('urgent-later', 4, 'IFSSO_urgent', 'Urgent')
  ]

  it('orders issue-field priorities by the option list when value ids are not project option ids', () => {
    expect(sortRows(priorityTable(mixed, 'ASC'), mixed).map((row) => row.id)).toEqual([
      'urgent',
      'urgent-later',
      'high',
      'medium',
      'low'
    ])
    expect(sortRows(priorityTable(mixed, 'DESC'), mixed).map((row) => row.id)).toEqual([
      'low',
      'medium',
      'high',
      'urgent',
      'urgent-later'
    ])
  })

  it('keeps a matching project option id ahead of the value name', () => {
    const rows = [
      priorityRow('named-low', 0, 'opt-urgent', 'Low'),
      priorityRow('real-low', 1, 'opt-low', 'Low')
    ]
    expect(sortRows(priorityTable(rows, 'ASC'), rows).map((row) => row.id)).toEqual([
      'named-low',
      'real-low'
    ])
  })
})
