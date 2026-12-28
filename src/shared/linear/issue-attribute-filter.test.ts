import { expect, it } from 'vitest'
import {
  isEmptyLinearIssueAttributeFilter,
  linearIssueAttributeFilterSignature,
  parseLinearIssueAttributeFilter
} from './issue-attribute-filter'

const saved = { stateIds: [], priorities: [], assignee: null, labelIds: [] }

// A project-only filter read as empty would list and cache every issue as if it were filtered.
it('keeps a filter that only names projects', () => {
  const filter = parseLinearIssueAttributeFilter({ ...saved, projectIds: ['p2', 'p1', 'p2'] })
  expect(filter).toEqual({ ...saved, projectIds: ['p1', 'p2'] })
  expect(isEmptyLinearIssueAttributeFilter(filter)).toBe(false)
  expect(linearIssueAttributeFilterSignature(filter)).toContain('"projectIds":["p1","p2"]')
})

// Older hosts reject unknown keys, so filters without projects must keep their old shape.
it('leaves projectIds out of a filter without projects', () => {
  const filter = parseLinearIssueAttributeFilter({ ...saved, priorities: [1], projectIds: [] })
  expect(filter).toStrictEqual({ ...saved, priorities: [1] })
})
