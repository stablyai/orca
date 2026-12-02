import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { textGenerationFailure } from '../text-generation-failure-copy'
import type { GenerationOutputParse } from './opencode-generation-output'

export function buildAntigravityGenerationInput(prompt: string): string {
  return `${JSON.stringify({
    event: 'user',
    message: { role: 'user', content: [{ type: 'text', text: prompt }] }
  })}\n`
}

const eventSchema = lazyZodSchema(() => z.object({ event: z.string() }))
const resultSchema = lazyZodSchema(() =>
  z.object({
    status: z.string(),
    response: z.unknown().optional(),
    error: z.unknown().optional(),
    message: z.unknown().optional()
  })
)
const resultEventSchema = lazyZodSchema(() => eventSchema.extend({ result: resultSchema }))

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function extractErrorText(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed || undefined
  }
  if (isRecord(value)) {
    return (
      extractErrorText(value.message) ??
      extractErrorText(value.error) ??
      extractErrorText(value.detail)
    )
  }
  return undefined
}

function extractResultError(result: z.infer<typeof resultSchema>, streamError?: string): string {
  return (
    extractErrorText(result.error) ??
    extractErrorText(result.message) ??
    streamError ??
    extractErrorText(result.response) ??
    'Antigravity reported an error.'
  )
}

function scanBraceDelta(
  line: string,
  state: { depth: number; inString: boolean; escaped: boolean }
): boolean {
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (state.inString) {
      if (state.escaped) {
        state.escaped = false
      } else if (char === '\\') {
        state.escaped = true
      } else if (char === '"') {
        state.inString = false
      }
      continue
    }
    if (char === '"') {
      state.inString = true
    } else if (char === '{') {
      state.depth += 1
    } else if (char === '}') {
      state.depth -= 1
      if (state.depth < 0) {
        return false
      }
    }
  }
  // Valid JSON strings cannot contain raw unescaped newlines.
  return !state.inString
}

function parseJsonObjects(lines: readonly string[]): unknown[] {
  const objects: unknown[] = []
  let multilineSteps = 0
  const maxMultilineSteps = Math.max(lines.length * 4, 4096)

  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index].trim()
    if (!trimmed.startsWith('{')) {
      continue
    }
    try {
      const value: unknown = JSON.parse(trimmed)
      if (isRecord(value)) {
        objects.push(value)
        continue
      }
    } catch {
      // Tolerate benign log lines or the start of a multi-line JSON object.
    }
    if (multilineSteps >= maxMultilineSteps) {
      continue
    }
    const state = { depth: 0, inString: false, escaped: false }
    if (!scanBraceDelta(trimmed, state) || state.depth <= 0) {
      continue
    }
    for (let end = index + 1; end < lines.length && multilineSteps < maxMultilineSteps; end += 1) {
      multilineSteps += 1
      if (!scanBraceDelta(lines[end], state)) {
        break
      }
      if (state.depth === 0) {
        try {
          const value: unknown = JSON.parse(lines.slice(index, end + 1).join('\n'))
          if (isRecord(value)) {
            objects.push(value)
            index = end
          }
        } catch {
          // Not a valid multi-line JSON object; keep scanning from the next line.
        }
        break
      }
    }
  }
  return objects
}

export function parseAntigravityGenerationOutput(stdout: string): GenerationOutputParse {
  const lines = stdout.replace(/^\uFEFF/, '').split(/\r?\n/)
  const hasContent = lines.some((line) => line.trim().length > 0)
  let sawEvent = false
  let streamError: string | undefined
  let response: string | undefined

  for (const value of parseJsonObjects(lines)) {
    const event = eventSchema.safeParse(value)
    if (!event.success) {
      continue
    }
    sawEvent = true
    if (event.data.event === 'error' && isRecord(value)) {
      streamError =
        extractErrorText(value.error) ??
        extractErrorText(value.message) ??
        'Antigravity reported an error.'
      continue
    }
    if (event.data.event === 'result') {
      const parsed = resultEventSchema.safeParse(value)
      if (!parsed.success) {
        return { ok: false, ...textGenerationFailure('antigravityInvalidResult') }
      }
      const { result } = parsed.data
      if (result.status !== 'SUCCESS') {
        return { ok: false, error: extractResultError(result, streamError) }
      }
      if (typeof result.response !== 'string') {
        return { ok: false, ...textGenerationFailure('antigravityInvalidResult') }
      }
      response = result.response
    }
  }

  if (response !== undefined) {
    return { ok: true, text: response }
  }
  if (streamError !== undefined) {
    return { ok: false, error: streamError }
  }
  if (hasContent && !sawEvent) {
    return { ok: false, ...textGenerationFailure('antigravityInvalidEvents') }
  }
  return { ok: false, ...textGenerationFailure('antigravityNoFinalResult') }
}
