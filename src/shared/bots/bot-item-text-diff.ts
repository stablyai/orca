// An item text's before and after as diff rows: changed lines with their changed words marked.
import { diffArrays } from 'diff'

export type BotItemDiffSegment = { text: string; kind: 'same' | 'changed' | 'gap' }
export type BotItemDiffRow =
  | { kind: 'add' | 'del' | 'context'; segments: BotItemDiffSegment[] }
  | { kind: 'gap' }

// The diff library's own word splitter cuts non-Latin words into letters. CJK has no spaces to split at.
const CJK = String.raw`[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]`
const TOKEN = new RegExp(
  String.raw`https?:\/\/[^\s)\]]+|${CJK}|(?:(?!${CJK})[\p{L}\p{M}\p{N}_])+|\s+|[^]`,
  'gu'
)
// Where folded text may be cut: between words, or anywhere in CJK.
const FOLD_UNIT = new RegExp(String.raw`\s+|${CJK}|(?:(?!${CJK})\S)+`, 'gu')
// Past these a diff costs too much to compute; the text then reads as removed and added whole.
const MAX_LINE_EDITS = 1_000
const MAX_WORD_EDITS = 600
const PAIR_WINDOW = 20
// Lines sharing less than this were rewritten, and marking every word of them says nothing.
const MIN_SHARED_RATIO = 0.4
const CONTEXT_LINES = 1
const CONTEXT_CHARS = 48

const tokensOf = (line: string): string[] => line.match(TOKEN) ?? []
const linesOf = (text: string): string[] => (text === '' ? [] : text.split('\n'))
const plainRow = (kind: 'add' | 'del', line: string): BotItemDiffRow => ({
  kind,
  segments: [{ text: line, kind: 'same' }]
})

function sharedRatio(a: readonly string[], b: readonly string[]): number {
  const counts = new Map<string, number>()
  for (const token of a) {
    counts.set(token, (counts.get(token) ?? 0) + token.length)
  }
  let shared = 0
  for (const token of b) {
    const left = counts.get(token) ?? 0
    if (left > 0) {
      shared += token.length
      counts.set(token, left - token.length)
    }
  }
  const length = (tokens: readonly string[]) => tokens.reduce((sum, t) => sum + t.length, 0)
  return shared / Math.max(length(a), length(b), 1)
}

function changedLinePair(removed: string[], added: string[]): BotItemDiffRow[] {
  const changes = diffArrays(removed, added, { maxEditLength: MAX_WORD_EDITS })
  if (!changes) {
    return [plainRow('del', removed.join('')), plainRow('add', added.join(''))]
  }
  const side = (kind: 'add' | 'del'): BotItemDiffRow => {
    const parts = changes.filter((change) => (kind === 'add' ? !change.removed : !change.added))
    const isChanged = (index: number) => Boolean(parts[index]?.added || parts[index]?.removed)
    const segments: BotItemDiffSegment[] = []
    parts.forEach((part, index) => {
      const text = part.value.join('')
      // The space between two changed words changes with them.
      const joins = text.trim() === '' && isChanged(index - 1) && isChanged(index + 1)
      const segmentKind = isChanged(index) || joins ? 'changed' : 'same'
      const last = segments.at(-1)
      if (last?.kind === segmentKind) {
        last.text += text
      } else {
        segments.push({ text, kind: segmentKind })
      }
    })
    return { kind, segments }
  }
  return [side('del'), side('add')]
}

/** A removed line sits right above the added line it became, so long paragraphs compare in place. */
function changedBlock(removed: readonly string[], added: readonly string[]): BotItemDiffRow[] {
  const rows: BotItemDiffRow[] = []
  const addedTokens = added.map(tokensOf)
  let nextAdded = 0
  for (const line of removed) {
    const tokens = tokensOf(line)
    const match = addedTokens.findIndex(
      (other, index) =>
        index >= nextAdded &&
        index < nextAdded + PAIR_WINDOW &&
        sharedRatio(tokens, other) >= MIN_SHARED_RATIO
    )
    if (match === -1) {
      rows.push(plainRow('del', line))
      continue
    }
    rows.push(...added.slice(nextAdded, match).map((other) => plainRow('add', other)))
    rows.push(...changedLinePair(tokens, addedTokens[match]!))
    nextAdded = match + 1
  }
  rows.push(...added.slice(nextAdded).map((line) => plainRow('add', line)))
  return rows
}

export function botItemTextDiff(from: string, to: string): BotItemDiffRow[] {
  const before = linesOf(from)
  const after = linesOf(to)
  const changes = diffArrays(before, after, { maxEditLength: MAX_LINE_EDITS })
  if (!changes) {
    return [
      ...before.map((line) => plainRow('del', line)),
      ...after.map((line) => plainRow('add', line))
    ]
  }
  const rows: BotItemDiffRow[] = []
  let removed: string[] = []
  let added: string[] = []
  const flush = (): void => {
    rows.push(...changedBlock(removed, added))
    removed = []
    added = []
  }
  for (const change of changes) {
    if (change.removed) {
      removed.push(...change.value)
    } else if (change.added) {
      added.push(...change.value)
    } else {
      flush()
      for (const line of change.value) {
        rows.push({ kind: 'context', segments: [{ text: line, kind: 'same' }] })
      }
    }
  }
  flush()
  return rows
}

/** As many whole words from the start of `tokens` as reach the context length. */
function leading(tokens: readonly string[]): string {
  let out = ''
  for (const token of tokens) {
    if (out.length >= CONTEXT_CHARS) {
      break
    }
    out += token
  }
  return out
}

function trailing(tokens: readonly string[]): string {
  let start = tokens.length
  let length = 0
  while (start > 0 && length < CONTEXT_CHARS) {
    start -= 1
    length += tokens[start]!.length
  }
  return tokens.slice(start).join('')
}

function foldSegments(segments: readonly BotItemDiffSegment[]): BotItemDiffSegment[] {
  if (!segments.some((segment) => segment.kind === 'changed')) {
    return [...segments]
  }
  return segments.flatMap((segment, index): BotItemDiffSegment[] => {
    if (segment.kind !== 'same') {
      return [segment]
    }
    const tokens = segment.text.match(FOLD_UNIT) ?? []
    const head = index === 0 ? '' : leading(tokens)
    const tail = index === segments.length - 1 ? '' : trailing(tokens)
    const hidden = segment.text.length - head.length - tail.length
    if (hidden < CONTEXT_CHARS) {
      return [segment]
    }
    return [
      { text: head, kind: 'same' as const },
      { text: segment.text.slice(head.length, head.length + hidden), kind: 'gap' as const },
      { text: tail, kind: 'same' as const }
    ].filter((part) => part.text !== '')
  })
}

function foldContextLine(line: string): BotItemDiffSegment[] {
  const head = leading(line.match(FOLD_UNIT) ?? [])
  return line.length - head.length < CONTEXT_CHARS
    ? [{ text: line, kind: 'same' }]
    : [
        { text: head, kind: 'same' },
        { text: line.slice(head.length), kind: 'gap' }
      ]
}

/** The changes with a little text around them; what is left out reads as gaps. */
export function foldBotItemTextDiff(rows: readonly BotItemDiffRow[]): BotItemDiffRow[] {
  const near = new Set<number>()
  rows.forEach((row, index) => {
    if (row.kind === 'add' || row.kind === 'del') {
      for (let i = index - CONTEXT_LINES; i <= index + CONTEXT_LINES; i += 1) {
        near.add(i)
      }
    }
  })
  const out: BotItemDiffRow[] = []
  rows.forEach((row, index) => {
    if (!near.has(index)) {
      if (out.at(-1)?.kind !== 'gap') {
        out.push({ kind: 'gap' })
      }
    } else if (row.kind === 'add' || row.kind === 'del') {
      out.push({ kind: row.kind, segments: foldSegments(row.segments) })
    } else if (row.kind === 'context') {
      out.push({ kind: 'context', segments: foldContextLine(row.segments[0]!.text) })
    }
  })
  return out
}
