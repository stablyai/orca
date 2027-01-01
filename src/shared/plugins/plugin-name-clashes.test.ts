import { afterEach, describe, expect, it, vi } from 'vitest'
import { pluginNameClashKeys } from './plugin-name-clashes'

describe('pluginNameClashKeys', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each(['tr-TR', 'az-AZ'])('folds ASCII I independently of %s locale', (systemLocale) => {
    const lower = String.prototype.toLocaleLowerCase
    vi.spyOn(String.prototype, 'toLocaleLowerCase').mockImplementation(function (
      this: string,
      locales?: Intl.LocalesArgument
    ) {
      return lower.call(this, locales ?? systemLocale)
    })

    const clashing = pluginNameClashKeys([
      { key: 'acme.import', name: 'IMPORT', publisher: 'acme', official: false },
      { key: 'globex.import', name: ' import ', publisher: 'globex', official: false }
    ])

    expect(clashing).toEqual(new Set(['acme.import', 'globex.import']))
  })

  it('marks only non-official entries with a publisher when trimmed names collide', () => {
    const clashing = pluginNameClashKeys([
      { key: 'orca.nord', name: 'Nord', publisher: 'orca', official: true },
      { key: 'acme.nord', name: '  nord  ', publisher: 'acme', official: false },
      { key: 'local.solo', name: 'Solo', publisher: null, official: false },
      { key: 'empty.solo', name: 'SOLO', publisher: '', official: false },
      { key: 'acme.solo', name: 'solo', publisher: 'acme', official: false },
      { key: 'acme.unique', name: 'Unique', publisher: 'acme', official: false },
      { key: 'acme.dup', name: 'Dup', publisher: 'acme', official: false },
      { key: 'acme.dup', name: 'dup', publisher: 'acme', official: false }
    ])

    expect(clashing).toEqual(new Set(['acme.nord', 'acme.solo']))
  })
})
