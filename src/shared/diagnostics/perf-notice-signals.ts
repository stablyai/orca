/** What the perf notices read from main: in-process only, and only while a window is focused. */
export type PerfNoticeSignals = {
  disk: PerfNoticeDisk | null
  memory: PerfNoticeMemory | null
}

export type PerfNoticeDisk = { freeBytes: number; totalBytes: number }

/** includeDisk false is a memory-only request: main must not start or wait for a disk scan. */
export type PerfNoticeSignalRequest = { includeDisk?: boolean }

/** On Windows the swap fields are the commit limit and its remaining headroom, not a swap file.
 *  Each field is null when its reading is unavailable, so a valid swap reading can still
 *  count when physical availability is unknown. */
export type PerfNoticeMemory = {
  availableBytes: number | null
  totalBytes: number | null
  swapTotalBytes: number | null
  swapFreeBytes: number | null
}

const GB = 1024 ** 3

/** Under 10 GB, or under 5% on small disks: a large disk with plenty left is never "almost full". */
export function isDiskAlmostFull(disk: PerfNoticeDisk | null): boolean {
  return !!disk && disk.totalBytes > 0 && disk.freeBytes < Math.min(10 * GB, disk.totalBytes * 0.05)
}

/** Under 1 GB available, or under 5% on small machines; swap counts on its own. Each branch
 *  needs its own finite fields, so an unknown reading never counts for that branch. Thresholds
 *  are a maintainer-tunable heads-up policy (mirroring isDiskAlmostFull), not the Chromium
 *  moderate/critical levels, and may fire on a fully used swap with healthy RAM. */
export function isMemoryUnderPressure(memory: PerfNoticeMemory | null): boolean {
  if (!memory) {
    return false
  }
  const { availableBytes, totalBytes, swapTotalBytes, swapFreeBytes } = memory
  if (
    availableBytes !== null &&
    totalBytes !== null &&
    Number.isFinite(availableBytes) &&
    availableBytes >= 0 &&
    Number.isFinite(totalBytes) &&
    totalBytes > 0 &&
    availableBytes < Math.min(GB, totalBytes * 0.05)
  ) {
    return true
  }
  return (
    swapTotalBytes !== null &&
    swapFreeBytes !== null &&
    Number.isFinite(swapTotalBytes) &&
    swapTotalBytes > 0 &&
    Number.isFinite(swapFreeBytes) &&
    swapFreeBytes >= 0 &&
    swapFreeBytes < Math.min(GB / 2, swapTotalBytes * 0.05)
  )
}
