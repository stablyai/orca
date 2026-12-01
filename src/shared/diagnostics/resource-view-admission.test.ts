import { describe, expect, it } from 'vitest'
import { isConflictingMemoryAdmission, isStatusBarMemoryRefresh } from './resource-view-admission'

describe('memory snapshot admission flags', () => {
  it('accepts only an exact status bar flag', () => {
    expect(isStatusBarMemoryRefresh({ statusBarRefresh: true })).toBe(true)
    for (const malformed of [
      undefined,
      null,
      'statusBarRefresh',
      1,
      { statusBarRefresh: 'yes' },
      {}
    ]) {
      expect(isStatusBarMemoryRefresh(malformed)).toBe(false)
    }
  })

  it('flags both views at once as conflicting', () => {
    expect(
      isConflictingMemoryAdmission({ statusBarRefresh: true, resourceManagerView: true })
    ).toBe(true)
    expect(isConflictingMemoryAdmission({ resourceManagerView: true })).toBe(false)
    expect(isConflictingMemoryAdmission(undefined)).toBe(false)
  })
})
