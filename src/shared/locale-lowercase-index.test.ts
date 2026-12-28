import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildContextualLocaleLowercaseIndex,
  buildLocaleLowercaseIndex,
  buildSearchFoldIndex,
  findFoldedText,
  foldSearchText
} from './locale-lowercase-index'
import { findTextMatchRanges } from './text-search/text-match-ranges'

describe('search case folding', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('matches ASCII capital I when the host locale lowercases it differently', () => {
    const lower = String.prototype.toLocaleLowerCase
    vi.spyOn(String.prototype, 'toLocaleLowerCase').mockImplementation(function (
      this: string,
      locales?: string | string[]
    ) {
      return lower.call(this, locales ?? 'tr-TR')
    })

    expect('Issue'.toLocaleLowerCase()).toBe('ıssue')
    expect(foldSearchText('Issue')).toBe('issue')
    expect(findFoldedText('Issue', false)).toBe('issue')
    expect(buildLocaleLowercaseIndex('Issue').text).toBe('issue')
    expect(buildSearchFoldIndex('Issue').text).toBe('issue')
    expect(buildContextualLocaleLowercaseIndex('Issue').text).toBe('issue')
    expect(findTextMatchRanges('Issue created', 'issue')).toEqual([{ start: 0, end: 5 }])
  })
})
