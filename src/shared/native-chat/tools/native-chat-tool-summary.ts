import {
  collapsedToolInputPrefix,
  unwrapLoginShellCommand,
  MAX_TOOL_PREVIEW_LENGTH
} from './native-chat-tool-preview-prefix'
import { beginPatchFirstPath } from './native-chat-begin-patch'
import * as textSlice from '../../text/surrogate-safe-text-slice'
import { isPlainRecord } from '../../validation/plain-record'

const MAX_PREVIEW_STRING_INPUT = 160
const MAX_PREVIEW_COLLECTION_ITEMS = 8
const MAX_PREVIEW_DEPTH = 2
// Prefer search term over command when classified rows carry both. directory labels scans/listings but is not an open-file target:
// mobile would offer a dead file link to that folder.
const PRIMARY_ARG_KEYS = ['query', 'pattern', 'directory', 'command', 'cmd', 'url'] as const
const COMMAND_ARG_KEYS = ['command', 'cmd'] as const
export const MAX_TOOL_DETAIL_LENGTH = 4000

type ToolInputDisplay = {
  label: string
  filePath: string | null
  hasDetail: boolean
  formatDetail: () => string
}

export function summarizeToolInput(input: unknown): string {
  // Strip shell wrappers before clipping because their closing quote proves the match.
  return clipToolInputPreview(unwrapLoginShellCommand(formatToolInputPreview(input)))
}

function clipToolInputPreview(text: string): string {
  const collapsed = collapsedToolInputPrefix(text)
  return collapsed.length <= MAX_TOOL_PREVIEW_LENGTH
    ? collapsed
    : `${textSlice.sliceAtCodeUnitLimit(collapsed, MAX_TOOL_PREVIEW_LENGTH - 1)}…`
}

/** Build display metadata for an input that was already passed through `normalizeToolInput`. */
export function createNormalizedToolInputDisplay(normalized: unknown): ToolInputDisplay {
  const filePath = toolLinkPath(normalized)
  const label = describeNormalizedToolInput(normalized, filePath)
  return {
    label,
    filePath,
    hasDetail: normalizedToolInputHasDetail(normalized, label),
    formatDetail: () => truncateToolDetail(formatNormalizedToolInput(normalized))
  }
}

export function truncateToolDetail(text: string): string {
  return textSlice.ellipsizeCodeUnits(text, MAX_TOOL_DETAIL_LENGTH)
}

/** Prefer target path, then primary string argument, then bounded JSON; keep serialized file_path objects out of tappable labels. */
export function describeToolInput(input: unknown): string {
  const normalized = normalizeToolInput(input)
  return describeNormalizedToolInput(normalized, toolLinkPath(normalized))
}

function describeNormalizedToolInput(input: unknown, path: string | null): string {
  if (path) {
    return summarizeToolPath(path)
  }
  if (isPlainRecord(input)) {
    const primary = firstPrimaryToolArg(input, PRIMARY_ARG_KEYS)
    if (primary) {
      return primary
    }
    const directory = input.target_directory
    if (typeof directory === 'string' && directory.trim()) {
      return summarizeToolPath(directory)
    }
    return summarizePrimaryToolArg(input.description) ?? summarizeToolInput(input)
  }
  return summarizeToolInput(input)
}

/** Pretty-print structured JSON/arrays for expanded detail; retain ordinary prose strings. */
export function formatToolInput(input: unknown): string {
  return formatNormalizedToolInput(normalizeToolInput(input))
}

function formatNormalizedToolInput(input: unknown): string {
  if (input === null || input === undefined) {
    return ''
  }
  if (typeof input === 'string') {
    return input
  }
  if (typeof input === 'number' || typeof input === 'boolean') {
    return String(input)
  }
  try {
    return JSON.stringify(input, null, 2) ?? ''
  } catch {
    return ''
  }
}

function isStructuredNormalizedToolInput(input: unknown): boolean {
  if (input === null || typeof input !== 'object') {
    return false
  }
  // Empty inputs repeat the label without detail; do not offer a redundant expander.
  return Array.isArray(input) ? input.length > 0 : Object.keys(input).length > 0
}

function normalizedToolInputHasDetail(input: unknown, label: string): boolean {
  if (isStructuredNormalizedToolInput(input)) {
    return true
  }
  return typeof input === 'string' && collapsedToolInputPrefix(input) !== label
}

// A Grok link target doesn't establish that a tool read an image from disk.
function toolLinkPath(input: unknown): string | null {
  const path = normalizedToolFilePath(input, 'link')
  if (path || !isPlainRecord(input)) {
    return path
  }
  const target = input.target_file
  return typeof target === 'string' &&
    target.trim() &&
    !firstPrimaryToolArg(input, PRIMARY_ARG_KEYS)
    ? target
    : null
}

export function toolFilePath(input: unknown): string | null {
  return normalizedToolFilePath(normalizeToolInput(input), 'read')
}

function normalizedToolFilePath(input: unknown, purpose: 'link' | 'read'): string | null {
  if (!isPlainRecord(input)) {
    // Copilot sends apply_patch's whole envelope as a bare string; name the file it edits.
    return typeof input === 'string' ? beginPatchFirstPath(input) : null
  }
  // Search path is usually a scan root. Suppress file links, accepting lost file-scoped links over dead folder links on most searches.
  const directory = isSearchToolInput(input) ? undefined : input.path
  const file = input.file_path ?? input.filePath
  // Skipping a link-only target must not promote a different path to an automatic image read.
  if (purpose === 'read' && file == null && input.target_file != null) {
    return null
  }
  const path =
    file ??
    directory ??
    input.notebook_path ??
    firstPatchChangePath(input) ??
    (typeof input.patchText === 'string' ? beginPatchFirstPath(input.patchText) : null)
  return typeof path === 'string' && path.length > 0 ? path : null
}

function firstPatchChangePath(value: Record<string, unknown>): unknown {
  if (!Array.isArray(value.changes)) {
    return undefined
  }
  for (const change of value.changes) {
    if (typeof change === 'object' && change !== null && typeof change.path === 'string') {
      return change.path
    }
  }
  return undefined
}

/** Raw shell command distinguishes Codex classified read/search/list from same-named Claude tools. */
export function toolInputCommand(input: unknown): string | null {
  const normalized = normalizeToolInput(input)
  return isPlainRecord(normalized) ? firstPrimaryToolArg(normalized, COMMAND_ARG_KEYS) : null
}

/** Decode Codex JSON-string arguments for structural readers; retain prose strings. */
export function normalizeToolInput(input: unknown): unknown {
  if (typeof input !== 'string') {
    return input
  }
  const first = input.trimStart()[0]
  if (first !== '{' && first !== '[') {
    return input
  }
  try {
    const parsed: unknown = JSON.parse(input)
    return parsed !== null && typeof parsed === 'object' ? parsed : input
  } catch {
    return input
  }
}

function isSearchToolInput(value: Record<string, unknown>): boolean {
  return (
    summarizePrimaryToolArg(value.query) !== null || summarizePrimaryToolArg(value.pattern) !== null
  )
}

/** Skip blank keys so later populated arguments remain eligible labels. */
function firstPrimaryToolArg(
  value: Record<string, unknown>,
  keys: readonly string[]
): string | null {
  for (const key of keys) {
    const summary = summarizePrimaryToolArg(value[key])
    if (summary) {
      return summary
    }
  }
  return null
}

/** Trim paths from the front to preserve the distinguishing basename. */
function summarizeToolPath(path: string): string {
  const collapsed = path.replace(/\s+/g, ' ').trim()
  if (collapsed.length <= MAX_TOOL_PREVIEW_LENGTH) {
    return collapsed
  }
  const tail = textSlice.sliceTailAtCodeUnitLimit(collapsed, MAX_TOOL_PREVIEW_LENGTH - 1)
  // Start at a segment boundary so the label doesn't open mid-name.
  const boundary = tail.search(/[\\/]/)
  return `…${boundary > 0 ? tail.slice(boundary) : tail}`
}

/** A label-worthy primary argument: a non-blank string, or an argv array. */
function summarizePrimaryToolArg(input: unknown): string | null {
  if (typeof input === 'string' && input.trim()) {
    return summarizeToolInput(input)
  }
  if (Array.isArray(input) && input.length > 0 && input.every((part) => typeof part === 'string')) {
    return summarizeToolInput(input.join(' '))
  }
  return null
}

export function formatToolInputPreview(input: unknown): string {
  if (input === null || input === undefined) {
    return ''
  }
  if (typeof input === 'string') {
    return input
  }
  if (typeof input !== 'object') {
    return String(input)
  }
  try {
    return JSON.stringify(boundedPreviewValue(input, 0, new WeakSet<object>())) ?? ''
  } catch {
    return ''
  }
}

function boundedPreviewValue(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (typeof value === 'function') {
    return undefined
  }
  if (typeof value === 'string') {
    return textSlice.ellipsizeCodeUnits(value, MAX_PREVIEW_STRING_INPUT)
  }
  if (!value || typeof value !== 'object') {
    return value
  }
  if (seen.has(value)) {
    return '[circular]'
  }
  if (depth >= MAX_PREVIEW_DEPTH) {
    return '[…]'
  }
  seen.add(value)
  if (Array.isArray(value)) {
    const result = value
      .slice(0, MAX_PREVIEW_COLLECTION_ITEMS)
      .map((item) => boundedPreviewValue(item, depth + 1, seen))
    if (value.length > MAX_PREVIEW_COLLECTION_ITEMS) {
      result.push('…')
    }
    return result
  }
  const result: Record<string, unknown> = {}
  let count = 0
  for (const key in value) {
    if (!Object.hasOwn(value, key)) {
      continue
    }
    if (count >= MAX_PREVIEW_COLLECTION_ITEMS) {
      result['…'] = '…'
      break
    }
    result[textSlice.sliceAtCodeUnitLimit(key, MAX_PREVIEW_STRING_INPUT)] = boundedPreviewValue(
      Object.getOwnPropertyDescriptor(value, key)?.value,
      depth + 1,
      seen
    )
    count += 1
  }
  return result
}
