import { describe, expect, it } from 'vitest'
import { cpuBusyRatio, type CpuCoreTimes } from './cpu-busy-ratio'

const core = (user: number, sys: number, idle: number, irq = 0, nice = 0): CpuCoreTimes => ({
  user,
  nice,
  sys,
  idle,
  irq
})

describe('cpuBusyRatio', () => {
  it('is the busy share of all cores, in [0, 1], or null when the reads cannot be compared', () => {
    const before = [core(100, 50, 850), core(0, 0, 1000)]
    // Core 0: 300 busy of 400; core 1: 100 busy of 400 (nice and irq count as busy).
    expect(cpuBusyRatio(before, [core(300, 150, 950), core(0, 0, 1300, 50, 50)])).toBe(0.5)

    expect(cpuBusyRatio([], [])).toBeNull()
    expect(cpuBusyRatio(before, before)).toBeNull()
    expect(cpuBusyRatio(before, [core(300, 150, 950)])).toBeNull()

    // Counters that went backwards add nothing, so the result is never negative or above 1.
    expect(cpuBusyRatio([core(500, 500, 500)], [core(100, 100, 600)])).toBe(0)
    expect(cpuBusyRatio([core(0, 0, 900)], [core(400, 0, 100)])).toBe(1)
    expect(cpuBusyRatio([core(0, 0, 0)], [core(Number.NaN, 0, 100)])).toBe(0)
    expect(cpuBusyRatio([core(0, 0, 0)], [core(Number.POSITIVE_INFINITY, 0, 100)])).toBeNull()
  })
})
