const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'] as const

export function formatBytes(bytes: number): string {
  const { value, unitIndex } = scaleBytes(bytes)
  return `${value.toFixed(precisionFor(value, unitIndex))} ${BYTE_UNITS[unitIndex]}`
}

/** Used over total in the total's unit and precision, e.g. "19.3/32.0 GB", "293/469 GB". */
export function formatBytesOfTotal(used: number, total: number): string {
  const { value, unitIndex } = scaleBytes(total)
  const digits = precisionFor(value, unitIndex)
  const usedValue = Math.max(0, used) / 1024 ** unitIndex
  return `${usedValue.toFixed(digits)}/${value.toFixed(digits)} ${BYTE_UNITS[unitIndex]}`
}

function scaleBytes(bytes: number): { value: number; unitIndex: number } {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return { value: 0, unitIndex: 0 }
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
  return { value: rounded, unitIndex }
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

/**
 * Whole KB rounded up below a megabyte, e.g. "2 KB"; one decimal from there, e.g. "1.9 MB", "1.5 GB", "5.0 TB".
 * `up` rounds every unit up so the printed value never reads below the real bytes; `down` never reads above them.
 */
export function formatFileSize(bytes: number, rounding?: 'up' | 'down'): string {
  const kilobytes = rounding === 'down' ? Math.floor(bytes / 1024) : Math.ceil(bytes / 1024)
  return kilobytes < 1024 ? `${kilobytes} KB` : formatMegabytesOrLarger(bytes, rounding)
}

// Why: pick each unit from the printed value so 1073741823 bytes reads "1.0 GB", not "1024.0 MB".
function formatMegabytesOrLarger(bytes: number, rounding?: 'up' | 'down'): string {
  const megabytes = toTenths(bytes, 1024 ** 2, rounding)
  if (Number(megabytes) < 1024) {
    return `${megabytes} MB`
  }
  const gigabytes = toTenths(bytes, 1024 ** 3, rounding)
  return Number(gigabytes) < 1024 ? `${gigabytes} GB` : `${toTenths(bytes, 1024 ** 4, rounding)} TB`
}

function toTenths(bytes: number, unitBytes: number, rounding: 'up' | 'down' | undefined): string {
  if (rounding === undefined) {
    return (bytes / unitBytes).toFixed(1)
  }
  // Why: dividing by a power of two is exact, so whole-tenth sizes don't drift past a ceil/floor boundary.
  const tenths = (bytes * 10) / unitBytes
  return ((rounding === 'up' ? Math.ceil(tenths) : Math.floor(tenths)) / 10).toFixed(1)
}
