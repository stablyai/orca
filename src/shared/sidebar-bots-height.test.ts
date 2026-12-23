import { describe, expect, it } from 'vitest'
import { computeSidebarBotsMaxHeight, normalizeSidebarBotsHeight } from './sidebar-bots-height'

describe('computeSidebarBotsMaxHeight', () => {
  it('lets a section take the whole Projects list and the other section down to its minimum', () => {
    expect(computeSidebarBotsMaxHeight(200, 300, 150)).toBe(650)
  })

  it('still takes from the other section once the Projects list has nothing left', () => {
    expect(computeSidebarBotsMaxHeight(200, 0, 150)).toBe(350)
  })

  it('ignores a folded section, which is already under its minimum', () => {
    expect(computeSidebarBotsMaxHeight(200, 300, -40)).toBe(500)
  })

  it('rounds down so a full-height section never overflows the sidebar', () => {
    expect(computeSidebarBotsMaxHeight(200.4, 300.4, 150)).toBe(650)
  })

  it('never asks a section to shrink when the sidebar already overflows', () => {
    expect(computeSidebarBotsMaxHeight(112, -40, 0)).toBe(112)
  })

  it('offers only the space there is to a section squeezed under its minimum', () => {
    expect(computeSidebarBotsMaxHeight(48, 20, 0)).toBe(68)
  })

  it('falls back to the largest saved height when there is no list to measure', () => {
    expect(computeSidebarBotsMaxHeight(200, Infinity, 0)).toBe(4000)
  })
})

describe('normalizeSidebarBotsHeight', () => {
  it('keeps a saved full-sidebar height and bounds unusable ones', () => {
    expect(normalizeSidebarBotsHeight(1400.4)).toBe(1400)
    expect(normalizeSidebarBotsHeight(68)).toBe(68)
    expect(normalizeSidebarBotsHeight(20)).toBe(48)
    expect(normalizeSidebarBotsHeight(99999)).toBe(4000)
    expect(normalizeSidebarBotsHeight(0)).toBeNull()
    expect(normalizeSidebarBotsHeight('300')).toBeNull()
  })
})
