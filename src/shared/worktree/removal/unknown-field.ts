function isUnknownRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Reads one field of an untyped value (an error, an RPC envelope) without asserting its shape. */
export function readUnknownField(value: unknown, key: string): unknown {
  return isUnknownRecord(value) ? value[key] : undefined
}
