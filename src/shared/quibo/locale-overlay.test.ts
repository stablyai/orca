import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { diffLocaleOverlay, mergeLocaleOverlay } from './locale-overlay'

const I18N = join(process.cwd(), 'src/renderer/src/i18n')
const read = (...path: string[]) => JSON.parse(readFileSync(join(I18N, ...path), 'utf8'))

describe('Quibo locale overlay', () => {
  it('replaces and adds entries, keeps the rest, and leaves its inputs alone', () => {
    const orca = { a: { x: 'Orca', y: 'same' }, b: 'text' }
    expect(mergeLocaleOverlay(orca, { a: { x: 'Quibo', z: 'new' }, b: { c: 'group' } })).toEqual({
      a: { x: 'Quibo', y: 'same', z: 'new' },
      b: { c: 'group' }
    })
    expect(orca).toEqual({ a: { x: 'Orca', y: 'same' }, b: 'text' })
  })

  it('ships one minimal overlay per Orca catalog', () => {
    const catalogs = readdirSync(join(I18N, 'locales')).filter((file) => file.endsWith('.json'))
    expect(catalogs).toHaveLength(11)
    for (const file of catalogs) {
      const [orca, quibo] = [read('locales', file), read('quibo', file)]
      expect(diffLocaleOverlay(orca, mergeLocaleOverlay(orca, quibo)), file).toEqual(quibo)
    }
  })
})
