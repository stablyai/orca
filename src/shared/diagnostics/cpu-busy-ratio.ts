/** One core's cumulative CPU time in ms, as `os.cpus()[i].times` reports it on every platform. */
export type CpuCoreTimes = {
  user: number
  nice: number
  sys: number
  idle: number
  irq: number
}

/** Busy share of all cores between two reads, or null when the reads cannot be compared. */
export function cpuBusyRatio(
  before: readonly CpuCoreTimes[],
  after: readonly CpuCoreTimes[]
): number | null {
  // A core added or removed between reads shifts every index after it.
  if (before.length === 0 || before.length !== after.length) {
    return null
  }
  let busy = 0
  let idle = 0
  for (const [index, start] of before.entries()) {
    const end = after[index]
    busy +=
      elapsed(start.user, end.user) +
      elapsed(start.nice, end.nice) +
      elapsed(start.sys, end.sys) +
      elapsed(start.irq, end.irq)
    idle += elapsed(start.idle, end.idle)
  }
  const ratio = busy / (busy + idle)
  return Number.isFinite(ratio) ? Math.min(1, ratio) : null
}

// A counter that went backwards or is not a number contributes nothing.
function elapsed(start: number, end: number): number {
  return end > start ? end - start : 0
}
