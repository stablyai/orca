// Paragraph-local multiline inline-code checker clipped to `[minStart, ...)` so stripped notices never poison outer prose.
import {
  createMarkdownCodeSpanScanner,
  skipMarkdownBacktickRun
} from '../../../markdown/markdown-code-span-scanner'
import { INDENTED_CODE, nextFenceState } from './antigravity-task-notice-parser'
const TABLE_DELIMITER =
  /^(?: {0,3}>[ \t]?)*(?=[^\n]*[:|]) {0,3}(?:\| *)?:?-+:? *(?:\| *:?-+:? *)*(?:\| *)?$/
const HEADING_OR_HR =
  '(?:#{1,6}(?:\\s|$)|(?:-[\\t ]*){3,}$|(?:_[ \\t]*){3,}$|(?:\\*[ \\t]*){3,}$|(?:=+|-+)[ \\t]*$)'
const HTML_BLOCK =
  '<\\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|meta|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?: +|\\/?\\>|$)|<(?:script|pre|style|textarea|!--)'
const BLOCK_BREAK = new RegExp(
  `^ {0,3}(?:${HEADING_OR_HR}|(?:[*+-]|\\d{1,9}[.)])(?:[ \\t]|$)|${HTML_BLOCK})`,
  'i'
)
const TABLE_END = new RegExp(`^ {0,3}(?:${HEADING_OR_HR}|(?:[*+-]|1[.)])[ \\t]|${HTML_BLOCK})`, 'i')
const endsTable = (line: string) => TABLE_END.test(line) || INDENTED_CODE.test(line)
function findRun(lines: string[], idx: number, minStart = 0): [number, number] {
  let start = idx
  let end = idx + 1
  while (start > minStart && lines[start - 1]!.trim()) {
    start--
  }
  while (end < lines.length && lines[end]!.trim()) {
    end++
  }
  return [start, end]
}
function firstLineAfter(sorted: number[] | undefined, lineIdx: number): number {
  let lo = 0
  let hi = (sorted?.length ?? 0) - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (sorted![mid]! > lineIdx) {
      hi = mid - 1
    } else {
      lo = mid + 1
    }
  }
  return sorted && lo < sorted.length ? sorted[lo]! : -1
}
function scanLines(rawLines: string[], findActiveUnclosed: boolean, targetRel = -1) {
  // Strip fences via `nextFenceState` (matching `outerFence`) and insert a blank separator when a block ends table mode.
  const input: string[] = []
  const origLine: number[] = []
  for (let i = 0, fence: string | undefined, inTable = false; i < rawLines.length; i++) {
    const line = rawLines[i]!
    const next = nextFenceState(fence, line)
    const fenced = fence !== undefined || next.opener !== undefined || next.closed
    fence = next.opener
    if (fenced) {
      inTable = false
      input.push('')
      origLine.push(i)
    } else {
      if (inTable && endsTable(line)) {
        inTable = false
        input.push('')
        origLine.push(-1)
      }
      inTable ||= TABLE_DELIMITER.test(line)
      input.push(line)
      origLine.push(i)
    }
  }
  const text = input.join('\n')
  const scanner = createMarkdownCodeSpanScanner(text)
  const covered = new Uint8Array(rawLines.length)
  const lineStarts = new Int32Array(input.length)
  for (let i = 0, off = 0; i < input.length; i++) {
    lineStarts[i] = off
    off += input[i]!.length + 1
  }
  const unclosedRuns: [number, number][] = []
  let targetEndRel = -1
  let targetEndCol = 0
  for (let pos = 0, cur = 0, tick: number; (tick = text.indexOf('`', pos)) !== -1;) {
    const end = scanner.findSpanEnd(tick)
    if (end === null) {
      pos = skipMarkdownBacktickRun(text, tick)
      if (findActiveUnclosed) {
        let bs = tick
        while (bs > 0 && text[bs - 1] === '\\') {
          bs--
        }
        const len = pos - tick - ((tick - bs) % 2)
        if (len > 0) {
          unclosedRuns.push([tick, len])
        }
      }
      continue
    }
    while (cur + 1 < input.length && lineStarts[cur + 1]! <= tick) {
      cur++
    }
    let endLine = cur
    while (endLine + 1 < input.length && lineStarts[endLine + 1]! < end) {
      endLine++
    }
    const rawCur = origLine[cur]!
    const rawEnd = origLine[endLine]!
    if (rawCur >= 0 && rawEnd > rawCur) {
      covered.fill(1, rawCur, rawEnd + 1)
      if (targetRel >= rawCur && targetRel <= rawEnd) {
        targetEndRel = rawEnd
        targetEndCol = end - lineStarts[endLine]!
      }
    }
    pos = end
  }
  const active = new Set<number>()
  if (findActiveUnclosed && unclosedRuns.length > 0) {
    // Probe a trailing plain line in the same leaf block so openers from earlier blocks are dropped.
    const probe = `${text}\nx ${[...new Set(unclosedRuns.map(([, l]) => l))].map((l) => '`'.repeat(l)).join(' ')}`
    const probeScanner = createMarkdownCodeSpanScanner(probe)
    unclosedRuns.forEach(([t, l]) => probeScanner.findSpanEnd(t) !== null && active.add(l))
  }
  return { covered, unclosed: [...active], targetEndRel, targetEndCol }
}
function indexRun(lines: string[], from: number, to: number) {
  const byLen = new Map<number, number[]>()
  const breaks: number[] = []
  for (let i = from; i < to; i++) {
    const line = lines[i]!
    if (
      BLOCK_BREAK.test(line) ||
      TABLE_DELIMITER.test(line) ||
      nextFenceState(undefined, line).opener !== undefined
    ) {
      breaks.push(i)
    }
    for (let pos = 0, tick: number; (tick = line.indexOf('`', pos)) !== -1;) {
      pos = skipMarkdownBacktickRun(line, tick)
      const list = byLen.get(pos - tick)
      if (!list) {
        byLen.set(pos - tick, [i])
      } else if (list.at(-1) !== i) {
        list.push(i)
      }
    }
  }
  return { byLen, breaks }
}
export function createParagraphInlineCodeChecker(lines: string[]) {
  let runStart = -1
  let runEnd = -1
  let runIndex: ReturnType<typeof indexRun> | null = null
  let cursorStart = -1
  let cleanFrom = -1
  let cleanFromCol = 0
  let insideTable = false
  const coveredLines = new Set<number>()
  const hasTick = (from: number, to: number) => lines.slice(from, to).some((l) => l.includes('`'))
  const advanceClean = (nextLine: number, nextCol = 0) => {
    for (let j = cleanFrom, fence: string | undefined; j < nextLine; j++) {
      const next = nextFenceState(fence, lines[j]!)
      const reset =
        fence !== undefined ||
        next.opener !== undefined ||
        next.closed ||
        (insideTable && endsTable(lines[j]!))
      insideTable = reset ? false : insideTable || TABLE_DELIMITER.test(lines[j]!)
      fence = next.opener
    }
    cleanFrom = nextLine
    cleanFromCol = nextCol
  }
  const sliceFromClean = (to: number) =>
    cleanFromCol > 0 && cleanFrom < to
      ? [`x${lines[cleanFrom]!.slice(cleanFromCol)}`, ...lines.slice(cleanFrom + 1, to)]
      : lines.slice(cleanFrom, to)
  const finishCovered = (r: ReturnType<typeof scanLines>) => {
    r.covered
      .subarray(0, r.targetEndRel + 1)
      .forEach((v, k) => v && coveredLines.add(cleanFrom + k))
    const endLine = cleanFrom + r.targetEndRel
    const hasMore = lines[endLine]!.includes('`', r.targetEndCol)
    advanceClean(hasMore ? endLine : endLine + 1, hasMore ? r.targetEndCol : 0)
    return true
  }
  return (lineIdx: number, minStart: number): boolean => {
    if (runStart !== -1 && lineIdx < runStart) {
      const [pStart, pEnd] = findRun(lines, lineIdx, minStart)
      return (
        hasTick(lineIdx, pEnd) &&
        scanLines(lines.slice(pStart, pEnd), false).covered[lineIdx - pStart] !== 0
      )
    }
    if (lineIdx >= runEnd) {
      ;[runStart, runEnd] = findRun(lines, lineIdx)
      runIndex = null
      cursorStart = -1
    }
    const start = Math.max(runStart, minStart)
    if (start !== cursorStart) {
      cursorStart = start
      cleanFrom = start
      cleanFromCol = 0
      insideTable = false
      coveredLines.clear()
    }
    if (coveredLines.has(lineIdx) || lineIdx < cleanFrom) {
      return coveredLines.has(lineIdx)
    }
    if (insideTable) {
      let resetAt = -1
      for (let j = cleanFrom, fence: string | undefined; j <= lineIdx && resetAt === -1; j++) {
        const next = nextFenceState(fence, lines[j]!)
        resetAt = next.closed
          ? j + 1
          : fence === undefined && next.opener === undefined && endsTable(lines[j]!)
            ? j
            : -1
        fence = next.opener
      }
      cleanFrom = resetAt === -1 ? lineIdx + 1 : resetAt
      cleanFromCol = 0
      if (resetAt === -1) {
        return false
      }
      insideTable = false
    }
    if (hasTick(cleanFrom, lineIdx + 1)) {
      const targetRel = lineIdx - cleanFrom
      const prefix = scanLines(sliceFromClean(lineIdx + 1), true, targetRel)
      if (prefix.targetEndRel !== -1 && prefix.unclosed.length === 0) {
        return finishCovered(prefix)
      }
      prefix.covered.forEach((v, k) => v && coveredLines.add(cleanFrom + k))
      runIndex ??= prefix.unclosed.length > 0 ? indexRun(lines, runStart, runEnd) : null
      const nextBreak = runIndex ? firstLineAfter(runIndex.breaks, lineIdx) : -1
      const firstCloser = prefix.unclosed.reduce((best, len) => {
        const c = firstLineAfter(runIndex!.byLen.get(len), lineIdx)
        return c !== -1 && (nextBreak === -1 || c < nextBreak) ? Math.max(best, c) : best
      }, -1)
      if (firstCloser !== -1) {
        // Include one extra lookahead line so GFM table delimiter rows after `firstCloser` stay visible.
        const res = scanLines(sliceFromClean(Math.min(runEnd, firstCloser + 2)), false, targetRel)
        if (res.targetEndRel !== -1) {
          return finishCovered(res)
        }
      }
      if (prefix.targetEndRel !== -1) {
        return finishCovered(prefix)
      }
    }
    advanceClean(lineIdx + 1)
    return false
  }
}
