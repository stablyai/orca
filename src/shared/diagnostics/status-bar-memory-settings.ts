export type StatusBarMemorySettings = {
  /** Live Orca app memory beside the Resource Manager icon; off stops its sampling. */
  showStatusBarMemory?: boolean
}

/** Older snapshots never show as the status bar's Orca figure. */
export const STATUS_BAR_MEMORY_MAX_AGE_MS = 10 * 60_000

export function isStatusBarMemoryShown(
  settings: StatusBarMemorySettings | null | undefined
): boolean {
  return settings?.showStatusBarMemory !== false
}
