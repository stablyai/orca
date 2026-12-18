import { secretEchoForms } from '../observability/known-secret-values'
import { mergeRedactionSpans, spansOfCopies } from '../observability/redaction-spans'

/**
 * Replacing copies of a key with `[redacted]`, for main (an API's answer) and the CLI (what an
 * `orca keys run` program writes). A key can come back as saved, URL or form encoded, or escaped in
 * a JSON string, so each of those forms is replaced. Every copy is found first and overlapping
 * copies go as one, so no copy is cut short by the replacement of another.
 */
export const API_KEY_REDACTED = '[redacted]'

export function apiKeyEchoForms(values: readonly string[]): string[] {
  const forms = values.flatMap(secretEchoForms)
  return [...new Set(forms.filter((form) => form.length > 0))].sort((a, b) => b.length - a.length)
}

export function scrubApiKeyBytes(bytes: Buffer, values: readonly string[]): Buffer {
  return new ApiKeyStreamScrubber(values).finish(bytes)
}

export function scrubApiKeyText(text: string, values: readonly string[]): string {
  return scrubApiKeyBytes(Buffer.from(text, 'utf8'), values).toString('utf8')
}

/**
 * Scrubs a stream chunk by chunk. A key split across two chunks is still caught: up to one key's
 * length minus one byte is held back until the next chunk or the end.
 */
export class ApiKeyStreamScrubber {
  private readonly forms: Buffer[]
  private readonly holdBack: number
  private held: Buffer = Buffer.alloc(0)
  // How many of the held bytes already went out inside a `[redacted]`. They are kept so a copy
  // that overlaps them is still seen when its rest arrives; that rest then goes with them.
  private heldSent = 0
  private readonly marker = Buffer.from(API_KEY_REDACTED, 'utf8')

  constructor(values: readonly string[]) {
    this.forms = apiKeyEchoForms(values).map((form) => Buffer.from(form, 'utf8'))
    this.holdBack = Math.max(0, ...this.forms.map((form) => form.length - 1))
  }

  /** The part of `chunk` (plus what was held) that is safe to pass on now. */
  push(chunk: Buffer): Buffer {
    return this.scrub(Buffer.concat([this.held, chunk]), false)
  }

  /** Everything left, at the end of the stream. */
  finish(chunk: Buffer = Buffer.alloc(0)): Buffer {
    return this.scrub(Buffer.concat([this.held, chunk]), true)
  }

  private scrub(pending: Buffer, final: boolean): Buffer {
    const parts: Buffer[] = []
    // A copy that has started but not ended begins at or after `cut`.
    const cut = final ? pending.length : Math.max(0, pending.length - this.holdBack)
    let from = this.heldSent
    for (const { start, end } of mergeRedactionSpans(spansOfCopies(pending, this.forms))) {
      if (end <= from) {
        continue
      }
      if (start >= from) {
        if (start >= cut) {
          break
        }
        parts.push(pending.subarray(from, start), this.marker)
      }
      from = end
    }
    if (from < cut) {
      parts.push(pending.subarray(from, cut))
      from = cut
    }
    this.held = Buffer.from(pending.subarray(cut))
    this.heldSent = from - cut
    return Buffer.concat(parts)
  }
}
