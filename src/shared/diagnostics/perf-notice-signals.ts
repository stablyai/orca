/** What the perf notices read from main: in-process only, and only while a window is focused. */
export type PerfNoticeSignals = {
  disk: PerfNoticeDisk | null
  memory: PerfNoticeMemory | null
}

export type PerfNoticeDisk = { freeBytes: number; totalBytes: number }

/** On Windows the swap fields are the commit limit and its remaining headroom, not a swap file. */
export type PerfNoticeMemory = {
  availableBytes: number
  totalBytes: number
  swapTotalBytes: number | null
  swapFreeBytes: number | null
}

const GB = 1024 ** 3

/** Under 10 GB, or under 5% on small disks: a large disk with plenty left is never "almost full". */
export function isDiskAlmostFull(disk: PerfNoticeDisk | null): boolean {
  return !!disk && disk.totalBytes > 0 && disk.freeBytes < Math.min(10 * GB, disk.totalBytes * 0.05)
}

/** Under 1 GB available, or under 5% on small machines; swap counts on its own. An unknown reading never counts. */
export function isMemoryUnderPressure(memory: PerfNoticeMemory | null): boolean {
  if (
    !memory ||
    !Number.isFinite(memory.availableBytes) ||
    memory.availableBytes < 0 ||
    !(memory.totalBytes > 0)
  ) {
    return false
  }
  if (memory.availableBytes < Math.min(GB, memory.totalBytes * 0.05)) {
    return true
  }
  const { swapTotalBytes, swapFreeBytes } = memory
  return (
    !!swapTotalBytes &&
    swapTotalBytes > 0 &&
    swapFreeBytes !== null &&
    Number.isFinite(swapFreeBytes) &&
    swapFreeBytes >= 0 &&
    swapFreeBytes < Math.min(GB / 2, swapTotalBytes * 0.05)
  )
}
