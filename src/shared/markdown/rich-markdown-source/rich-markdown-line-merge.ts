import { diffArrays, type ChangeObject } from 'diff'
import { diffWithinBudget, type DiffBudget } from './rich-markdown-diff-budget'
import { mergeEdits, type BaseEdit } from './rich-markdown-edit-merge'
import { mergeWords3Way } from './rich-markdown-three-way-merge'

function splitLinesKeepNewline(text: string): string[] {
  if (text.length === 0) {
    return []
  }
  const lines: string[] = []
  let start = 0
  while (start < text.length) {
    const nl = text.indexOf('\n', start)
    if (nl === -1) {
      lines.push(text.slice(start))
      break
    }
    lines.push(text.slice(start, nl + 1))
    start = nl + 1
  }
  return lines
}

function normalizeLineForAlignment(line: string): string {
  const trimmed = line.trim()
  if (trimmed.length === 0) {
    return ''
  }
  const stripped = trimmed
    .replace(/^(?:#{1,6}\s+|(?:[-*+]|\d+[.)])\s+|>\s*)+/, '')
    .replace(/\s+#+\s*$/, '')
    .replace(/\[([^\]]+)\](?:\([^)]*\)|\[[^\]]*\])/g, '$1')
    .replace(/[*_~`]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^\| ?| ?\|$/g, '')
    .trim()
  return stripped.length > 0 ? stripped : trimmed
}

function trimmedLineEdits(
  baseLines: string[],
  theirsLines: string[],
  budget: DiffBudget
): BaseEdit<string[]>[] | null {
  const minLen = Math.min(baseLines.length, theirsLines.length)
  let prefix = 0
  while (prefix < minLen && baseLines[prefix] === theirsLines[prefix]) {
    prefix += 1
  }
  let suffix = 0
  const maxSuffix = minLen - prefix
  while (
    suffix < maxSuffix &&
    baseLines[baseLines.length - 1 - suffix] === theirsLines[theirsLines.length - 1 - suffix]
  ) {
    suffix += 1
  }
  const midBase = baseLines.slice(prefix, baseLines.length - suffix)
  const midTheirs = theirsLines.slice(prefix, theirsLines.length - suffix)
  if (midBase.length === 0 && midTheirs.length === 0) {
    return []
  }
  if (midBase.length === 0 || midTheirs.length === 0) {
    return [{ start: prefix, end: baseLines.length - suffix, replacement: midTheirs }]
  }
  const changes = diffWithinBudget(
    budget,
    Math.min(midBase.length, midTheirs.length),
    (maxEditLength) => diffArrays(midBase, midTheirs, { maxEditLength })
  )
  return changes ? arrayChangesToLineEdits(midBase, midTheirs, changes, prefix) : null
}

function arrayChangesToLineEdits(
  baseLines: string[],
  targetLines: string[],
  changes: ChangeObject<string[]>[],
  baseOffset = 0
): BaseEdit<string[]>[] {
  const edits: BaseEdit<string[]>[] = []
  let baseIdx = 0
  let targetIdx = 0
  let i = 0
  while (i < changes.length) {
    const change = changes[i]
    if (!change.added && !change.removed) {
      for (let k = 0; k < change.count; k += 1) {
        if (baseLines[baseIdx + k] !== targetLines[targetIdx + k]) {
          edits.push({
            start: baseOffset + baseIdx + k,
            end: baseOffset + baseIdx + k + 1,
            replacement: [targetLines[targetIdx + k]]
          })
        }
      }
      baseIdx += change.count
      targetIdx += change.count
      i += 1
      continue
    }
    const start = baseOffset + baseIdx
    let removedCount = 0
    const addedLines: string[] = []
    while (i < changes.length && (changes[i].added || changes[i].removed)) {
      if (changes[i].removed) {
        removedCount += changes[i].count
      } else if (changes[i].added) {
        for (let k = 0; k < changes[i].count; k += 1) {
          addedLines.push(targetLines[targetIdx + k])
        }
        targetIdx += changes[i].count
      }
      i += 1
    }
    edits.push({ start, end: start + removedCount, replacement: addedLines })
    baseIdx += removedCount
  }
  return edits
}

function applyLineEdits(
  baseLines: string[],
  edits: BaseEdit<string[]>[],
  baseOffset: number
): string {
  const out: string[] = []
  let pos = 0
  for (const edit of edits) {
    const relStart = edit.start - baseOffset
    const relEnd = edit.end - baseOffset
    for (let k = pos; k < relStart; k += 1) {
      out.push(baseLines[k])
    }
    for (const line of edit.replacement) {
      out.push(line)
    }
    pos = relEnd
  }
  for (let k = pos; k < baseLines.length; k += 1) {
    out.push(baseLines[k])
  }
  return out.join('')
}

function alignLines(
  baseLines: string[],
  oursLines: string[],
  budget: DiffBudget
): ChangeObject<string[]>[] | undefined {
  const baseNorm = baseLines.map(normalizeLineForAlignment)
  const oursNorm = oursLines.map(normalizeLineForAlignment)
  return diffWithinBudget(budget, Math.min(baseNorm.length, oursNorm.length), (maxEditLength) =>
    diffArrays(baseNorm, oursNorm, { maxEditLength })
  )
}

/** Merges by line; lines that both sides changed merge by word. Null when a diff is over budget. */
export function mergeLines3Way(
  base: string,
  ours: string,
  theirs: string,
  budget: DiffBudget,
  theirsFirst: boolean,
  alignsByPosition: boolean,
  onMeetAtLineEnd?: () => void
): string | null {
  const baseLines = splitLinesKeepNewline(base)
  const oursLines = splitLinesKeepNewline(ours)
  const theirsLines = splitLinesKeepNewline(theirs)

  const theirsEdits = trimmedLineEdits(baseLines, theirsLines, budget)
  if (!theirsEdits) {
    return null
  }
  if (theirsEdits.length === 0) {
    return ours
  }

  const oursChanges =
    alignsByPosition && baseLines.length === oursLines.length
      ? [{ value: baseLines, count: baseLines.length, added: false, removed: false }]
      : alignLines(baseLines, oursLines, budget)
  if (!oursChanges) {
    return null
  }
  const oursEdits = arrayChangesToLineEdits(baseLines, oursLines, oursChanges)

  return mergeEdits<string[], string[]>(oursEdits, theirsEdits, {
    baseLength: baseLines.length,
    isEqual: (a, b) => a.length === b.length && a.every((line, index) => line === b[index]),
    emitBaseRange: (out, from, to) => {
      for (let k = from; k < to; k += 1) {
        out.push(baseLines[k])
      }
    },
    emitReplacement: (out, lines) => {
      out.push(...lines)
    },
    sliceBase: (from, to) => baseLines.slice(from, to),
    applyCluster: applyLineEdits,
    toText: (lines) => lines.join(''),
    seqToText: (lines) => lines.join(''),
    // A deleted line takes its source-only indent along instead of leaving it on the next line.
    resolveConflict: (b, o, t) =>
      t === '' && normalizeLineForAlignment(b) === normalizeLineForAlignment(o)
        ? ''
        : mergeWords3Way(b, o, t, budget, theirsFirst, onMeetAtLineEnd)
  })
}
