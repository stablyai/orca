import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildContextualLocaleLowercaseIndex,
  buildLocaleLowercaseIndex,
  foldSearchText
} from './locale-lowercase-index'
import { findTextMatchRanges } from './text-search/text-match-ranges'

describe('search case folding', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([
    ['Issue', 'issue'],
    ['IŞIK', 'ışık'],
    ['Işık', 'ışık'],
    ['İstanbul', 'istanbul'],
    ['istanbul', 'İstanbul'],
    ['DİYARBAKIR', 'diyarbakır'],
    ['\u0130stanbul', 'I\u0307stanbul'],
    ['i\u0307stanbul', '\u0130stanbul']
  ])('matches %s with %s on English and Turkish systems', (text, query) => {
    const lower = String.prototype.toLocaleLowerCase
    for (const systemLocale of ['en-US', 'tr-TR']) {
      vi.spyOn(String.prototype, 'toLocaleLowerCase').mockImplementation(function (
        this: string,
        locales?: Intl.LocalesArgument
      ) {
        return lower.call(this, locales ?? systemLocale)
      })
      expect(foldSearchText(text)).toBe(foldSearchText(query))
      expect(buildLocaleLowercaseIndex(text).text).toBe(buildLocaleLowercaseIndex(query).text)
      expect(buildContextualLocaleLowercaseIndex(text).text).toBe(
        buildContextualLocaleLowercaseIndex(query).text
      )
      vi.restoreAllMocks()
    }
  })

  it('keeps match offsets after a Turkish letter', () => {
    expect(findTextMatchRanges('İstanbul Issue', 'issue')).toEqual([{ start: 9, end: 14 }])
    expect(findTextMatchRanges('I\u0307 I\u0307stanbul', '\u0130', { wholeWord: true })).toEqual([
      { start: 0, end: 2 }
    ])
    expect(findTextMatchRanges('I\u0307stanbul Issue', 'issue')).toEqual([{ start: 10, end: 15 }])
  })
})
