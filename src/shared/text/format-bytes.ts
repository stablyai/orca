const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'] as const

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B'
  }

  let value = bytes
  let unitIndex = 0
  while (value >= 1024 && unitIndex < BYTE_UNITS.length - 1) {
    value /= 1024
    unitIndex += 1
  }

  // Why: rounding can carry into the next unit or precision band (1023.6 B, 9.996 KB).
  let rounded = Number(value.toFixed(precisionFor(value, unitIndex)))
  if (rounded >= 1024 && unitIndex < BYTE_UNITS.length - 1) {
    rounded /= 1024
    unitIndex += 1
  }
  return `${rounded.toFixed(precisionFor(rounded, unitIndex))} ${BYTE_UNITS[unitIndex]}`
}

function precisionFor(value: number, unitIndex: number): number {
  return value >= 100 || unitIndex === 0 ? 0 : value >= 10 ? 1 : 2
}

/** One-decimal KB/MB label with no larger unit, e.g. "512 B", "1.5 KB", "12.3 MB". */
export function formatBytesOneDecimal(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`
  }
  // Why: pick the unit from the printed KB so 1048575 bytes reads "1.0 MB", not "1024.0 KB".
  const kilobytes = Math.round((bytes / 1024) * 10) / 10
  return kilobytes < 1024
    ? `${kilobytes.toFixed(1)} KB`
    : `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** Whole KB rounded up below a megabyte, e.g. "2 KB"; "1.9 MB" from it up, so 1048575 bytes reads "1.0 MB". */
export function formatFileSize(bytes: number): string {
  const kilobytes = Math.ceil(bytes / 1024)
  return kilobytes < 1024 ? `${kilobytes} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
