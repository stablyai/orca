import { afterEach, describe, expect, it, vi } from 'vitest'
import { lowerFirst } from './automation-run-row-words'

describe('lowerFirst', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('lowercases English event words without the Turkish host locale', () => {
    const lower = String.prototype.toLocaleLowerCase
    vi.spyOn(String.prototype, 'toLocaleLowerCase').mockImplementation(function (
      this: string,
      locales?: string | string[]
    ) {
      return lower.call(this, locales ?? 'tr-TR')
    })

    expect('Issue opened'.toLocaleLowerCase()).toBe('ıssue opened')
    expect(lowerFirst('Issue opened')).toBe('issue opened')
    expect(lowerFirst('Comment on #41812')).toBe('comment on #41812')
  })
})
