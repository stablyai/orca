export type LinePrefixFrame = {
  /** Marker emitted once on the first non-empty line inside this frame (e.g. `"- "`, `"1. "`, `"- [x] "`, or `""` for a partial parent line). */
  firstLine?: string
  /** Prefix emitted on every subsequent line inside this frame (e.g. `"  "`, `"   "`, `"> "`). */
  continuation: string
}

export type SelectionTextBuffer = {
  parts: string[]
  lastChar: string
  lineBreaks: number
  space: boolean
  preserveBlockMarkers: boolean
  prefixStack: LinePrefixFrame[]
  atLineStart: boolean
  lastLineContinuation: string
}

const BLOCK_SEPARATOR_BEFORE_PARAGRAPH = new Set(['UL', 'OL', 'BLOCKQUOTE', 'PRE'])

export function createSelectionTextBuffer(preserveBlockMarkers: boolean): SelectionTextBuffer {
  return {
    parts: [],
    lastChar: '',
    lineBreaks: 0,
    space: false,
    preserveBlockMarkers,
    prefixStack: [],
    atLineStart: true,
    lastLineContinuation: ''
  }
}

export function blockEnterLineBreaks(
  node: Element,
  baseLineBreaks: number,
  preserveBlockMarkers: boolean
): number {
  return preserveBlockMarkers &&
    node.tagName === 'P' &&
    node.previousElementSibling &&
    BLOCK_SEPARATOR_BEFORE_PARAGRAPH.has(node.previousElementSibling.tagName)
    ? 2
    : baseLineBreaks
}

export function blockExitLineBreaks(
  node: Element,
  baseLineBreaks: number,
  preserveBlockMarkers: boolean
): number {
  if (node.tagName === 'P') {
    return 2
  }
  if (
    preserveBlockMarkers &&
    (node.tagName === 'BLOCKQUOTE' ||
      ((node.tagName === 'UL' || node.tagName === 'OL') && !node.parentElement?.closest('li')))
  ) {
    return 2
  }
  return baseLineBreaks
}

export function popSelectionPrefixFrame(out: SelectionTextBuffer): void {
  out.prefixStack.pop()
  out.lastLineContinuation = commonLinePrefix(out.lastLineContinuation, currentContinuation(out))
}

export function appendSelectionBufferText(out: SelectionTextBuffer, value: string): void {
  if (!value) {
    return
  }
  if (!out.preserveBlockMarkers) {
    if (out.lastChar) {
      // A line already ended by a br or preserved newline needs one newline fewer.
      const lineBreaks = out.lineBreaks - (out.lastChar === '\n' ? 1 : 0)
      if (lineBreaks > 0) {
        out.parts.push('\n'.repeat(lineBreaks))
      } else if (out.space && out.lastChar !== '\t' && out.lastChar !== '\n') {
        out.parts.push(' ')
      }
    }
    out.parts.push(value)
    out.lastChar = value.slice(-1)
    out.lineBreaks = 0
    out.space = false
    return
  }
  const continuation = currentContinuation(out)
  if (out.lastChar) {
    if (out.lineBreaks > 0) {
      if (out.lastChar !== '\n') {
        out.parts.push('\n')
      }
      const blankLines = Math.max(0, out.lineBreaks - 1)
      if (blankLines > 0) {
        const blankPrefix = commonLinePrefix(out.lastLineContinuation, continuation).trimEnd()
        for (let i = 0; i < blankLines; i += 1) {
          out.parts.push(`${blankPrefix}\n`)
        }
      }
      out.lastChar = '\n'
      out.atLineStart = true
      out.space = false
    } else if (!out.atLineStart && out.space && out.lastChar !== '\t' && out.lastChar !== '\n') {
      out.parts.push(' ')
      out.lastChar = ' '
    }
  }
  if (value === '\n') {
    if (out.atLineStart && out.lastChar === '\n') {
      pushBlankLinePrefix(out, continuation)
    }
    out.parts.push('\n')
    out.lastChar = '\n'
    out.atLineStart = true
    out.lineBreaks = 0
    out.space = false
    return
  }
  const lines = value.split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) {
    if (i > 0) {
      out.parts.push('\n')
      out.lastChar = '\n'
      out.atLineStart = true
    }
    const segment = lines[i]
    if (segment.length > 0) {
      if (out.atLineStart && out.prefixStack.length > 0) {
        out.parts.push(consumeLinePrefix(out))
        out.lastLineContinuation = continuation
      } else if (out.atLineStart) {
        out.lastLineContinuation = ''
      }
      out.parts.push(segment)
      out.lastChar = segment.slice(-1)
      out.atLineStart = false
    } else if (i > 0 && i < lines.length - 1 && out.prefixStack.length > 0) {
      pushBlankLinePrefix(out, continuation)
    }
  }
  out.lineBreaks = 0
  out.space = false
}

function pushBlankLinePrefix(out: SelectionTextBuffer, continuation: string): void {
  const blankPrefix = continuation.trimEnd()
  if (blankPrefix) {
    out.parts.push(blankPrefix)
  }
}

function currentContinuation(out: SelectionTextBuffer): string {
  let prefix = ''
  for (const frame of out.prefixStack) {
    prefix += frame.continuation
  }
  return prefix
}

function consumeLinePrefix(out: SelectionTextBuffer): string {
  let prefix = ''
  for (const frame of out.prefixStack) {
    if (frame.firstLine !== undefined) {
      prefix += frame.firstLine
      frame.firstLine = undefined
    } else {
      prefix += frame.continuation
    }
  }
  return prefix
}

function commonLinePrefix(a: string, b: string): string {
  const limit = Math.min(a.length, b.length)
  let i = 0
  while (i < limit && a.charCodeAt(i) === b.charCodeAt(i)) {
    i += 1
  }
  return a.slice(0, i)
}
