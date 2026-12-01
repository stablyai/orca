import { BoundedMap } from '../../collections/bounded-map'
import { splitStableInlineChunks } from './native-chat-find-inline-chunks'
import {
  CLOSING_FENCE,
  isPurePlainParagraph,
  OPENING_FENCE,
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

const FLUSH_CHARS = 512
const BACKTICK_MIN_TAIL = 256

type Cursor = {
  q: string
  count: number
  carry: string
  endsPlain: boolean
  hasContent: boolean
  spaces: number
  tail: string
  fence: { char: '`' | '~'; len: number; indent: number; isMath: boolean; started: boolean } | null
  unclosedBt: boolean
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
  unclosedBt: false
}

function commitPlain(c: Cursor, text: string): void {
  const lead = c.hasContent ? 0 : text.length - text.trimStart().length
  const trimmed = trimTrailingAsciiSpaces(text)
  const body = trimmed.slice(lead)
  const trailing = text.length - trimmed.length
  if (!body) {
    c.spaces += c.hasContent ? trailing : 0
    return
  }
  const step = countStepFolded(c.endsPlain ? c.carry : '', ' '.repeat(c.spaces) + body, c.q)
  Object.assign(c, {
    count: c.count + step.count,
    carry: step.carry,
    endsPlain: true,
    hasContent: true,
    spaces: trailing
  })
}

function applyChunk(c: Cursor, chunk: ParsedMarkdownChunk, sep: string | null, mutate = true) {
  const s = scoreFindChunkStep(
    c.carry,
    c.endsPlain,
    ' '.repeat(c.spaces) + (sep ?? ''),
    chunk.segments,
    chunk.startsWithPlainText,
    chunk.endsWithPlainText,
    c.q
  )
  if (mutate) {
    Object.assign(c, {
      spaces: 0,
      count: c.count + s.count,
      carry: s.carry,
      endsPlain: s.endsPlain,
      hasContent: c.hasContent || s.changed
    })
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

function advanceParagraph(c: Cursor): void {
  const raw = c.tail
  if (!c.hasContent && /^ {0,3}(`{3,}|~{3,})/.test(raw)) {
    const nl = raw.indexOf('\n')
    const open = nl === -1 ? null : OPENING_FENCE.exec(raw.slice(0, nl))
    if (open && !(open[2]![0] === '`' && open[3]!.includes('`'))) {
      c.fence = {
        char: open[2]![0] === '~' ? '~' : '`',
        len: open[2]!.length,
        indent: open[1]!.length,
        isMath: (open[3]!.trim().split(/[ \t]+/)[0] ?? '') === 'math',
        started: false
      }
      c.tail = raw.slice(nl + 1)
      return
    }
  }
  if (raw.length < FLUSH_CHARS) {
    return
  }
  if (isPurePlainParagraph(raw)) {
    const cut = raw.lastIndexOf(' ')
    if (cut > 0) {
      commitPlain(c, raw.slice(0, cut + 1))
      c.tail = raw.slice(cut + 1)
    }
    return
  }
  const chunks = splitStableInlineChunks(raw, FLUSH_CHARS)
  if (chunks && chunks.length > 1) {
    for (let i = 0; i < chunks.length - 1; i++) {
      applyChunk(c, parseSingleMarkdownChunk(chunks[i]!), i === 0 ? null : ' ')
    }
    c.spaces = 1
    c.tail = chunks.at(-1)!
    return
  }
  const bt = raw.indexOf('`')
  if (
    !raw.includes('\n') &&
    bt !== -1 &&
    bt === raw.lastIndexOf('`') &&
    raw.length - bt >= BACKTICK_MIN_TAIL &&
    isPurePlainParagraph(raw.slice(0, bt))
  ) {
    commitPlain(c, raw.slice(0, bt + 1))
    c.unclosedBt = true
    c.tail = raw.slice(bt + 1)
  }
}

function liveTailCount(c: Cursor): number {
  const raw = c.tail
  if (!raw) {
    return 0
  }
  if (c.fence) {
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
    const trimmed = c.hasContent ? trimTrailingAsciiSpaces(raw) : trimAsciiSpaces(raw)
    return trimmed
      ? countStepFolded(c.endsPlain ? c.carry : '', ' '.repeat(c.spaces) + trimmed, c.q).count
      : 0
  }
  return c.hasContent
    ? applyChunk(c, parseSingleMarkdownChunk(raw), null, false)
    : countMarkdownBlockMatches(raw, c.q)
}

function advance(c: Cursor): void {
  for (;;) {
    if (c.fence) {
      if (!advanceFenced(c)) {
        return
      }
      continue
    }
    const blank = c.tail.indexOf('\n\n')
    if (blank !== -1) {
      const blocks = c.hasContent ? null : splitStableMarkdownBlocks(c.tail)
      if (blocks && blocks.length > 1) {
        for (let i = 0; i < blocks.length - 1; i++) {
          c.count += countMarkdownBlockMatches(blocks[i]!, c.q)
        }
        Object.assign(c, ZERO, { tail: blocks.at(-1)! })
        continue
      }
      if (c.hasContent) {
        c.count += liveTailCount({ ...c, tail: c.tail.slice(0, blank) })
        Object.assign(c, ZERO, { tail: c.tail.slice(blank + 2).replace(/^\n+/, '') })
        continue
      }
    }
    const before = c.tail.length
    advanceParagraph(c)
    if (c.tail.length === before && !c.fence) {
      return
    }
  }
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
    (existing.unclosedBt && delta.includes('`')) ||
    (existing.hasContent &&
      !existing.fence &&
      (delta.includes('\n[') || delta.includes('\n---') || delta.includes('\n===')))
  ) {
    c = { q: foldedQuery, count: 0, tail: '', ...ZERO }
    const blocks = splitStableMarkdownBlocks(readFullText())
    for (let i = 0; i < blocks.length - 1; i++) {
      c.count += countMarkdownBlockMatches(blocks[i]!, foldedQuery)
    }
    c.tail = blocks.at(-1) ?? ''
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
