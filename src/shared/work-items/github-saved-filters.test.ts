import { describe, expect, it } from 'vitest'
import {
  normalizeGitHubSavedFilters,
  removeGitHubSavedFilter,
  replaceGitHubSavedFilter,
  upsertGitHubSavedFilter
} from './github-saved-filters'

describe('GitHub saved filters from persisted settings', () => {
  // Settings are read from disk unvalidated and may be edited by hand.
  it('keeps only well-formed entries with unique ids and case-insensitive names', () => {
    expect(
      normalizeGitHubSavedFilters([
        { id: 'a', name: ' Failing CI ', query: ' is:pr status:failure ' },
        { id: 'a', name: 'Other', query: 'is:issue' },
        { id: 'b', name: 'failing ci', query: 'is:pr' },
        { id: 'c', name: 'No query', query: '   ' },
        { id: 'd', name: 'Wrong type', query: 42 },
        null,
        'is:pr',
        { id: 'e', name: 'Backend', query: 'is:pr review-requested:@backend' }
      ])
    ).toEqual([
      { id: 'a', name: 'Failing CI', query: 'is:pr status:failure' },
      { id: 'e', name: 'Backend', query: 'is:pr review-requested:@backend' }
    ])
    expect(normalizeGitHubSavedFilters({ github: [] })).toEqual([])
  })

  it('updates by id and refuses a name that another filter already uses', () => {
    const filters = [
      { id: 'a', name: 'Mine', query: 'is:pr author:@me' },
      { id: 'b', name: 'Bugs', query: 'is:issue label:bug' }
    ]
    expect(upsertGitHubSavedFilter(filters, { id: 'a', name: 'Mine', query: 'is:pr' })).toEqual([
      { id: 'a', name: 'Mine', query: 'is:pr' },
      filters[1]
    ])
    expect(() => upsertGitHubSavedFilter(filters, { id: 'c', name: 'BUGS', query: 'x' })).toThrow(
      'A saved filter with this name already exists.'
    )
  })

  it('refuses a stale edit or delete instead of restoring or dropping another change', () => {
    const original = { id: 'a', name: 'Mine', query: 'is:pr author:@me' }
    const edit = { name: 'Mine', query: 'is:pr' }
    expect(replaceGitHubSavedFilter([original], original, edit)).toEqual([{ id: 'a', ...edit }])
    expect(removeGitHubSavedFilter([original], original)).toEqual([])
    // Another client deleted the filter after this edit opened.
    expect(() => replaceGitHubSavedFilter([], original, edit)).toThrow(
      'github_saved_filters_changed'
    )
    expect(() => removeGitHubSavedFilter([], original)).toThrow('github_saved_filters_changed')
    // Another client changed the same filter after this edit opened.
    const changed = [{ ...original, query: 'is:pr is:draft' }]
    expect(() => replaceGitHubSavedFilter(changed, original, edit)).toThrow(
      'github_saved_filters_changed'
    )
    expect(() => removeGitHubSavedFilter(changed, original)).toThrow('github_saved_filters_changed')
  })
})
