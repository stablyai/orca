import { describe, expect, it } from 'vitest'
import { UpdateIssue } from './github-issue-params'
import { SlugIssueUpdate, SlugPullRequestUpdate } from './github-project-params'

describe('GitHub issue update params', () => {
  it('keeps the close reason and duplicate target on both update routes', () => {
    const updates = { state: 'closed', stateReason: 'duplicate', duplicateOf: 7 }

    expect(UpdateIssue.parse({ repo: 'repo-1', number: 12, updates }).updates).toEqual(updates)
    expect(
      SlugIssueUpdate.parse({ owner: 'acme', repo: 'widgets', number: 12, updates }).updates
    ).toEqual(updates)
  })

  it('keeps a cleared description, which must not read as no change', () => {
    const updates = { body: '', baseBody: 'old' }
    const slug = { owner: 'acme', repo: 'widgets', number: 12, updates }

    expect(UpdateIssue.parse({ repo: 'repo-1', number: 12, updates }).updates).toEqual(updates)
    expect(SlugIssueUpdate.parse(slug).updates).toEqual(updates)
    expect(SlugPullRequestUpdate.parse(slug).updates).toEqual(updates)
  })
})
