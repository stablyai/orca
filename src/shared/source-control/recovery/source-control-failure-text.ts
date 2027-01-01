import {
  sliceAtCodeUnitLimit,
  sliceTailAtCodeUnitLimit
} from '../../text/surrogate-safe-text-slice'

// Why: hook output names the lint step even when it passed or was killed, so only the linter's own verdict (ESLint, oxlint) proves it failed. Unanchored: monorepo runners prefix every line.
export const LINT_FAILURE_PATTERN =
  /(?:✖ \d+ problems? \(|Found \d+ warnings? and )[1-9]\d* errors?\b|ESLint found too many warnings\b|Exceeded maximum number of warnings\b/

export function getNonEmptyTrimmedLines(normalized: string): string[] {
  const lines: string[] = []
  let lineStart = 0
  for (let index = 0; index <= normalized.length; index += 1) {
    if (index < normalized.length && normalized.charCodeAt(index) !== 10) {
      continue
    }
    const line = normalized.slice(lineStart, index).trim()
    if (line.length > 0) {
      lines.push(line)
    }
    lineStart = index + 1
  }
  return lines
}

/** Keeps the start and the longer end of `value`, where a failure usually explains itself. */
export function truncatePromptText(value: string, limit: number): string {
  if (value.length <= limit) {
    return value
  }

  const omitted = value.length - limit
  const headLength = Math.floor(limit * 0.35)
  const tailLength = limit - headLength
  return [
    sliceAtCodeUnitLimit(value, headLength),
    `\n[...${omitted} characters omitted...]\n`,
    sliceTailAtCodeUnitLimit(value, tailLength)
  ].join('')
}
