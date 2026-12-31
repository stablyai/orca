import { describe, expect, it } from 'vitest'
import { UpdateIssue } from './github-issue-params'
import { SlugIssueUpdate, SlugPullRequestUpdate } from './github-project-params'

describe('GitHub update params', () => {
  it('preserves an explicit description clear without clearing an omitted body', () => {
    const target = { owner: 'acme', repo: 'widgets', number: 12 }
    for (const route of [UpdateIssue, SlugIssueUpdate, SlugPullRequestUpdate]) {
      expect(route.parse({ ...target, updates: { body: '' } }).updates.body).toBe('')
      expect(
        route.parse({ ...target, updates: { title: 'New title' } }).updates.body
      ).toBeUndefined()
    }
  })

  it('keeps the close reason and duplicate target on both update routes', () => {
    const updates = { state: 'closed', stateReason: 'duplicate', duplicateOf: 7 }

    expect(UpdateIssue.parse({ repo: 'repo-1', number: 12, updates }).updates).toEqual(updates)
    expect(
      SlugIssueUpdate.parse({ owner: 'acme', repo: 'widgets', number: 12, updates }).updates
    ).toEqual(updates)
  })
})
