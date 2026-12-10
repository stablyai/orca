// Shorter values would erase ordinary words from logs.
const MIN_KNOWN_SECRET_LENGTH = 6
const MAX_KNOWN_SECRETS = 256

type KnownSecret = { value: string; name: string; at: number }

let seq = 0
// Longest first, so a value inside another leaves no part behind.
let known: KnownSecret[] = []

/** Remembers `value` so redaction replaces it with `[redacted:NAME]`. */
export function rememberKnownSecret(name: string, value: string): void {
  if (value.length < MIN_KNOWN_SECRET_LENGTH) {
    return
  }
  const kept = known.filter((entry) => entry.value !== value)
  kept.push({ value, name, at: ++seq })
  if (kept.length > MAX_KNOWN_SECRETS) {
    const oldest = kept.reduce((a, b) => (a.at <= b.at ? a : b))
    kept.splice(kept.indexOf(oldest), 1)
  }
  known = kept.sort((a, b) => b.value.length - a.value.length)
}

export function redactKnownSecrets(text: string): string {
  if (known.length === 0 || text.length === 0) {
    return text
  }
  let out = text
  for (const { value, name } of known) {
    if (out.includes(value)) {
      out = out.split(value).join(`[redacted:${name}]`)
    }
  }
  return out
}
