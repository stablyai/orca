import { describe, expect, it } from 'vitest'
import {
  normalizeSidebarSectionOrder,
  sidebarSectionOrder,
  swapSidebarSections
} from './sidebar-section-order'

describe('sidebarSectionOrder', () => {
  it('places Bot Groups directly below Bots by default and respects legacy sidebarProjectsFirst', () => {
    expect(sidebarSectionOrder({ sidebarProjectsFirst: false, sidebarThreadsPosition: 2 })).toEqual(
      ['bots', 'bot-groups', 'projects', 'threads']
    )

    expect(sidebarSectionOrder({ sidebarProjectsFirst: true, sidebarThreadsPosition: 2 })).toEqual([
      'projects',
      'bots',
      'bot-groups',
      'threads'
    ])
  })

  it('preserves legacy sidebarThreadsPosition when no explicit order was saved', () => {
    expect(sidebarSectionOrder({ sidebarProjectsFirst: false, sidebarThreadsPosition: 0 })).toEqual(
      ['threads', 'bots', 'bot-groups', 'projects']
    )

    expect(sidebarSectionOrder({ sidebarProjectsFirst: false, sidebarThreadsPosition: 1 })).toEqual(
      ['bots', 'bot-groups', 'threads', 'projects']
    )

    expect(sidebarSectionOrder({ sidebarProjectsFirst: true, sidebarThreadsPosition: 1 })).toEqual([
      'projects',
      'threads',
      'bots',
      'bot-groups'
    ])
  })

  it('normalizes partial or invalid saved orders while inserting missing bot-groups below bots', () => {
    expect(normalizeSidebarSectionOrder(undefined)).toBeUndefined()
    expect(normalizeSidebarSectionOrder([])).toBeUndefined()
    expect(normalizeSidebarSectionOrder(['projects', 'bots', 'threads'])).toEqual([
      'projects',
      'bots',
      'bot-groups',
      'threads'
    ])
    expect(normalizeSidebarSectionOrder(['bot-groups', 'unknown', 'bot-groups', 'bots'])).toEqual([
      'bot-groups',
      'bots',
      'projects',
      'threads'
    ])
  })

  it('swaps any two sections and keeps legacy compatibility flags synchronized', () => {
    const first = swapSidebarSections(
      { sidebarProjectsFirst: false, sidebarThreadsPosition: 2 },
      'bot-groups',
      'bots'
    )
    expect(first.sidebarSectionOrder).toEqual(['bot-groups', 'bots', 'projects', 'threads'])
    expect(first.sidebarProjectsFirst).toBe(false)
    expect(first.sidebarThreadsPosition).toBe(2)

    const second = swapSidebarSections(first, 'projects', 'bot-groups')
    expect(second.sidebarSectionOrder).toEqual(['projects', 'bots', 'bot-groups', 'threads'])
    expect(second.sidebarProjectsFirst).toBe(true)
    expect(second.sidebarThreadsPosition).toBe(2)

    const third = swapSidebarSections(second, 'threads', 'projects')
    expect(third.sidebarSectionOrder).toEqual(['threads', 'bots', 'bot-groups', 'projects'])
    expect(third.sidebarThreadsPosition).toBe(0)
  })
})
