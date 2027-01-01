import { skipMarkdownBacktickRun } from './markdown-code-span-scanner'

function isEscaped(raw: string, index: number): boolean {
  let slashes = 0
  for (let i = index - 1; i >= 0 && raw.charCodeAt(i) === 92; i -= 1) {
    slashes += 1
  }
  return slashes % 2 === 1
}

/** Replaces code spans delimited by equal-length backtick runs; unmatched runs stay literal. */
export function replaceInlineCodeSpans(
  raw: string,
  onCodeSpan: (code: string, rawSpan: string) => string
): string {
  if (!raw.includes('`')) {
    return raw
  }
  const runStarts: number[] = []
  const runEnds: number[] = []
  const runsByLength = new Map<number, number[]>()
  for (let start = raw.indexOf('`'); start !== -1; start = raw.indexOf('`', start)) {
    const runIndex = runStarts.length
    runStarts.push(start)
    const end = skipMarkdownBacktickRun(raw, start)
    runEnds.push(end)
    const length = end - start
    let list = runsByLength.get(length)
    if (!list) {
      list = []
      runsByLength.set(length, list)
    }
    list.push(runIndex)
    start = end
  }
  const cursorByLength = new Map<number, number>()
  const parts: string[] = []
  let textPos = 0
  for (let run = 0; run < runStarts.length;) {
    const runStart = runStarts[run]
    const runEnd = runEnds[run]
    const openStart = isEscaped(raw, runStart) ? runStart + 1 : runStart
    const openLength = runEnd - openStart
    if (openLength === 0) {
      run += 1
      continue
    }
    const list = runsByLength.get(openLength)
    if (!list) {
      run += 1
      continue
    }
    let cursor = cursorByLength.get(openLength) ?? 0
    while (cursor < list.length && list[cursor] <= run) {
      cursor += 1
    }
    cursorByLength.set(openLength, cursor)
    if (cursor >= list.length) {
      run += 1
      continue
    }
    const closer = list[cursor]
    let code = raw.slice(runEnd, runStarts[closer])
    // §6.1: one space of padding on both sides is stripped unless the span is only spaces.
    if (code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code)) {
      code = code.slice(1, -1)
    }
    parts.push(
      raw.slice(textPos, openStart),
      onCodeSpan(code, raw.slice(openStart, runEnds[closer]))
    )
    textPos = runEnds[closer]
    run = closer + 1
  }
  parts.push(raw.slice(textPos))
  return parts.join('')
}
