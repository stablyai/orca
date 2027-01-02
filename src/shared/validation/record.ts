/** Any non-null object, arrays included; use `isPlainRecord` to turn arrays away. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
