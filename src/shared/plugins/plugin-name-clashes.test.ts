import { describe, expect, it } from 'vitest'
import { pluginNameClashKeys, type PluginNameCandidate } from './plugin-name-clashes'

function candidate(
  overrides: Partial<PluginNameCandidate> & { key: string; name: string }
): PluginNameCandidate {
  return { publisher: 'someone', official: false, ...overrides }
}

describe('pluginNameClashKeys', () => {
  it('clashes case and whitespace variants even when the default locale folds I to ı', () => {
    // Turkish default locale: toLocaleLowerCase() turns "IMPORT" into "ımport" but keeps
    // "import", so a locale-dependent key splits the pair and drops the publisher suffix.
    const toLocaleLowerCase = String.prototype.toLocaleLowerCase
    String.prototype.toLocaleLowerCase = function (this: string) {
      return toLocaleLowerCase.call(this, 'tr')
    }
    try {
      const items = [
        candidate({ key: 'acme/import', name: 'IMPORT', publisher: 'acme' }),
        candidate({ key: 'globex/import', name: ' import ', publisher: 'globex' })
      ]
      expect([...pluginNameClashKeys(items)].sort()).toEqual(['acme/import', 'globex/import'])
    } finally {
      String.prototype.toLocaleLowerCase = toLocaleLowerCase
    }
  })

  it('keeps official entries plain but still disambiguates the other entry', () => {
    const items = [
      candidate({ key: 'orca/theme', name: 'Midnight', publisher: 'orca', official: true }),
      candidate({ key: 'acme/theme', name: 'midnight', publisher: 'acme' })
    ]
    expect([...pluginNameClashKeys(items)]).toEqual(['acme/theme'])
  })

  it('leaves unique names and entries without a publisher alone', () => {
    const items = [
      candidate({ key: 'acme/import', name: 'Import' }),
      candidate({ key: 'globex/export', name: 'Export' }),
      candidate({ key: 'a', name: 'Dup', publisher: null }),
      candidate({ key: 'b', name: 'dup', publisher: null })
    ]
    expect(pluginNameClashKeys(items).size).toBe(0)
  })
})
