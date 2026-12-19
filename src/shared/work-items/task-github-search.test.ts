import { describe, expect, it } from 'vitest'
import {
  getGitHubLandingQuery,
  normalizeGitHubTaskPreset,
  resolveGitHubLandingPreset,
  scopeGitHubTaskSearch
} from './task-github-search'
import { parseTaskQuery } from './task-query'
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

describe('scopeGitHubTaskSearch', () => {
  it('treats GitHub type:pr and type:issue as the same scope as is:pr and is:issue', () => {
    expect(parseTaskQuery(scopeGitHubTaskSearch('type:pr fix', 'issues'))).toEqual(
      parseTaskQuery(scopeGitHubTaskSearch('is:pr fix', 'issues'))
    )
    expect(parseTaskQuery(scopeGitHubTaskSearch('type:issue bug', 'prs'))).toEqual(
      parseTaskQuery(scopeGitHubTaskSearch('is:issue bug', 'prs'))
    )
    expect(scopeGitHubTaskSearch('type:Bug crash', 'prs')).toBe('is:pr type:Bug crash')
  })

  it('keeps the open tab type when a search names both issues and PRs', () => {
    expect(scopeGitHubTaskSearch('is:issue is:pr state:all', 'issues')).toBe('is:issue state:all')
    expect(scopeGitHubTaskSearch('is:pr type:issue is:open bug', 'prs')).toBe('is:pr is:open bug')
    // The tokenizer has no escape for " inside quotes, so the label must keep its raw quoting.
    const label = `label:'x" is:merged "y'`
    expect(scopeGitHubTaskSearch(`is:issue is:pr ${label}`, 'issues')).toBe(`is:issue ${label}`)
  })
})
