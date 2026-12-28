import { afterEach, expect, it, vi } from 'vitest'
import { pluginNameClashKeys } from './plugin-name-clashes'

afterEach(() => {
  vi.restoreAllMocks()
})

it('detects ASCII plugin name clashes on a tr-TR system locale', () => {
  const lower = String.prototype.toLocaleLowerCase
  vi.spyOn(String.prototype, 'toLocaleLowerCase').mockImplementation(function (
    this: string,
    locales?: Intl.LocalesArgument
  ) {
    return lower.call(this, locales ?? 'tr-TR')
  })

  expect(
    pluginNameClashKeys([
      { key: 'a', name: 'Issue Tracker', publisher: 'alice', official: false },
      { key: 'b', name: 'issue tracker', publisher: 'bob', official: false }
    ])
  ).toEqual(new Set(['a', 'b']))
})
