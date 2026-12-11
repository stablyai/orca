// Paragraph-local multiline inline-code checker clipped to `[minStart, ...)` so stripped notices never poison outer prose.
import {
  createMarkdownCodeSpanScanner,
  skipMarkdownBacktickRun
} from '../../../markdown/markdown-code-span-scanner'
import { nextFenceState } from './antigravity-task-notice-parser'
const TABLE_DELIMITER =
  /^(?: {0,3}>[ \t]?)*(?=[^\n]*[:|]) {0,3}(?:\| *)?:?-+:? *(?:\| *:?-+:? *)*(?:\| *)?$/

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
  // Always strip fences with `nextFenceState` so trailing tabs on closing fences match `outerFence`.
  let fence: string | undefined
  const input = rawLines.map((line) => {
    const next = nextFenceState(fence, line)
    const keep = fence === undefined && next.opener === undefined && !next.closed
    fence = next.opener
    return keep ? line : ''
  })
  const text = input.join('\n')
  const scanner = createMarkdownCodeSpanScanner(text)
  const covered = new Uint8Array(input.length)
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
    if (endLine > cur) {
      covered.fill(1, cur, endLine + 1)
      if (targetRel >= cur && targetRel <= endLine) {
        targetEndRel = endLine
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
    for (const [tick, len] of unclosedRuns) {
      if (probeScanner.findSpanEnd(tick) !== null) {
        active.add(len)
      }
    }
  }
  return { covered, unclosed: [...active], targetEndRel, targetEndCol }
}

function indexLinesByBacktickLen(lines: string[], from: number, to: number) {
  const byLen = new Map<number, number[]>()
  for (let i = from; i < to; i++) {
    const line = lines[i]!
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
  return byLen
}

export function createParagraphInlineCodeChecker(lines: string[]) {
  let runStart = -1
  let runEnd = -1
  let linesByLen: Map<number, number[]> | null = null
  let cursorStart = -1
  let cleanFrom = -1
  let cleanFromCol = 0
  let insideTable = false
  const coveredLines = new Set<number>()
  const hasTick = (from: number, to: number) => lines.slice(from, to).some((l) => l.includes('`'))
  const advanceClean = (nextLine: number, nextCol = 0) => {
    for (let j = cleanFrom, fence: string | undefined; j < nextLine; j++) {
      const next = nextFenceState(fence, lines[j]!)
      if (fence !== undefined || next.opener !== undefined || next.closed) {
        insideTable = false
      } else if (TABLE_DELIMITER.test(lines[j]!)) {
        insideTable = true
      }
      fence = next.opener
    }
    cleanFrom = nextLine
    cleanFromCol = nextCol
  }
  const sliceFromClean = (to: number) => {
    const chunk = lines.slice(cleanFrom, to)
    if (cleanFromCol > 0 && chunk.length > 0) {
      chunk[0] = `x${chunk[0]!.slice(cleanFromCol)}`
    }
    return chunk
  }
  const finishCovered = (r: ReturnType<typeof scanLines>) => {
    for (let k = 0; k <= r.targetEndRel; k++) {
      if (r.covered[k] !== 0) {
        coveredLines.add(cleanFrom + k)
      }
    }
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
      linesByLen = null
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
      for (let j = cleanFrom, fence: string | undefined; j <= lineIdx; j++) {
        const next = nextFenceState(fence, lines[j]!)
        resetAt = next.closed ? j + 1 : resetAt
        fence = next.opener
      }
      advanceClean(resetAt === -1 ? lineIdx + 1 : resetAt)
      if (resetAt === -1) {
        return false
      }
    }
    if (hasTick(cleanFrom, lineIdx + 1)) {
      const targetRel = lineIdx - cleanFrom
      const prefix = scanLines(sliceFromClean(lineIdx + 1), true, targetRel)
      if (prefix.targetEndRel !== -1 && prefix.unclosed.length === 0) {
        return finishCovered(prefix)
      }
      prefix.covered.forEach((v, k) => v && coveredLines.add(cleanFrom + k))
      linesByLen ??=
        prefix.unclosed.length > 0 ? indexLinesByBacktickLen(lines, runStart, runEnd) : null
      const firstCloser = prefix.unclosed.reduce(
        (best, len) => Math.max(best, firstLineAfter(linesByLen!.get(len), lineIdx)),
        -1
      )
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
