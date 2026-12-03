/**
 * Exact secret values this process handed to a program (API keys put into a bot's or a
 * `orca keys run` child's environment). Log redaction and bot-output scrubbing replace any copy of
 * one with `[redacted]`, since a program that holds a key can print it. In memory only; values
 * shorter than 8 characters are not kept, as replacing them would mangle ordinary text.
 */
/** Exported so whatever saves such a value can refuse a shorter one, which would go unscrubbed. */
export const KNOWN_SECRET_MIN_LENGTH = 8
const MAX_VALUES = 256
const values = new Set<string>()
let sorted: string[] = []

export function rememberKnownSecretValue(value: string): void {
  if (value.length < KNOWN_SECRET_MIN_LENGTH || values.has(value)) {
    return
  }
  values.add(value)
  if (values.size > MAX_VALUES) {
    const oldest = values.values().next().value
    if (oldest !== undefined) {
      values.delete(oldest)
    }
  }
  // Longest first so a value inside another leaves no part behind.
  sorted = [...values].sort((a, b) => b.length - a.length)
}

export function knownSecretValues(): readonly string[] {
  return sorted
}

export function redactKnownSecretValues(text: string): string {
  if (sorted.length === 0 || typeof text !== 'string' || text.length === 0) {
    return text
  }
  let out = text
  for (const value of sorted) {
    if (out.includes(value)) {
      out = out.split(value).join('[redacted]')
    }
  }
  return out
}

/** Tests only. */
export function forgetKnownSecretValuesForTest(): void {
  values.clear()
  sorted = []
}
