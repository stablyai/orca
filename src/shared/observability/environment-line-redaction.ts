import { HORIZONTAL_SPACE, QUOTED_LINE_VALUE } from './credential-assignment-redaction'

// Only a closed quote, an explicit separator or a prior environment pass can delimit log fields.
const MARKED_FIELD = String.raw`(?:(?<quote>\\?["'])\[redacted:labeled-kv\]\k<quote>|\[redacted:env-value\])(?=(?:[ \t]+[a-z][\w-]*=[\w.-]+)+[ \t]*$)`
// Match whole multiline .env values, including Bearer tails, but skip empty values.
const ENV_LINE = new RegExp(
  String.raw`^${HORIZONTAL_SPACE}([A-Z_][A-Z0-9_]*)${HORIZONTAL_SPACE}=${HORIZONTAL_SPACE}(${MARKED_FIELD}|${QUOTED_LINE_VALUE}${HORIZONTAL_SPACE}|\S.*)`,
  'my'
)
// Match the engine’s non-ASCII horizontal whitespace semantics (NBSP, BOM…) without crossing lines.
const HORIZONTAL_WHITESPACE_RUN = /[^\S\r\n\u2028\u2029]*/y
// Scan regex line terminators without invoking the regex engine for no-match lines.
const LINE_TERMINATORS = ['\n', '\r', '\u2028', '\u2029'] as const

/** Scan horizontal ASCII whitespace directly; defer non-ASCII semantics to the regex engine. */
function skipHorizontalWhitespace(input: string, index: number): number {
  const length = input.length
  while (index < length) {
    const code = input.charCodeAt(index)
    if (code === 0x20 || code === 0x09 || code === 0x0b || code === 0x0c) {
      index++
    } else if (code < 0x80) {
      return index
    } else {
      HORIZONTAL_WHITESPACE_RUN.lastIndex = index
      HORIZONTAL_WHITESPACE_RUN.test(input)
      if (HORIZONTAL_WHITESPACE_RUN.lastIndex === index) {
        return index
      }
      index = HORIZONTAL_WHITESPACE_RUN.lastIndex
    }
  }
  return index
}

export type EnvironmentLine = { start: number; valueStart: number; end: number; key: string }

/** Each non-empty `KEY=value` line, found without rewriting the text. */
export function findEnvironmentLines(input: string): EnvironmentLine[] {
  const lines: EnvironmentLine[] = []
  let start = 0
  // Search each terminator kind once per occurrence; -2 is unsearched, -1 exhausted.
  const nextTerminator = [-2, -2, -2, -2]
  while (start < input.length) {
    const content = skipHorizontalWhitespace(input, start)
    if (content === input.length) {
      break
    }
    // Leading whitespace cannot change the first key character; reject impossible starts once.
    const code = input.charCodeAt(content)
    if ((code >= 0x41 && code <= 0x5a) || code === 0x5f) {
      ENV_LINE.lastIndex = start
      const match = ENV_LINE.exec(input)
      if (match) {
        const end = ENV_LINE.lastIndex
        lines.push({ start, valueStart: end - match[2]!.length, end, key: match[1]! })
        start = end + 1
        continue
      }
    }
    let terminator = -1
    for (let kind = 0; kind < LINE_TERMINATORS.length; kind++) {
      let next = nextTerminator[kind]!
      if (next !== -1 && next < content) {
        next = input.indexOf(LINE_TERMINATORS[kind]!, content)
        nextTerminator[kind] = next
      }
      if (next !== -1 && (terminator === -1 || next < terminator)) {
        terminator = next
      }
    }
    if (terminator === -1) {
      break
    }
    start = terminator + 1
  }
  return lines
}

export function redactEnvironmentLines(input: string): string {
  const lines = findEnvironmentLines(input)
  if (lines.length === 0) {
    return input
  }
  const parts: string[] = []
  let copiedThrough = 0
  for (const line of lines) {
    parts.push(input.slice(copiedThrough, line.start), `${line.key}=[redacted:env-value]`)
    copiedThrough = line.end
  }
  parts.push(input.slice(copiedThrough))
  return parts.join('')
}
