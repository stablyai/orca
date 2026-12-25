import { ellipsizeCodeUnits, sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'

export const COMMAND_HOVER_MAX_LINES = 4
export const COMMAND_HOVER_MAX_CHARS = 220

export type CommandHoverPreview = {
  text: string
  truncated: boolean
}

export type CommandHoverPreviewOptions = {
  maxLines?: number
  maxChars?: number
}

function normalizeCommandLines(command: string): string[] {
  const rawLines = command.replace(/\r\n?/g, '\n').split('\n')
  const normalized: string[] = []

  for (const rawLine of rawLines) {
    const trimmedRight = rawLine.replace(/\s+$/u, '')
    if (trimmedRight.trim().length === 0) {
      if (normalized.length > 0 && normalized.at(-1) !== '') {
        normalized.push('')
      }
      continue
    }
    normalized.push(trimmedRight)
  }

  while (normalized.at(-1) === '') {
    normalized.pop()
  }

  return normalized
}

export function summarizeCommandHoverPreview(
  command: string | null | undefined,
  options?: CommandHoverPreviewOptions
): CommandHoverPreview | null {
  if (!command) {
    return null
  }
  const lines = normalizeCommandLines(command)
  if (lines.length === 0) {
    return null
  }

  const maxLines = Math.max(1, options?.maxLines ?? COMMAND_HOVER_MAX_LINES)
  const maxChars = Math.max(2, options?.maxChars ?? COMMAND_HOVER_MAX_CHARS)

  const truncatedByLines = lines.length > maxLines
  const keptLines = truncatedByLines ? lines.slice(0, maxLines) : lines
  while (keptLines.length > 0 && keptLines.at(-1) === '') {
    keptLines.pop()
  }

  const joined = keptLines.join('\n')
  if (joined.length > maxChars) {
    return {
      text: ellipsizeCodeUnits(joined, maxChars - 1),
      truncated: true
    }
  }

  if (truncatedByLines) {
    const withEllipsis =
      joined.length < maxChars
        ? `${joined}…`
        : `${sliceAtCodeUnitLimit(joined, maxChars - 1).replace(/\s+$/u, '')}…`
    return {
      text: withEllipsis,
      truncated: true
    }
  }

  return {
    text: joined,
    truncated: false
  }
}
