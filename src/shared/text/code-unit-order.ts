/** Byte-wise code-unit order, not localeCompare: that returns 0 for canonically equivalent but
 *  distinct strings (e.g. NFC vs NFD), which must not compare equal as ordering keys. */
export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}
