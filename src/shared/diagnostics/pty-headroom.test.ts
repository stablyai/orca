import { describe, expect, it } from 'vitest'
import { readPtyHeadroom } from './pty-headroom'

describe('readPtyHeadroom', () => {
  it('reports ok while headroom stays at or above 10% of the limit', () => {
    expect(readPtyHeadroom({ limit: 511, used: 20, orcaOwned: 12 })).toEqual({
      state: 'ok',
      free: 491
    })
    // Exactly 10% free is still ok; the warning boundary is exclusive.
    expect(readPtyHeadroom({ limit: 100, used: 90, orcaOwned: 0 })).toEqual({
      state: 'ok',
      free: 10
    })
  })

  it('warns below 10% headroom and turns critical at a handful of slots', () => {
    expect(readPtyHeadroom({ limit: 100, used: 91, orcaOwned: 0 })).toEqual({
      state: 'warning',
      free: 9
    })
    expect(readPtyHeadroom({ limit: 511, used: 500, orcaOwned: 20 })).toEqual({
      state: 'warning',
      free: 11
    })
    expect(readPtyHeadroom({ limit: 511, used: 506, orcaOwned: 20 })).toEqual({
      state: 'critical',
      free: 5
    })
    expect(readPtyHeadroom({ limit: 511, used: 511, orcaOwned: 20 })).toEqual({
      state: 'critical',
      free: 0
    })
  })

  it('floors over-allocation at zero free instead of reporting negative headroom', () => {
    expect(readPtyHeadroom({ limit: 100, used: 120, orcaOwned: 0 })).toEqual({
      state: 'critical',
      free: 0
    })
  })

  it('reads unknown whenever either side is missing, never as measured slots', () => {
    expect(readPtyHeadroom(undefined)).toEqual({ state: 'unknown', free: null })
    expect(readPtyHeadroom({ limit: null, used: 20, orcaOwned: 3 })).toEqual({
      state: 'unknown',
      free: null
    })
    expect(readPtyHeadroom({ limit: 511, used: null, orcaOwned: 3 })).toEqual({
      state: 'unknown',
      free: null
    })
    expect(readPtyHeadroom({ limit: 0, used: 0, orcaOwned: 0 })).toEqual({
      state: 'unknown',
      free: null
    })
    expect(readPtyHeadroom({ limit: 511, used: -1, orcaOwned: 0 })).toEqual({
      state: 'unknown',
      free: null
    })
  })
})
