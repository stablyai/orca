// Streaming bounds memory; these caps bound unattended transfers until the UI offers progress and cancellation.
export const REMOTE_IMPORT_MAX_FILE_BYTES = 2 * 1024 * 1024 * 1024
export const REMOTE_IMPORT_MAX_TOTAL_BYTES = 8 * 1024 * 1024 * 1024

/** Rounds up, so a size over a ceiling never renders as the ceiling itself. */
export function formatByteCeiling(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  // Why: pick the unit from the rounded value so 1073741823 bytes reads "1 GB", not "1024 MB".
  while (Math.ceil(value * 10) / 10 >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  const rounded = Math.ceil(value * 10) / 10
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)} ${units[unit]}`
}

/** Why an upload is over the remote import budget, or null when it fits. */
export function describeRemoteImportBudgetExcess(
  displayName: string,
  fileBytes: number,
  totalBytes: number
): string | null {
  if (fileBytes > REMOTE_IMPORT_MAX_FILE_BYTES) {
    return (
      `'${displayName}' is ${formatByteCeiling(fileBytes)}, over the ` +
      `${formatByteCeiling(REMOTE_IMPORT_MAX_FILE_BYTES)} per-file remote import limit`
    )
  }
  if (totalBytes > REMOTE_IMPORT_MAX_TOTAL_BYTES) {
    return (
      `This import is ${formatByteCeiling(totalBytes)}, over the ` +
      `${formatByteCeiling(REMOTE_IMPORT_MAX_TOTAL_BYTES)} total remote import limit`
    )
  }
  return null
}
