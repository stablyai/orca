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

/** One-decimal size, e.g. "512 B", "1.5 KB", "12.3 MB", "1.5 GB". */
export function formatBytesOneDecimal(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`
  }
  // Why: pick the unit from the printed KB so 1048575 bytes reads "1.0 MB", not "1024.0 KB".
  const kilobytes = Math.round((bytes / 1024) * 10) / 10
  return kilobytes < 1024 ? `${kilobytes.toFixed(1)} KB` : formatMegabytesOrLarger(bytes)
}

/** Whole KB rounded up below a megabyte, e.g. "2 KB"; one decimal from there, e.g. "1.9 MB", "1.5 GB", "5.0 TB". */
export function formatFileSize(bytes: number): string {
  const kilobytes = Math.ceil(bytes / 1024)
  return kilobytes < 1024 ? `${kilobytes} KB` : formatMegabytesOrLarger(bytes)
}

// Why: pick each unit from the printed value so 1073741823 bytes reads "1.0 GB", not "1024.0 MB".
function formatMegabytesOrLarger(bytes: number): string {
  const megabytes = (bytes / 1024 ** 2).toFixed(1)
  if (Number(megabytes) < 1024) {
    return `${megabytes} MB`
  }
  const gigabytes = (bytes / 1024 ** 3).toFixed(1)
  return Number(gigabytes) < 1024 ? `${gigabytes} GB` : `${(bytes / 1024 ** 4).toFixed(1)} TB`
}
