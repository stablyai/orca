import { describe, expect, it } from 'vitest'
import {
  normalizeSidebarOfficeIndex,
  sidebarSectionIdFromDragId,
  sidebarSectionOrder,
  swapSidebarSections
} from './sidebar-section-order'

describe('sidebar section order', () => {
  it('puts Office right above Projects by default', () => {
    expect(sidebarSectionOrder(false, null)).toEqual(['bots', 'office', 'projects'])
    expect(sidebarSectionOrder(true, null)).toEqual(['office', 'projects', 'bots'])
  })

  it('keeps Office at its saved place', () => {
    expect(sidebarSectionOrder(false, 0)).toEqual(['office', 'bots', 'projects'])
    expect(sidebarSectionOrder(false, 2)).toEqual(['bots', 'projects', 'office'])
    expect(sidebarSectionOrder(true, 1)).toEqual(['projects', 'office', 'bots'])
  })

  it('swaps the dragged section with the one it is dropped on', () => {
    const order = sidebarSectionOrder(false, null)
    expect(swapSidebarSections(order, 'office', 'bots')).toEqual({
      projectsFirst: false,
      officeIndex: 0
    })
    expect(swapSidebarSections(order, 'bots', 'projects')).toEqual({
      projectsFirst: true,
      officeIndex: 1
    })
    expect(swapSidebarSections(order, 'office', 'projects')).toEqual({
      projectsFirst: false,
      officeIndex: 2
    })
    expect(swapSidebarSections(order, 'office', 'office')).toBeNull()
  })

  it('reads drag ids and rejects unusable saved places', () => {
    expect(sidebarSectionIdFromDragId('workspaces')).toBe('projects')
    expect(sidebarSectionIdFromDragId('other')).toBeNull()
    expect(normalizeSidebarOfficeIndex(1)).toBe(1)
    expect(normalizeSidebarOfficeIndex(3)).toBeNull()
    expect(normalizeSidebarOfficeIndex(1.5)).toBeNull()
    expect(normalizeSidebarOfficeIndex('0')).toBeNull()
  })
})
