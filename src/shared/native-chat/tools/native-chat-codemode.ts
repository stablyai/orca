import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'

export const NATIVE_CHAT_CODEMODE_TOOL_NAME = 'codemode'

export type NativeChatCodemodeNestedCall = {
  id?: string
  name: string
  args?: unknown
  status: string
  durationMs?: number
  error?: string
  cost?: number
}

export type NativeChatCodemodeMetadata = {
  calls: NativeChatCodemodeNestedCall[]
  complete?: boolean
  fullOutputPath?: string
  durationMs?: number
}

const MAX_CALLS = 256
const MAX_ARGS_CHARS_PER_CALL = 8 * 1024
const MAX_ARGS_CHARS_TOTAL = 32 * 1024
const MAX_ERROR_CHARS = 500
const MAX_ID_CHARS = 128
const MAX_NAME_CHARS = 128
const MAX_PATH_CHARS = 1024
const MAX_PREVIEW_CHARS = 200
const SCRIPT_HEADER = /^Script (?:completed|failed)\r?\nWall time [\d.]+ seconds\r?\nOutput:\r?\n/

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function stringOf(value: unknown, maxChars: number): string | undefined {
  return typeof value === 'string' && value.trim().length > 0
    ? sliceAtCodeUnitLimit(value.trim(), maxChars)
    : undefined
}

function nonNegativeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

export function isNativeChatCodemodeToolName(name: unknown): boolean {
  return typeof name === 'string' && name.trim().toLowerCase() === NATIVE_CHAT_CODEMODE_TOOL_NAME
}

/** Pi prefixes codemode output with a two-line status header; keep the output and error text after it. */
export function stripCodemodeResultHeader(output: string): string {
  return SCRIPT_HEADER.test(output) ? output.replace(SCRIPT_HEADER, '') : output
}

/** Content text joined like Pi's own adjacent text blocks: newline only when the previous part lacks one. */
export function codemodeContentText(content: unknown): { text: string; present: boolean } {
  if (typeof content === 'string') {
    return { text: content, present: content.length > 0 }
  }
  if (!Array.isArray(content) || content.length === 0) {
    return { text: '', present: false }
  }
  let text = ''
  let lastPart = ''
  for (const entry of content) {
    const record = recordOf(entry)
    const part = typeof entry === 'string' ? entry : record?.text
    if (typeof part !== 'string') {
      continue
    }
    if (lastPart !== '' && !lastPart.endsWith('\n')) {
      text += '\n'
    }
    text += part
    if (part !== '') {
      lastPart = part
    }
  }
  return { text, present: true }
}

function boundArgumentInput(value: unknown, maxChars: number): unknown {
  if (typeof value === 'string') {
    return value.length > maxChars ? `${sliceAtCodeUnitLimit(value, maxChars - 1)}…` : value
  }
  if (value === null || typeof value !== 'object') {
    return value
  }
  try {
    const encoded = JSON.stringify(value)
    if (encoded !== undefined && encoded.length > maxChars) {
      return `${sliceAtCodeUnitLimit(encoded, maxChars - 1)}…`
    }
  } catch {
    return undefined
  }
  return value
}

function mergeCodemodeCalls(
  detailsCalls: readonly unknown[] | undefined,
  nestedCalls: readonly unknown[] | undefined,
  argsById: ReadonlyMap<string, unknown> | undefined
): NativeChatCodemodeNestedCall[] {
  const nestedEntries = (nestedCalls ?? []).map(recordOf)
  const usedNested = new Set<number>()
  const detailsEntries = detailsCalls ?? []
  const total = Math.min(MAX_CALLS, Math.max(detailsEntries.length, nestedEntries.length))
  const calls: NativeChatCodemodeNestedCall[] = []
  let argsBudget = MAX_ARGS_CHARS_TOTAL

  for (let index = 0; index < total; index += 1) {
    const detail = recordOf(detailsEntries[index])
    const id =
      stringOf(detail?.id, MAX_ID_CHARS) ?? stringOf(nestedEntries[index]?.id, MAX_ID_CHARS)
    let nestedIndex = nestedEntries.findIndex(
      (entry, entryIndex) =>
        !usedNested.has(entryIndex) && id !== undefined && stringOf(entry?.id, MAX_ID_CHARS) === id
    )
    if (nestedIndex === -1 && !usedNested.has(index) && nestedEntries[index] !== null) {
      nestedIndex = index
    }
    const nested = nestedIndex >= 0 ? (nestedEntries[nestedIndex] ?? null) : null
    if (nestedIndex >= 0) {
      usedNested.add(nestedIndex)
    }
    if (!detail && !nested) {
      continue
    }
    const name =
      stringOf(detail?.name, MAX_NAME_CHARS) ?? stringOf(nested?.name, MAX_NAME_CHARS) ?? 'tool'
    const callId = stringOf(detail?.id, MAX_ID_CHARS) ?? stringOf(nested?.id, MAX_ID_CHARS)
    const status = stringOf(detail?.status, 64) ?? stringOf(nested?.status, 64) ?? 'unknown'
    const durationMs =
      nonNegativeNumber(detail?.durationMs) ?? nonNegativeNumber(nested?.durationMs)
    const error =
      stringOf(detail?.error, MAX_ERROR_CHARS) ?? stringOf(nested?.error, MAX_ERROR_CHARS)
    const cost = nonNegativeNumber(detail?.cost) ?? nonNegativeNumber(nested?.cost)
    const rawArgs =
      (callId && argsById?.get(callId)) ?? nested?.arguments ?? nested?.args ?? detail?.args
    const boundedArgs =
      rawArgs === undefined || argsBudget <= 0
        ? undefined
        : boundArgumentInput(rawArgs, Math.min(MAX_ARGS_CHARS_PER_CALL, argsBudget))
    if (boundedArgs !== undefined) {
      const used =
        typeof boundedArgs === 'string'
          ? boundedArgs.length
          : (() => {
              try {
                return JSON.stringify(boundedArgs)?.length ?? 0
              } catch {
                return 0
              }
            })()
      argsBudget = Math.max(0, argsBudget - used)
    }
    calls.push({
      ...(callId ? { id: callId } : {}),
      name,
      ...(boundedArgs === undefined ? {} : { args: boundedArgs }),
      status,
      ...(durationMs === undefined ? {} : { durationMs }),
      ...(error === undefined ? {} : { error }),
      ...(cost === undefined ? {} : { cost })
    })
  }

  // Calls recorded only by nestedCalls beyond details entries (details omitted) keep their order.
  for (const [index, entry] of nestedEntries.entries()) {
    if (usedNested.has(index) || !entry || calls.length >= MAX_CALLS) {
      continue
    }
    const callId = stringOf(entry.id, MAX_ID_CHARS)
    const rawArgs = (callId && argsById?.get(callId)) ?? entry.arguments ?? entry.args
    const boundedArgs =
      rawArgs === undefined || argsBudget <= 0
        ? undefined
        : boundArgumentInput(rawArgs, Math.min(MAX_ARGS_CHARS_PER_CALL, argsBudget))
    if (boundedArgs !== undefined) {
      argsBudget = Math.max(
        0,
        argsBudget -
          (typeof boundedArgs === 'string'
            ? boundedArgs.length
            : (JSON.stringify(boundedArgs)?.length ?? 0))
      )
    }
    const error = stringOf(entry.error, MAX_ERROR_CHARS)
    const durationMs = nonNegativeNumber(entry.durationMs)
    const cost = nonNegativeNumber(entry.cost)
    calls.push({
      ...(callId ? { id: callId } : {}),
      name: stringOf(entry.name, MAX_NAME_CHARS) ?? 'tool',
      ...(boundedArgs === undefined ? {} : { args: boundedArgs }),
      status: stringOf(entry.status, 64) ?? 'unknown',
      ...(durationMs === undefined ? {} : { durationMs }),
      ...(error === undefined ? {} : { error }),
      ...(cost === undefined ? {} : { cost })
    })
  }
  return calls
}

export function codemodeMetadataFromResult(input: {
  details?: unknown
  nestedCalls?: unknown
  durationMs?: number
  argsById?: ReadonlyMap<string, unknown>
}): NativeChatCodemodeMetadata {
  const details = recordOf(input.details)
  const nested = recordOf(input.nestedCalls)
  const detailsCalls = Array.isArray(details?.calls) ? details.calls : undefined
  const nestedCalls = Array.isArray(nested?.calls) ? nested.calls : undefined
  const fullOutputPath =
    stringOf(details?.fullOutputPath, MAX_PATH_CHARS) ??
    stringOf(nested?.fullOutputPath, MAX_PATH_CHARS)
  const durationMs = nonNegativeNumber(input.durationMs)
  return {
    calls: mergeCodemodeCalls(detailsCalls, nestedCalls, input.argsById),
    ...(typeof nested?.complete === 'boolean' ? { complete: nested.complete } : {}),
    ...(fullOutputPath === undefined ? {} : { fullOutputPath }),
    ...(durationMs === undefined ? {} : { durationMs })
  }
}

export function codemodeScriptText(input: unknown): { code: string; truncated: boolean } | null {
  if (typeof input === 'string') {
    const trimmed = input.trimStart()
    if (trimmed.startsWith('{')) {
      try {
        const parsed: unknown = JSON.parse(input)
        const record = recordOf(parsed)
        if (record && typeof record.code === 'string') {
          return { code: record.code, truncated: record.codeTruncated === true }
        }
      } catch {
        // A raw script can start with a block; keep it as source below.
      }
    }
    return { code: input, truncated: false }
  }
  const record = recordOf(input)
  if (!record) {
    return null
  }
  if (typeof record.code === 'string') {
    return {
      code: record.code,
      truncated: record.codeTruncated === true
    }
  }
  if (record.truncated === true && typeof record.head === 'string') {
    const match = /"code"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(record.head)
    if (match?.[1]) {
      try {
        const decoded: unknown = JSON.parse(`"${match[1]}"`)
        if (typeof decoded === 'string') {
          return { code: decoded, truncated: true }
        }
      } catch {
        // The bounded JSON head may split an escape sequence.
      }
    }
  }
  return null
}

export function codemodeScriptPreview(input: unknown): string {
  const code = codemodeScriptText(input)?.code
  if (!code) {
    return ''
  }
  const line = code.split(/\r?\n/).find((candidate) => candidate.trim().length > 0) ?? ''
  return sliceAtCodeUnitLimit(line.trim().replace(/\s+/g, ' '), MAX_PREVIEW_CHARS)
}

export function codemodeArgsPreview(args: unknown, maxChars = 160): string {
  if (args === undefined || args === null || args === '') {
    return ''
  }
  let text: string
  if (typeof args === 'string') {
    text = args
  } else {
    try {
      text = JSON.stringify(args) ?? ''
    } catch {
      text = String(args)
    }
  }
  const collapsed = text.replace(/\s+/g, ' ').trim()
  if (!collapsed) {
    return ''
  }
  return collapsed.length <= maxChars
    ? collapsed
    : `${sliceAtCodeUnitLimit(collapsed, maxChars - 1)}…`
}

export function codemodeMetadataOf(
  call: { codemode?: NativeChatCodemodeMetadata },
  result?: { codemode?: NativeChatCodemodeMetadata }
): NativeChatCodemodeMetadata | null {
  return call.codemode ?? result?.codemode ?? null
}
