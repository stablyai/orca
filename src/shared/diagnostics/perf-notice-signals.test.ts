import { describe, expect, it } from 'vitest'
import { isMemoryUnderPressure, type PerfNoticeMemory } from './perf-notice-signals'

const GB = 1024 ** 3

function memory(partial: Partial<PerfNoticeMemory>): PerfNoticeMemory {
  return {
    availableBytes: 8 * GB,
    totalBytes: 16 * GB,
    swapTotalBytes: null,
    swapFreeBytes: null,
    ...partial
  }
}

describe('isMemoryUnderPressure', () => {
  it('never counts a missing or invalid reading as pressure', () => {
    expect(isMemoryUnderPressure(null)).toBe(false)
    expect(isMemoryUnderPressure(memory({ totalBytes: 0, availableBytes: 0 }))).toBe(false)
    expect(isMemoryUnderPressure(memory({ availableBytes: Number.NaN }))).toBe(false)
    expect(isMemoryUnderPressure(memory({ availableBytes: -1 }))).toBe(false)
    expect(isMemoryUnderPressure(memory({ availableBytes: null, totalBytes: null }))).toBe(false)
  })

  it('never counts an infinite or NaN total in that branch', () => {
    // Infinite physical total: the physical branch cannot count, whatever is available.
    expect(
      isMemoryUnderPressure(memory({ totalBytes: Number.POSITIVE_INFINITY, availableBytes: 0 }))
    ).toBe(false)
    expect(isMemoryUnderPressure(memory({ totalBytes: Number.NaN, availableBytes: 0 }))).toBe(false)
    // Infinite swap total: the swap branch cannot count either.
    expect(
      isMemoryUnderPressure(
        memory({
          availableBytes: 8 * GB,
          swapTotalBytes: Number.POSITIVE_INFINITY,
          swapFreeBytes: 0
        })
      )
    ).toBe(false)
    expect(
      isMemoryUnderPressure(
        memory({ availableBytes: 8 * GB, swapTotalBytes: Number.NaN, swapFreeBytes: 0 })
      )
    ).toBe(false)
    expect(
      isMemoryUnderPressure(
        memory({ availableBytes: 8 * GB, swapTotalBytes: 8 * GB, swapFreeBytes: Number.NaN })
      )
    ).toBe(false)
  })

  it('counts valid swap when the physical reading is unavailable', () => {
    expect(
      isMemoryUnderPressure(
        memory({
          availableBytes: null,
          totalBytes: null,
          swapTotalBytes: 8 * GB,
          swapFreeBytes: 100 * 1024 ** 2
        })
      )
    ).toBe(true)
    // An infinite physical total blocks only the physical branch, not swap.
    expect(
      isMemoryUnderPressure(
        memory({
          availableBytes: 0,
          totalBytes: Number.POSITIVE_INFINITY,
          swapTotalBytes: 8 * GB,
          swapFreeBytes: 100 * 1024 ** 2
        })
      )
    ).toBe(true)
  })

  it('counts available memory below the threshold, at the 5%-capped-by-1GB boundary', () => {
    // 20 GB total: 5% is exactly 1 GB, so the cap and the ratio meet there.
    expect(isMemoryUnderPressure(memory({ totalBytes: 20 * GB, availableBytes: GB - 1 }))).toBe(
      true
    )
    expect(isMemoryUnderPressure(memory({ totalBytes: 20 * GB, availableBytes: GB }))).toBe(false)
    expect(
      isMemoryUnderPressure(memory({ totalBytes: 16 * GB, availableBytes: 512 * 1024 ** 2 }))
    ).toBe(true)
  })

  it('does not count available memory above the threshold', () => {
    expect(isMemoryUnderPressure(memory({ availableBytes: 2 * GB }))).toBe(false)
    expect(isMemoryUnderPressure(memory({ availableBytes: 8 * GB }))).toBe(false)
  })

  it('counts swap-only pressure when available memory is healthy', () => {
    expect(
      isMemoryUnderPressure(
        memory({ availableBytes: 8 * GB, swapTotalBytes: 8 * GB, swapFreeBytes: 100 * 1024 ** 2 })
      )
    ).toBe(true)
    // Windows reports commit headroom in the swap fields, so a healthy free figure still counts.
    expect(
      isMemoryUnderPressure(
        memory({
          availableBytes: 32 * GB,
          totalBytes: 32 * GB,
          swapTotalBytes: 32 * GB,
          swapFreeBytes: 180 * 1024 ** 2
        })
      )
    ).toBe(true)
  })

  it('does not count healthy or absent swap', () => {
    expect(isMemoryUnderPressure(memory({ swapTotalBytes: 8 * GB, swapFreeBytes: 4 * GB }))).toBe(
      false
    )
    expect(isMemoryUnderPressure(memory({ swapTotalBytes: 0, swapFreeBytes: 0 }))).toBe(false)
    expect(isMemoryUnderPressure(memory({ swapTotalBytes: 8 * GB, swapFreeBytes: null }))).toBe(
      false
    )
  })
})
