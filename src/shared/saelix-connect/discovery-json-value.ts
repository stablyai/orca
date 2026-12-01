const MAX_JSON_DEPTH = 32
const MAX_JSON_ARRAY_LENGTH = 10_000
const MAX_JSON_OBJECT_MEMBERS = 1_000

export type JsonObject = Record<string, unknown>

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * `02-discovery.md` section 4 applies after parsing: depth, array length and object
 * member count are checked on the parsed value, never on the serialized text.
 */
export function jsonSizeViolation(
  value: unknown
): 'manifest_too_deep' | 'manifest_too_many_elements' | 'manifest_too_many_members' | null {
  const seen = new WeakSet<object>()
  const pending: { value: unknown; depth: number }[] = [{ value, depth: 1 }]
  while (pending.length > 0) {
    const entry = pending.pop()
    if (entry === undefined) {
      continue
    }
    const current = entry.value
    if (typeof current !== 'object' || current === null) {
      continue
    }
    if (seen.has(current)) {
      continue
    }
    seen.add(current)
    if (entry.depth > MAX_JSON_DEPTH) {
      return 'manifest_too_deep'
    }
    if (Array.isArray(current)) {
      if (current.length > MAX_JSON_ARRAY_LENGTH) {
        return 'manifest_too_many_elements'
      }
      for (const item of current) {
        pending.push({ value: item, depth: entry.depth + 1 })
      }
      continue
    }
    const members = Object.values(current)
    if (members.length > MAX_JSON_OBJECT_MEMBERS) {
      return 'manifest_too_many_members'
    }
    for (const member of members) {
      pending.push({ value: member, depth: entry.depth + 1 })
    }
  }
  return null
}
