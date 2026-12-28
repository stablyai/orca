import { expect, it } from 'vitest'
import { normalizeQuickOpenRgLine } from './quick-open-filter'

it('matches Windows absolute roots case-insensitively without changing the relative path', () => {
  expect(
    normalizeQuickOpenRgLine('c:\\repo\\src\\App.ts', { kind: 'absolute', rootPath: 'C:\\Repo' })
  ).toBe('src/App.ts')
  expect(
    normalizeQuickOpenRgLine('//SERVER/Share/Repo/src/a.ts', {
      kind: 'absolute',
      rootPath: '\\\\server\\share\\repo'
    })
  ).toBe('src/a.ts')
})
