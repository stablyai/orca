import { afterEach, describe, expect, it, vi } from 'vitest'
import { pluginNameClashKeys } from './plugin-name-clashes'

describe('pluginNameClashKeys', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('treats case variants as a clash under a Turkish host locale', () => {
    const lower = String.prototype.toLocaleLowerCase
    vi.spyOn(String.prototype, 'toLocaleLowerCase').mockImplementation(function (
      this: string,
      locales?: string | string[]
    ) {
      return lower.call(this, locales ?? 'tr-TR')
    })
    const items = [
      { key: 'a', name: 'Issue Board', publisher: 'acme', official: false },
      { key: 'b', name: 'issue board', publisher: 'other', official: false }
    ]

    expect('Issue Board'.toLocaleLowerCase()).toBe('ıssue board')
    expect(pluginNameClashKeys(items)).toEqual(new Set(['a', 'b']))
  })
})
