import { describe, expect, it } from 'vitest'
import { getRepoDisplayLabelKey, getRepoDisplayLabelsByPath } from './repo-display-labels'

describe('getRepoDisplayLabelsByPath', () => {
  it('disambiguates same-named repos without splitting a literal POSIX backslash', () => {
    const items = [
      { path: '/work/a/x\\y', displayName: 'x\\y' },
      { path: '/work/b/x\\y', displayName: 'x\\y' }
    ]
    const labels = getRepoDisplayLabelsByPath(items)

    expect(labels.get(getRepoDisplayLabelKey(items[0]!))).toBe('a/x\\y')
    expect(labels.get(getRepoDisplayLabelKey(items[1]!))).toBe('b/x\\y')
  })

  it('still splits a Windows path on backslashes', () => {
    const items = [
      { path: 'C:\\work\\apps\\api', displayName: 'api' },
      { path: 'C:\\work\\libs\\api', displayName: 'api' }
    ]
    const labels = getRepoDisplayLabelsByPath(items)

    expect(labels.get(getRepoDisplayLabelKey(items[0]!))).toBe('apps/api')
    expect(labels.get(getRepoDisplayLabelKey(items[1]!))).toBe('libs/api')
  })
})
