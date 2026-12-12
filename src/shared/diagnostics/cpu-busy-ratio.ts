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
  return Number.isFinite(ratio) ? ratio : null
}

// NaN poisons the sums: a counter that reset or is not a number cannot be compared across reads.
function elapsed(start: number, end: number): number {
  const delta = end - start
  return Number.isFinite(delta) && delta >= 0 ? delta : Number.NaN
}
