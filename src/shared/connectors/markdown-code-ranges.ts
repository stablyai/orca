export type CodeRange = readonly [start: number, end: number]

/** Non-overlapping byte ranges of fenced code blocks and inline backtick spans, in linear time. */
export function findCodeRanges(text: string): CodeRange[] {
  if (!text.includes('`') && !text.includes('~')) {
    return []
  }
  const fences: CodeRange[] = []
  let index = 0
  while (index < text.length) {
    const lineStart = index
    let lineEnd = text.indexOf('\n', lineStart)
    if (lineEnd === -1) {
      lineEnd = text.length
    }
    let pos = lineStart
    while (pos < lineEnd && pos - lineStart < 3 && text[pos] === ' ') {
      pos++
    }
    const marker = text[pos]
    if (marker === '`' || marker === '~') {
      let run = pos
      while (run < lineEnd && text[run] === marker) {
        run++
      }
      const len = run - pos
      const info = text.slice(run, lineEnd)
      if (len >= 3 && (marker === '~' || !info.includes('`'))) {
        let scan = lineEnd < text.length ? lineEnd + 1 : text.length
        let closeEnd = text.length
        while (scan < text.length) {
          let nextEnd = text.indexOf('\n', scan)
          if (nextEnd === -1) {
            nextEnd = text.length
          }
          let closePos = scan
          while (closePos < nextEnd && closePos - scan < 3 && text[closePos] === ' ') {
            closePos++
          }
          let closeRun = closePos
          while (closeRun < nextEnd && text[closeRun] === marker) {
            closeRun++
          }
          if (closeRun - closePos >= len && /^[ \t\r]*$/.test(text.slice(closeRun, nextEnd))) {
            closeEnd = nextEnd < text.length ? nextEnd + 1 : nextEnd
            break
          }
          scan = nextEnd < text.length ? nextEnd + 1 : text.length
        }
        fences.push([lineStart, closeEnd])
        index = closeEnd
        continue
      }
    }
    index = lineEnd < text.length ? lineEnd + 1 : text.length
  }

  const runs: { start: number; len: number }[] = []
  const byLen = new Map<number, number[]>()
  let fenceIdx = 0
  for (let pos = 0; pos < text.length;) {
    while (fenceIdx < fences.length && pos >= fences[fenceIdx]![1]) {
      fenceIdx++
    }
    if (fenceIdx < fences.length && pos >= fences[fenceIdx]![0]) {
      pos = fences[fenceIdx]![1]
      continue
    }
    if (text[pos] === '`') {
      const start = pos
      while (pos < text.length && text[pos] === '`') {
        pos++
      }
      const len = pos - start
      const runIndex = runs.length
      runs.push({ start, len })
      const list = byLen.get(len)
      if (list) {
        list.push(runIndex)
      } else {
        byLen.set(len, [runIndex])
      }
      continue
    }
    pos++
  }

  const spans: CodeRange[] = []
  const cursors = new Map<number, number>()
  for (let r = 0; r < runs.length; r++) {
    const run = runs[r]!
    const list = byLen.get(run.len)!
    let cursor = cursors.get(run.len) ?? 0
    while (cursor < list.length && list[cursor]! <= r) {
      cursor++
    }
    cursors.set(run.len, cursor)
    if (cursor < list.length) {
      const closeIdx = list[cursor]!
      const close = runs[closeIdx]!
      spans.push([run.start, close.start + close.len])
      r = closeIdx
    }
  }

  if (fences.length === 0) {
    return spans
  }
  if (spans.length === 0) {
    return fences
  }
  const merged: CodeRange[] = []
  let f = 0
  let s = 0
  while (f < fences.length && s < spans.length) {
    merged.push(fences[f]![0] <= spans[s]![0] ? fences[f++]! : spans[s++]!)
  }
  while (f < fences.length) {
    merged.push(fences[f++]!)
  }
  while (s < spans.length) {
    merged.push(spans[s++]!)
  }
  return merged
}
