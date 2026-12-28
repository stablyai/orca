/** decodeURIComponent that returns malformed escapes unchanged instead of throwing. */
export function decodeURIComponentOrOriginal(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}
