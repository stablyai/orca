import { afterEach, describe, expect, it, vi } from 'vitest'
import { groupRows, groupRowsByField, isIterationCurrent, sortRows } from './project-group-sort'
import { projectRelationsTableFixture } from './project-relations.test-fixture'
import type { GitHubProjectField, GitHubProjectTable } from './project-types'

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

const typeField: GitHubProjectField = {
  kind: 'field',
  id: 'type',
  name: 'Type',
  dataType: 'ISSUE_TYPE'
}

function fixtureWithTypes(): GitHubProjectTable {
  const table = projectRelationsTableFixture()
  const [first, second] = table.rows
  first.content.issueType = { id: 'IT_feature', name: 'Feature', color: null, description: null }
  second.content.issueType = { id: 'IT_bug', name: 'Bug', color: null, description: null }
  table.rows.push({
    ...second,
    id: 'untyped',
    position: 2,
    content: { ...second.content, issueType: null }
  })
  return table
}

describe('a project view grouped or sorted by its issue type field', () => {
  it('groups rows by the issue type on their content, empty type last', () => {
    const rows = fixtureWithTypes().rows
    const groups = groupRowsByField(typeField, rows)
    expect(groups.map((group) => [group.label, group.rows.map((row) => row.id)])).toEqual([
      ['Bug', ['legacy']],
      ['Feature', ['populated']],
      ['No Type', ['untyped']]
    ])
  })

  it('sorts rows by the issue type on their content, untyped last in both directions', () => {
    const table = fixtureWithTypes()
    const sorted = (direction: 'ASC' | 'DESC'): string[] => {
      const view = {
        ...table.selectedView,
        groupByFields: [],
        sortByFields: [{ field: typeField, direction }]
      }
      return sortRows({ ...table, selectedView: view }, table.rows).map((row) => row.id)
    }
    expect(sorted('ASC')).toEqual(['legacy', 'populated', 'untyped'])
    expect(sorted('DESC')).toEqual(['populated', 'legacy', 'untyped'])
  })

  it('groups the table view by its Type group field', () => {
    const table = fixtureWithTypes()
    const view = { ...table.selectedView, groupByFields: [typeField], sortByFields: [] }
    expect(
      groupRows({ ...table, selectedView: view }, table.rows).map((group) => group.label)
    ).toEqual(['Bug', 'Feature', 'No Type'])
  })
})
