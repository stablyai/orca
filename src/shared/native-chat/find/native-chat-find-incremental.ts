import { BoundedMap } from '../../collections/bounded-map'
import { splitStableInlineChunks } from './native-chat-find-inline-chunks'
import {
  CLOSING_FENCE,
  isPurePlainParagraph,
  readFindFenceOpen,
  splitStableMarkdownBlocks,
  stripFenceIndent,
  type ParsedMarkdownChunk
} from './native-chat-find-markdown-chunks'
import {
  countStepFolded,
  scoreFindChunkStep,
  trimAsciiSpaces,
  trimTrailingAsciiSpaces
} from './native-chat-find-match-counter'
import { countMarkdownBlockMatches, parseSingleMarkdownChunk } from './native-chat-find-text'
import {
  readFindTableHeader,
  readFindTableTail,
  readUnclosedFindInline
} from './native-chat-find-streaming-tails'

const FLUSH_CHARS = 512
const LINE_PREFIX = /^ {0,3}(?:> ?)*(?:(?:[-+*]|\d{1,9}[.)]|#{1,6})[ \t]+)?/
type Cursor = {
  q: string
  count: number
  carry: string
  endsPlain: boolean
  hasContent: boolean
  spaces: number
  tail: string
  fence: ReturnType<typeof readFindFenceOpen>
  rewindOn: string
  table: boolean
  atRowStart: boolean
}
const cursors = new BoundedMap<string, Cursor>({
  maxEntries: 128,
  maxBytes: 2 * 1024 * 1024,
  sizeOf: (c, key) => 256 + 2 * (key.length + c.tail.length + c.carry.length)
})
const ZERO = {
  carry: '',
  endsPlain: false,
  hasContent: false,
  spaces: 0,
  fence: null,
  rewindOn: '',
  table: false,
  atRowStart: false
}
function scorePlain(c: Cursor, text: string, commit = false): number {
  const trimmed = trimTrailingAsciiSpaces(text)
  const body = c.hasContent ? trimmed : commit ? trimmed.trimStart() : trimAsciiSpaces(trimmed)
  const trailing = text.length - trimmed.length
  if (!body) {
    if (commit && c.hasContent) {
      c.spaces += trailing
    }
    return 0
  }
  const step = countStepFolded(c.endsPlain ? c.carry : '', ' '.repeat(c.spaces) + body, c.q)
  if (commit) {
    c.count += step.count
    c.carry = step.carry
    c.endsPlain = c.hasContent = true
    c.spaces = trailing
  }
  return step.count
}
function applyChunk(c: Cursor, chunk: ParsedMarkdownChunk, mutate = true) {
  const s = scoreFindChunkStep(
    c.carry,
    c.endsPlain,
    ' '.repeat(c.spaces),
    chunk.segments,
    chunk.startsWithPlainText,
    chunk.endsWithPlainText,
    c.q
  )
  if (mutate) {
    c.spaces = 0
    c.count += s.count
    c.carry = s.carry
    c.endsPlain = s.endsPlain
    c.hasContent ||= s.changed
  }
  return s.count
}
function advanceFenced(c: Cursor): boolean {
  const f = c.fence!
  const lastNl = c.tail.lastIndexOf('\n')
  if (lastNl === -1) {
    return false
  }
  const lines = c.tail.slice(0, lastNl).split('\n')
  const rest = c.tail.slice(lastNl + 1)
  for (let i = 0; i < lines.length; i++) {
    const close = CLOSING_FENCE.exec(lines[i]!)
    if (close && close[1]![0] === f.char && close[1]!.length >= f.len) {
      Object.assign(c, ZERO, { tail: [...lines.slice(i + 1), rest].join('\n').replace(/^\n+/, '') })
      return c.tail.length > 0
    }
    if (!f.isMath) {
      const step = countStepFolded(
        c.carry,
        (f.started ? '\n' : '') + stripFenceIndent(lines[i]!, f.indent),
        c.q
      )
      Object.assign(c, { count: c.count + step.count, carry: step.carry })
      f.started = true
    }
  }
  c.tail = rest
  return false
}
function flushPlain(c: Cursor, raw: string): void {
  const keep = Math.max(32, c.q.length)
  let cut = raw.lastIndexOf(' ', raw.length - keep)
  cut = cut >= 0 ? cut + 1 : raw.length - keep
  const previous = raw.charCodeAt(cut - 1)
  if (previous >= 0xd800 && previous <= 0xdbff) {
    cut -= 1
  }
  if (cut > 0) {
    scorePlain(c, raw.slice(0, cut), true)
    c.tail = raw.slice(cut)
  }
}
function advanceTable(c: Cursor): boolean {
  if (!c.table) {
    const header = !c.hasContent && readFindTableHeader(c.tail)
    if (!header) {
      return false
    }
    c.count += countMarkdownBlockMatches(header, c.q)
    c.tail = c.tail.slice(header.length + 1)
    c.table = c.atRowStart = true
  }
  const next = readFindTableTail(c.tail, c.atRowStart, (cell) => {
    c.count += liveTailCount({ ...c, tail: cell })
    Object.assign(c, ZERO, { table: true })
  })
  c.tail = next.tail
  c.table = next.table
  c.atRowStart = next.atRowStart
  if (c.table && c.tail.length >= FLUSH_CHARS && isPurePlainParagraph(c.tail)) {
    flushPlain(c, c.tail)
    c.atRowStart = false
  }
  return c.table
}
function advanceParagraph(c: Cursor): void {
  const raw = c.tail
  if (!c.hasContent && /^ {0,3}(`{3,}|~{3,})/.test(raw)) {
    const nl = raw.indexOf('\n')
    const open = nl === -1 ? null : readFindFenceOpen(raw.slice(0, nl))
    if (open) {
      c.fence = open
      c.tail = raw.slice(nl + 1)
      return
    }
  }
  if (raw.length < FLUSH_CHARS) {
    return
  }
  // A container prefix is omitted once its first line can be committed.
  const body = c.hasContent ? raw : raw.replace(LINE_PREFIX, '')
  if (isPurePlainParagraph(body)) {
    flushPlain(c, body)
    return
  }
  const chunks = splitStableInlineChunks(body, FLUSH_CHARS)
  if (chunks) {
    let prefix = raw.slice(0, raw.length - body.length)
    for (const chunk of chunks.slice(0, -1)) {
      applyChunk(c, parseSingleMarkdownChunk(prefix + chunk))
      c.spaces = 1
      prefix = ''
    }
    c.tail = chunks.at(-1)!
    return
  }
  const open = readUnclosedFindInline(body, FLUSH_CHARS)
  if (open) {
    c.rewindOn = [...new Set(c.rewindOn + open.rewindOn)].join('')
    flushPlain(c, open.text)
  }
}
function liveTailCount(c: Cursor): number {
  const raw = c.tail
  if (c.fence && raw) {
    const close = CLOSING_FENCE.exec(raw)
    if (
      c.fence.isMath ||
      (close && close[1]![0] === c.fence.char && close[1]!.length >= c.fence.len)
    ) {
      return 0
    }
    return countStepFolded(
      c.carry,
      (c.fence.started ? '\n' : '') + stripFenceIndent(raw, c.fence.indent),
      c.q
    ).count
  }
  if (isPurePlainParagraph(raw)) {
    return scorePlain(c, raw)
  }
  if (c.table) {
    return applyChunk(c, parseSingleMarkdownChunk(`| |\n|-|\n| ${raw} |`), false)
  }
  return c.hasContent
    ? applyChunk(c, parseSingleMarkdownChunk(raw), false)
    : countMarkdownBlockMatches(raw, c.q)
}
function advance(c: Cursor): void {
  for (;;) {
    if ((c.fence && !advanceFenced(c)) || advanceTable(c)) {
      return
    }
    if (c.hasContent) {
      const boundary = c.tail.search(/\n(?=\n| {0,3}(?:[-+*]|1[.)]|>|#{1,6})[ \t])/)
      if (boundary !== -1) {
        c.count += liveTailCount({ ...c, tail: c.tail.slice(0, boundary) })
        Object.assign(c, ZERO, { tail: c.tail.slice(boundary + 1).replace(/^\n+/, '') })
        continue
      }
    } else {
      commitStableBlocks(c)
    }
    const before = c.tail.length
    advanceParagraph(c)
    if (c.tail.length === before && !c.fence) {
      return
    }
  }
}
function commitStableBlocks(c: Cursor): void {
  const blocks = splitStableMarkdownBlocks(c.tail)
  for (const block of blocks.slice(0, -1)) {
    c.count += countMarkdownBlockMatches(block, c.q)
  }
  c.tail = blocks.at(-1) ?? ''
}
/** Counts matches incrementally for an append-only message in O(delta); rewinds on rewrite or delimiter close. */
export function countNativeChatFindIncremental({
  docKey,
  foldedQuery,
  delta,
  readFullText
}: {
  docKey: string
  foldedQuery: string
  delta?: string
  readFullText: () => string
}): number {
  if (!foldedQuery) {
    return 0
  }
  const key = `${docKey}\0${foldedQuery}`
  const existing = cursors.get(key)
  let c: Cursor
  if (
    !existing ||
    delta === undefined ||
    Array.from(existing.rewindOn).some((marker) => delta.includes(marker)) ||
    (existing.hasContent &&
      !existing.fence &&
      (delta.includes('\n[') || delta.includes('\n---') || delta.includes('\n===')))
  ) {
    c = { q: foldedQuery, count: 0, tail: readFullText(), ...ZERO }
  } else {
    c = existing
    c.tail += delta
  }
  advance(c)
  cursors.set(key, c)
  return c.count + liveTailCount(c)
}
export function clearNativeChatFindIncrementalDoc(docKey: string): void {
  for (const key of cursors.keys()) {
    if (key.startsWith(`${docKey}\0`)) {
      cursors.delete(key)
    }
  }
}
