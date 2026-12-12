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

    expect(cpuBusyRatio([core(0, 0, 100)], [core(400, 0, 100)])).toBe(1)

    // A counter that reset or is not a number makes the reads incomparable, never 0% or 100% busy.
    expect(cpuBusyRatio([core(900, 0, 100)], [core(2, 0, 101)])).toBeNull()
    expect(cpuBusyRatio([core(0, 0, 900)], [core(400, 0, 100)])).toBeNull()
    expect(cpuBusyRatio([core(0, 0, 0)], [core(Number.NaN, 0, 100)])).toBeNull()
    expect(cpuBusyRatio([core(0, 0, 0)], [core(0, 0, Number.POSITIVE_INFINITY)])).toBeNull()
  })
})
