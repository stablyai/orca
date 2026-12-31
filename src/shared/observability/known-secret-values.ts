import { encodeWellFormedURIComponent } from '../text/well-formed-uri-component'
import {
  mergeRedactionSpans,
  replaceRedactionSpans,
  spansOfCopies,
  type RedactionSpan
} from './redaction-spans'

/**
 * Exact secret values this process handed to a program (API keys put into a bot's or a
 * `orca keys run` child's environment). Log redaction and bot-output scrubbing replace any copy of
 * one with `[redacted]`, since a program that holds a key can print it. In memory only, and kept
 * for the whole run: a program may print a key it got hours ago. Values shorter than 8 characters
 * are not kept, as replacing them would mangle ordinary text.
 */
/** Exported so whatever saves such a value can refuse a shorter one, which would go unscrubbed. */
export const KNOWN_SECRET_MIN_LENGTH = 8
const values = new Set<string>()
let sorted: string[] = []

/**
 * The forms a program or an API may print a secret in: as saved, URL encoded, form encoded, and
 * escaped inside a JSON string (also with `/` escaped, as some encoders write it).
 */
export function secretEchoForms(value: string): string[] {
  const json = JSON.stringify(value).slice(1, -1)
  return [
    value,
    // A lone surrogate (a clipped emoji) would make encodeURIComponent throw.
    encodeWellFormedURIComponent(value),
    new URLSearchParams({ k: value }).toString().slice(2),
    json,
    json.replaceAll('/', '\\/')
  ]
}

export function rememberKnownSecretValue(value: string): void {
  if (value.length < KNOWN_SECRET_MIN_LENGTH || values.has(value)) {
    return
  }
  // Forms first, so the value is never kept without them.
  const forms = secretEchoForms(value)
  values.add(value)
  // Longest first so a value inside another leaves no part behind.
  sorted = [...new Set([...sorted, ...forms])].sort((a, b) => b.length - a.length)
}

/** Every form of every value kept, longest first. */
export function knownSecretValues(): readonly string[] {
  return sorted
}

/** A credential a detector found: `span` is what it redacts, `reach` all it matched (a label too). */
export type FoundCredential = { reach: { start: number; end: number }; span: RedactionSpan }

/**
 * Replaces every copy of a known value with `valueMark` (`[redacted]` unless given). A credential
 * `findCredentials` sees in the original text that overlaps or touches one is replaced whole with
 * it, under the credential's tag, and so is one that overlaps or touches such a credential's
 * replaced part, and so on. So neither the rest of a provider token, nor the rest of a credential
 * whose label or URL scheme sits inside the value or inside a credential replaced with it, stays
 * visible once the value has been marked. Touching counts because `redactString`'s mark is all
 * letters: `…-Bearer token` right after a value would lose the word boundary its detector needs.
 */
export function redactKnownSecretValues(
  text: string,
  findCredentials: (text: string) => Iterable<FoundCredential> = () => [],
  valueMark = '[redacted]'
): string {
  if (sorted.length === 0 || typeof text !== 'string' || text.length === 0) {
    return text
  }
  const known = mergeRedactionSpans(spansOfCopies(text, sorted))
  if (known.length === 0) {
    return text
  }
  const credentials = credentialsReaching(known, findCredentials(text))
  return replaceRedactionSpans(text, [...known, ...credentials], valueMark)
}

/** The spans of the credentials whose reach overlaps or touches a span taken, starting from `seeds`. */
function credentialsReaching(
  seeds: readonly RedactionSpan[],
  found: Iterable<FoundCredential>
): RedactionSpan[] {
  const credentials = [...found].sort((a, b) => a.reach.start - b.reach.start)
  const ends = new FurthestReach(credentials.map(({ reach }) => reach.end))
  const taken: RedactionSpan[] = []
  const pending = [...seeds]
  for (let span = pending.pop(); span; span = pending.pop()) {
    // Those starting at or before the span's end; of them, each that ends at or after its start.
    const before = countStartingBy(credentials, span.end)
    for (let i = ends.furthest(before); i !== -1 && ends.end(i) >= span.start;) {
      ends.take(i)
      taken.push(credentials[i]!.span)
      pending.push(credentials[i]!.span)
      i = ends.furthest(before)
    }
  }
  return taken
}

/** How many of `credentials` (sorted by reach start) start at or before `at`. */
function countStartingBy(credentials: readonly FoundCredential[], at: number): number {
  let low = 0
  let high = credentials.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (credentials[middle]!.reach.start <= at) {
      low = middle + 1
    } else {
      high = middle
    }
  }
  return low
}

/**
 * Of the first n credentials, the one not yet taken whose reach ends furthest, in log time: a
 * segment tree, so each credential is found once however many spans are checked against it.
 */
class FurthestReach {
  private readonly size: number
  // Per node, the index of the credential not yet taken that ends furthest below it, or -1.
  private readonly tree: Int32Array

  constructor(private readonly ends: readonly number[]) {
    this.size = 1
    while (this.size < ends.length) {
      this.size *= 2
    }
    this.tree = new Int32Array(2 * this.size).fill(-1)
    for (let i = 0; i < ends.length; i++) {
      this.tree[this.size + i] = i
    }
    for (let node = this.size - 1; node > 0; node--) {
      this.tree[node] = this.further(this.tree[2 * node]!, this.tree[2 * node + 1]!)
    }
  }

  end(i: number): number {
    return this.ends[i]!
  }

  furthest(count: number): number {
    let best = -1
    for (let low = this.size, high = this.size + count; low < high; low >>= 1, high >>= 1) {
      if (low & 1) {
        best = this.further(best, this.tree[low++]!)
      }
      if (high & 1) {
        best = this.further(best, this.tree[--high]!)
      }
    }
    return best
  }

  take(i: number): void {
    let node = this.size + i
    this.tree[node] = -1
    for (node >>= 1; node > 0; node >>= 1) {
      this.tree[node] = this.further(this.tree[2 * node]!, this.tree[2 * node + 1]!)
    }
  }

  private further(a: number, b: number): number {
    if (a === -1 || b === -1) {
      return a === -1 ? b : a
    }
    return this.ends[b]! > this.ends[a]! ? b : a
  }
}

/** Tests only. */
export function forgetKnownSecretValuesForTest(): void {
  values.clear()
  sorted = []
}
