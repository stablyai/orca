export type PtyIncarnationId = string

// Unknown to known is the same process registering its incarnation, as registration treats it.
export function isSuccessor(
  expected: PtyIncarnationId | null | undefined,
  current: PtyIncarnationId | null | undefined
): boolean {
  return expected != null && current != null && current !== expected
}

export function isPtyIncarnationId(value: unknown): value is PtyIncarnationId {
  return typeof value === 'string' && value.length > 0 && value.length <= 128
}
