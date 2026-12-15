// @orca-isolated-worker
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { isProtectedPluginTranslationPath } from '../artifacts/plugin-language-pack-artifact'
import { translatableCatalogPaths } from './plugin-language-pack-coverage'
import { englishSourceLookup } from './plugin-translation-string-policy'

/** The walk as it was before copy removal: each nested node copied through Object.entries. */
function copyingWalk(catalog: Record<string, unknown>, prefix = ''): [string, string][] {
  return Object.entries(catalog).flatMap(([key, value]): [string, string][] => {
    const path = prefix ? `${prefix}.${key}` : key
    if (typeof value === 'string') {
      return [[path, value]]
    }
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? copyingWalk(Object.fromEntries(Object.entries(value)), path)
      : []
  })
}

class CatalogNode {
  title = 'Orca'
}

const english: Record<string, unknown> = JSON.parse(
  readFileSync(resolve('src/renderer/src/i18n/locales/en.json'), 'utf8')
)
const nullPrototype: Record<string, unknown> = Object.assign(Object.create(null), {
  title: 'Orca'
})

it.each([
  ['the English catalog', english],
  ['a null-prototype node', { app: nullPrototype, list: ['skipped'] }],
  ['a class-instance node', { app: new CatalogNode(), empty: '' }]
])('walks %s exactly as the copying walk did', (_label, catalog) => {
  const leaves = copyingWalk(catalog)
  expect([...translatableCatalogPaths(catalog)]).toEqual(
    leaves
      .filter(([path, value]) => value.length > 0 && !isProtectedPluginTranslationPath(path))
      .map(([path]) => path)
  )
  const lookup = englishSourceLookup(catalog)
  for (const [path, value] of leaves) {
    expect(lookup(path)).toBe(value)
  }
})
