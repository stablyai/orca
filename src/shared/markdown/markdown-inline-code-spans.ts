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
  onCodeSpan: (code: string, rawSpan: string) => string,
  onText = (text: string): string => text
): string {
  if (!raw.includes('`')) {
    return onText(raw)
  }
  const runStarts: number[] = []
  const runEnds: number[] = []
  for (let start = raw.indexOf('`'); start !== -1; start = raw.indexOf('`', start)) {
    runStarts.push(start)
    start = skipMarkdownBacktickRun(raw, start)
    runEnds.push(start)
  }
  // Index each run's next equal-length run right to left so pairing stays linear.
  const nextRunOfSameLength = new Int32Array(runStarts.length)
  const laterRunByLength = new Map<number, number>()
  for (let run = runStarts.length - 1; run >= 0; run--) {
    const length = runEnds[run] - runStarts[run]
    nextRunOfSameLength[run] = laterRunByLength.get(length) ?? -1
    laterRunByLength.set(length, run)
  }
  const parts: string[] = []
  let textPos = 0
  for (let run = 0; run < runStarts.length;) {
    const closer = nextRunOfSameLength[run]
    if (closer === -1 || isEscaped(raw, runStarts[run])) {
      run += 1
      continue
    }
    let code = raw.slice(runEnds[run], runStarts[closer])
    // §6.1: one space of padding on both sides is stripped unless the span is only spaces.
    if (code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code)) {
      code = code.slice(1, -1)
    }
    parts.push(
      onText(raw.slice(textPos, runStarts[run])),
      onCodeSpan(code, raw.slice(runStarts[run], runEnds[closer]))
    )
    textPos = runEnds[closer]
    run = closer + 1
  }
  parts.push(onText(raw.slice(textPos)))
  return parts.join('')
}
