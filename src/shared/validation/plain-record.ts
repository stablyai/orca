export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function asPlainRecord(value: unknown): Record<string, unknown> | null {
  return isPlainRecord(value) ? value : null
}
