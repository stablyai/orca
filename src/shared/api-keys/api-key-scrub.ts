/**
 * Replacing copies of a key with `[redacted]`, for main (an API's answer) and the CLI (what an
 * `orca keys run` program writes). A key can come back as saved or as a URL or form encoder writes
 * it, so each of those forms is replaced, longest first so a value inside another leaves no part.
 */
export const API_KEY_REDACTED = '[redacted]'

export function apiKeyEchoForms(values: readonly string[]): string[] {
  const forms = values.flatMap((value) => [
    value,
    encodeURIComponent(value),
    new URLSearchParams({ k: value }).toString().slice(2)
  ])
  return [...new Set(forms.filter((form) => form.length > 0))].sort((a, b) => b.length - a.length)
}

function findFirst(
  input: Buffer,
  forms: readonly Buffer[],
  from: number
): { index: number; length: number } | null {
  let best: { index: number; length: number } | null = null
  for (const form of forms) {
    const index = input.indexOf(form, from)
    if (index !== -1 && (best === null || index < best.index)) {
      best = { index, length: form.length }
    }
  }
  return best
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
    let from = 0
    for (
      let match = findFirst(pending, this.forms, from);
      match;
      match = findFirst(pending, this.forms, from)
    ) {
      parts.push(pending.subarray(from, match.index), this.marker)
      from = match.index + match.length
    }
    // A key that has started but not ended begins within the last holdBack bytes.
    const keep = final ? 0 : Math.min(pending.length - from, this.holdBack)
    parts.push(pending.subarray(from, pending.length - keep))
    this.held = Buffer.from(pending.subarray(pending.length - keep))
    return Buffer.concat(parts)
  }
}
