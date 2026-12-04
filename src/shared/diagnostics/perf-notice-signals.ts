/** What the perf notices read from main: in-process only, and only while a window is focused. */
export type PerfNoticeSignals = {
  disk: PerfNoticeDisk | null
}

export type PerfNoticeDisk = { freeBytes: number; totalBytes: number }

export type CodexHistoryNoticeReading =
  | { status: 'small' | 'unknown' }
  | { status: 'large'; freeableBytes: number; complete: boolean }

const GB = 1024 ** 3

/** The disk notice's 10 GB floor: Codex history this large is worth a suggestion. */
export const CODEX_HISTORY_NOTICE_BYTES = 10 * GB

/** Verified subtotal large enough to show an interim lower bound while the scan finishes. */
export const CODEX_HISTORY_INTERIM_BYTES = 1 * GB

/** Under 10 GB, or under 5% on small disks: a large disk with plenty left is never "almost full". */
export function isDiskAlmostFull(disk: PerfNoticeDisk | null): boolean {
  return !!disk && disk.totalBytes > 0 && disk.freeBytes < Math.min(10 * GB, disk.totalBytes * 0.05)
}
