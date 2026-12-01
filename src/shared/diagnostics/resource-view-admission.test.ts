import { describe, expect, it } from 'vitest'
import { classifyMemoryAdmission } from './resource-view-admission'

describe('classifyMemoryAdmission', () => {
  it('routes the three well-formed requests', () => {
    expect(classifyMemoryAdmission(undefined)).toBe('operational')
    expect(classifyMemoryAdmission({ resourceManagerView: true })).toBe('resource-view')
    expect(classifyMemoryAdmission({ statusBarRefresh: true })).toBe('status-bar')
  })

  it('refuses a malformed or conflicting flagged request instead of treating it as operational', () => {
    for (const request of [
      { statusBarRefresh: 'yes' },
      { statusBarRefresh: false },
      { resourceManagerView: 1 },
      { statusBarRefresh: true, resourceManagerView: true },
      { statusBarRefresh: true, extra: 1 },
      {},
      null,
      'statusBarRefresh',
      0
    ]) {
      expect(classifyMemoryAdmission(request)).toBe('invalid')
    }
  })
})
