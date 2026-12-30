export type DiffHunk = {
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  lines: string[]
}

/** One hunk covering the changed lines; scripts only make small edits. */
export function singleHunk(before: string, after: string): DiffHunk {
  const removed = before.split('\n')
  const added = after.split('\n')
  let start = 0
  while (start < removed.length && start < added.length && removed[start] === added[start]) {
    start += 1
  }
  let end = 0
  while (
    end < removed.length - start &&
    end < added.length - start &&
    removed.at(-1 - end) === added.at(-1 - end)
  ) {
    end += 1
  }
  const lead = removed.slice(Math.max(0, start - 3), start)
  const tail = removed.slice(removed.length - end, removed.length - end + 3)
  const gone = removed.slice(start, removed.length - end)
  const fresh = added.slice(start, added.length - end)
  const first = start - lead.length + 1
  return {
    oldStart: first,
    oldLines: lead.length + gone.length + tail.length,
    newStart: first,
    newLines: lead.length + fresh.length + tail.length,
    lines: [
      ...lead.map((line) => ` ${line}`),
      ...gone.map((line) => `-${line}`),
      ...fresh.map((line) => `+${line}`),
      ...tail.map((line) => ` ${line}`)
    ]
  }
}

export function unifiedDiff(before: string, after: string): string {
  const hunk = singleHunk(before, after)
  return `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@\n${hunk.lines.join('\n')}\n`
}
