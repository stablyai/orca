import { describe, expect, it } from 'vitest'
import {
  getGitHubLandingQuery,
  normalizeGitHubTaskPreset,
  resolveGitHubLandingPreset
} from './task-github-search'
import { getTaskPresetQuery } from './task-preset-query'

describe('getGitHubLandingQuery', () => {
  it('opens the saved last tab before the default, which falls back to PRs', () => {
    expect(getGitHubLandingQuery(undefined, 'all')).toBe('is:pr is:open')
    expect(getGitHubLandingQuery({ githubItemsPreset: 'issues' }, 'all')).toBe('is:issue is:open')
    // A saved legacy mixed view kept opening Issues.
    expect(getGitHubLandingQuery({ githubItemsPreset: 'all' }, 'prs')).toBe('is:issue is:open')
    expect(
      getGitHubLandingQuery({ githubItemsPreset: null, githubItemsQuery: ' bug ' }, 'all')
    ).toBe('bug')
  })
})

describe('persisted preset ids outside the enum', () => {
  // Settings and resume state come from disk unvalidated; an unknown id once returned an undefined query and crashed Tasks.
  const unknown = 'my-work'

  it('fall back to the PR landing query', () => {
    expect(getTaskPresetQuery(normalizeGitHubTaskPreset(unknown))).toBe('is:pr is:open')
    expect(getGitHubLandingQuery(undefined, unknown)).toBe('is:pr is:open')
    expect(getTaskPresetQuery(resolveGitHubLandingPreset(unknown, 'issues'))).toBe(
      'is:issue is:open'
    )
  })
})
