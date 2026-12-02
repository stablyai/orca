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

const MAX_ERROR_EXTRACT_DEPTH = 16
const MAX_ERROR_EXTRACT_VISITS = 64

function extractErrorText(root: unknown): string | undefined {
  const stack: { value: unknown; depth: number }[] = [{ value: root, depth: 0 }]
  const visited = new Set<object>()

  while (stack.length > 0) {
    const current = stack.pop()!
    const { value, depth } = current
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed) {
        return trimmed
      }
      continue
    }
    if (
      depth >= MAX_ERROR_EXTRACT_DEPTH ||
      visited.size >= MAX_ERROR_EXTRACT_VISITS ||
      !isRecord(value) ||
      visited.has(value)
    ) {
      continue
    }
    visited.add(value)
    // Push in reverse priority order so message is checked before error, then detail.
    if (value.detail !== undefined) {
      stack.push({ value: value.detail, depth: depth + 1 })
    }
    if (value.error !== undefined) {
      stack.push({ value: value.error, depth: depth + 1 })
    }
    if (value.message !== undefined) {
      stack.push({ value: value.message, depth: depth + 1 })
    }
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

type LineBraceSummary = {
  valid: boolean
  delta: number
  minPrefix: number
}

function startsLikeJsonObject(trimmed: string): boolean {
  if (!trimmed.startsWith('{')) {
    return false
  }
  for (let index = 1; index < trimmed.length; index += 1) {
    const code = trimmed.charCodeAt(index)
    if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) {
      continue
    }
    return code === 0x22 || code === 0x7d
  }
  return true
}

function analyzeLineBraces(line: string): LineBraceSummary {
  let depth = 0
  let minPrefix = 0
  let inString = false
  let escaped = false

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (char === '\\') {
        escaped = true
      } else if (char === '"') {
        inString = false
      }
      continue
    }
    if (char === '"') {
      inString = true
    } else if (char === '{') {
      depth += 1
    } else if (char === '}') {
      depth -= 1
      if (depth < minPrefix) {
        minPrefix = depth
      }
    }
  }

  // Valid JSON strings cannot contain raw unescaped newlines.
  return { valid: !inString, delta: depth, minPrefix }
}

function hasValidMultilineObjectBody(
  lines: readonly string[],
  start: number,
  end: number,
  nextNonBlank: Int32Array
): boolean {
  const firstLine = lines[start].trim()
  if (firstLine.length > 1) {
    return true
  }
  const nextIndex = nextNonBlank[start + 1]
  if (nextIndex < 0 || nextIndex > end) {
    return false
  }
  const nextChar = lines[nextIndex].trimStart().charCodeAt(0)
  return nextChar === 0x22 || nextChar === 0x7d
}

const MULTILINE_ROOT_CHAR_MULTIPLIER = 3

function parseJsonObjects(lines: readonly string[]): unknown[] {
  const lineCount = lines.length
  const singleLineCandidates = new Uint8Array(lineCount)
  const matchEnd = new Int32Array(lineCount).fill(-1)
  const prefixChars = new Float64Array(lineCount + 1)

  const openStack: { index: number; depth: number }[] = []
  let depth = 0

  for (let index = 0; index < lineCount; index += 1) {
    const line = lines[index]
    prefixChars[index + 1] = prefixChars[index] + line.length + 1

    const trimmed = line.trim()
    const maybeObjectStart = startsLikeJsonObject(trimmed)
    if (openStack.length === 0 && !maybeObjectStart) {
      continue
    }

    const summary = analyzeLineBraces(line)
    if (!summary.valid) {
      openStack.length = 0
      depth = 0
      continue
    }

    const startDepth = depth
    const lowDepth = depth + summary.minPrefix
    const endDepth = depth + summary.delta

    while (openStack.length > 0 && lowDepth <= openStack.at(-1)!.depth) {
      const candidate = openStack.pop()!
      if (lowDepth === candidate.depth && endDepth === candidate.depth) {
        matchEnd[candidate.index] = index
      }
    }

    if (maybeObjectStart && summary.minPrefix >= 0) {
      if (summary.delta === 0) {
        singleLineCandidates[index] = 1
      } else if (summary.delta > 0) {
        openStack.push({ index, depth: startDepth })
      }
    }

    depth = openStack.length === 0 ? 0 : endDepth
  }

  const nextNonBlank = new Int32Array(lineCount + 1).fill(-1)
  for (let index = lineCount - 1; index >= 0; index -= 1) {
    nextNonBlank[index] = lines[index].trim().length > 0 ? index : nextNonBlank[index + 1]
  }

  const objects: unknown[] = []
  let currentRootEnd = -1
  let rootMultilineCharBudget = 0

  for (let index = 0; index < lineCount; index += 1) {
    if (singleLineCandidates[index] === 1) {
      try {
        const value: unknown = JSON.parse(lines[index].trim())
        if (isRecord(value)) {
          objects.push(value)
          continue
        }
      } catch {
        // Tolerate benign log lines that happen to start with '{'.
      }
    }

    const end = matchEnd[index]
    if (end < 0) {
      continue
    }
    const candidateChars = prefixChars[end + 1] - prefixChars[index] - 1
    if (index > currentRootEnd) {
      currentRootEnd = end
      rootMultilineCharBudget = candidateChars * MULTILINE_ROOT_CHAR_MULTIPLIER
    }
    if (!hasValidMultilineObjectBody(lines, index, end, nextNonBlank)) {
      continue
    }
    if (candidateChars > rootMultilineCharBudget) {
      continue
    }
    rootMultilineCharBudget -= candidateChars
    try {
      const value: unknown = JSON.parse(lines.slice(index, end + 1).join('\n'))
      if (isRecord(value)) {
        objects.push(value)
        index = end
      }
    } catch {
      // Not a valid multi-line JSON object; keep scanning from the next line.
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
