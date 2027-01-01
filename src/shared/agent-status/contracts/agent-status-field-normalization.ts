// Share single-line previews and multiline bodies with surrogate-safe cuts; agent-status-types.ts owns payload shapes and caps.

import { chatPromptTextWithoutAttachments } from '../../native-chat/attachments/chat-attachment-tokens'
import { flattenRetainedSlice } from '../../text/flatten-retained-slice'
import { ownRetainedString } from '../../text/own-retained-string'
import { compactDispatchPromptForStatus } from '../../orchestration/workers/orca-dispatch-status-prompt'
import { BOT_CREATED_STATUS_LABEL, isBotCreatedKickoff } from '../../bot-created-kickoff'
import { tookOverStatusLabel } from '../../native-chat/took-over-notice'
import { isWhitespaceCode } from '../../text/whitespace-code'

/** Maximum character length for the prompt field. Truncated on parse. */
export const AGENT_STATUS_MAX_FIELD_LENGTH = 200
/** Maximum character length for the toolInput preview. */
export const AGENT_STATUS_TOOL_INPUT_MAX_LENGTH = 160
/** Maximum character length for the agentType label. Truncated on parse. */
export const AGENT_TYPE_MAX_LENGTH = 40
export const AGENT_MODEL_MAX_LENGTH = 120

const LINE_SEPARATORS = /[\n\r\u2028\u2029]/
const SINGLE_LINE_FIELD_SCAN_OVERHEAD = 64
const SINGLE_LINE_FIELD_SCAN_MULTIPLIER = 8

// Drop high surrogates stranded by a cut so preview/body paths cannot render a replacement glyph.
function truncatePreservingSurrogates(value: string, maxLength: number): string {
  if (value.length < maxLength) {
    return value
  }
  let truncated = value.length === maxLength ? value : value.slice(0, maxLength)
  const lastCode = truncated.charCodeAt(truncated.length - 1)
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    truncated = truncated.slice(0, -1)
  }
  return truncated
}

/** Normalize a status field: trim, collapse to single line, truncate. */
function normalizeField(value: unknown, maxLength: number = AGENT_STATUS_MAX_FIELD_LENGTH): string {
  if (typeof value !== 'string') {
    return ''
  }
  return normalizeSingleLinePreview(value, maxLength)
}

/** Normalize the agent prompt field, compacting Orca dispatch preambles. */
export function normalizePromptField(value: unknown, preview = normalizeSingleLinePreview): string {
  if (typeof value !== 'string') {
    return ''
  }
  if (isBotCreatedKickoff(value)) {
    return BOT_CREATED_STATUS_LABEL
  }
  const tookOver = tookOverStatusLabel(value)
  if (tookOver !== null) {
    return preview(tookOver, AGENT_STATUS_MAX_FIELD_LENGTH)
  }
  return (
    compactDispatchPromptForStatus(value, AGENT_STATUS_MAX_FIELD_LENGTH, preview) ??
    preview(value, AGENT_STATUS_MAX_FIELD_LENGTH)
  )
}

// Live status also supplies first-work naming. Other readers need the original prompt preview.
export function normalizeStatusPromptField(value: unknown): string {
  return normalizePromptField(value, (text, maxLength) => {
    const source = text.slice(0, previewScanLimit(maxLength))
    const mode = source.length < text.length ? 'clipped-preview' : 'preview'
    return normalizeSingleLinePreview(chatPromptTextWithoutAttachments(source, mode), maxLength)
  })
}

// Bound attachment scans and whitespace folding even for paste-sized prompts.
function previewScanLimit(maxLength: number): number {
  return maxLength * SINGLE_LINE_FIELD_SCAN_MULTIPLIER + SINGLE_LINE_FIELD_SCAN_OVERHEAD
}

function normalizeSingleLinePreview(value: string, maxLength: number): string {
  const scanEnd = Math.min(value.length, previewScanLimit(maxLength))
  let index = 0
  while (index < scanEnd && isWhitespaceCode(value.charCodeAt(index))) {
    index++
  }

  const normalized = normalizeSeparators(value, index, scanEnd, maxLength, false)
  return truncatePreservingSurrogates(
    normalized.length < maxLength ? trimTrailingWhitespace(normalized) : normalized,
    maxLength
  )
}

// Preserve pre-wrap paragraph structure; normalize CRLF and cap paragraph gaps at one blank line.
function normalizeMultilineField(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') {
    return ''
  }
  // Fold U+2028/U+2029 before capping blank lines: pre-wrap renders them as breaks, otherwise paragraph-separator runs bypass the cap. Order: CRLF, bare CR, Unicode separators, blank-line collapse.
  const trimmed = value.trim()
  return truncatePreservingSurrogates(
    normalizeSeparators(trimmed, 0, trimmed.length, maxLength, true),
    maxLength
  )
}

function normalizeSeparators(
  value: string,
  start: number,
  end: number,
  maxLength: number,
  multiline: boolean
): string {
  if (start === end) {
    return ''
  }
  if (value.length <= 512 && value.length <= maxLength && !LINE_SEPARATORS.test(value)) {
    const plain = value.slice(start, end)
    return plain.length <= 12 ? plain : flattenRetainedSlice(plain)
  }
  const keep = multiline ? 2 : 1
  const separator = multiline ? '\n'.charCodeAt(0) : ' '.charCodeAt(0)
  let text = ''
  let newlineRun = 0
  let index = start
  // Bounded code-unit batches keep long replies from retaining a string node per character.
  const units: number[] = []
  while (index < end && text.length < maxLength) {
    const limit = Math.ceil(Math.min(512, maxLength - text.length, end - index))
    if (!units.length) {
      units.length = limit
    }
    let count = 0
    while (index < end && count < limit) {
      const code = value.charCodeAt(index)
      index++
      if (!isSingleLineSeparator(code)) {
        units[count++] = code
        newlineRun = 0
        continue
      }
      if (code === 13 && value.charCodeAt(index) === 10) {
        index++
      }
      if (newlineRun < keep) {
        units[count++] = separator
        newlineRun++
      }
    }
    if (count < units.length) {
      units.length = count
    }
    text += String.fromCharCode(...units)
  }
  return text
}

function trimTrailingWhitespace(value: string): string {
  let end = value.length
  while (end > 0 && isWhitespaceCode(value.charCodeAt(end - 1))) {
    end--
  }
  return end === value.length ? value : value.slice(0, end)
}

function isSingleLineSeparator(code: number): boolean {
  return code === 13 || code === 10 || code === 0x2028 || code === 0x2029
}

// Only provided strings update optional fields; absence must not erase cached state. Preserve option labels and shorten presentation fields (and previews) only.
const COMPACTABLE_INTERACTIVE_PROMPT_FIELDS = new Set([
  'description',
  'detail',
  'header',
  'question',
  'summary'
])

// A cut preview stays non-blank: whether Claude drew its preview layout decides the answer keystrokes.
function compactPreview(preview: string, maxLength: number): string {
  if (preview.length <= maxLength || !/\S/.test(preview)) {
    return truncatePreservingSurrogates(preview, maxLength)
  }
  return `${truncatePreservingSurrogates(preview, Math.max(maxLength - 1, 0))}…`
}

function compactInteractivePromptValue(value: unknown, maxStringLength: number): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => compactInteractivePromptValue(item, maxStringLength))
  }
  if (!value || typeof value !== 'object') {
    return value
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      typeof item !== 'string'
        ? compactInteractivePromptValue(item, maxStringLength)
        : key === 'preview'
          ? compactPreview(item, maxStringLength)
          : COMPACTABLE_INTERACTIVE_PROMPT_FIELDS.has(key)
            ? truncatePreservingSurrogates(item, maxStringLength)
            : item
    ])
  )
}

/** Find the longest accepted prompt; JSON keeps structure/option labels by shortening presentation text only, while other text is cut. */
export function fitInteractivePrompt(
  prompt: string,
  fits: (candidate: string) => boolean
): string | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(prompt)
  } catch {
    parsed = undefined
  }
  const promptAtLimit = (limit: number): string =>
    parsed === undefined
      ? truncatePreservingSurrogates(prompt, limit)
      : JSON.stringify(compactInteractivePromptValue(parsed, limit))
  // Nothing fits when even the shortest cut does not (e.g. OMP's `html` form, which never shortens).
  if (!fits(promptAtLimit(1))) {
    return null
  }
  let low = 1
  let high = prompt.length
  let fitted: string | null = null
  while (low <= high) {
    const mid = Math.floor((low + high) / 2)
    const candidate = promptAtLimit(mid)
    if (fits(candidate)) {
      fitted = candidate
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return fitted
}

// Preserve interactivePrompt JSON and option text verbatim; trimming/folding would corrupt structured cards. Empty strings become undefined.
export function normalizeInteractivePromptField(
  value: unknown,
  maxLength: number
): string | undefined {
  if (typeof value !== 'string' || value.length === 0) {
    return undefined
  }
  if (value.length <= maxLength) {
    return value
  }
  const fitted = fitInteractivePrompt(value, (candidate) => candidate.length <= maxLength)
  if (fitted !== null) {
    return ownRetainedString(fitted)
  }
  // Why: labels alone over the cap keep the plain cut; readers treat unparseable JSON as capped.
  console.warn(
    `[agent-status] interactivePrompt of ${value.length} chars cannot fit ${maxLength} with its option labels; no card will show`
  )
  return ownRetainedString(truncatePreservingSurrogates(value, maxLength))
}

export function normalizeOptionalField(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const normalized = normalizeField(value, maxLength)
  return normalized.length > 0 ? normalized : undefined
}

export function normalizeOptionalMultilineField(
  value: unknown,
  maxLength: number
): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const normalized = normalizeMultilineField(value, maxLength)
  return normalized.length > 0 ? normalized : undefined
}

/** Keep a lead turn's end time only on the gated `working` row and that turn's later all-clear `done`. */
/** A held turn names at most this many of its background commands, each a one-line preview. */
export const AGENT_STATUS_BACKGROUND_COMMANDS_MAX = 4

/** The commands of a turn held open by its background shells, as one-line previews; only a working row has any. */
export function normalizeBackgroundCommandsField(
  value: unknown,
  state: string
): string[] | undefined {
  if (state !== 'working' || !Array.isArray(value)) {
    return undefined
  }
  const commands = value
    .slice(0, AGENT_STATUS_BACKGROUND_COMMANDS_MAX)
    .flatMap((command) => normalizeOptionalField(command, AGENT_STATUS_TOOL_INPUT_MAX_LENGTH) ?? [])
  return commands.length > 0 ? commands : undefined
}

export function normalizeTurnCompletedAtField(value: unknown, state: string): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined
  }
  return state === 'working' || state === 'done' ? value : undefined
}
