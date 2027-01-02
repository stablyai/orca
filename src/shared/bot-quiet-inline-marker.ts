import { lastMarkdownInlineBlockStart, INDENTED_CODE } from './markdown/markdown-code-span-scanner'
import { inlineMarkdownSpanEnd, stripInlineMarkdown } from './markdown/markdown-plain-inline'

const MARKER_DRESSING = /^[`*_]*/
const MAX_GLUED_OPEN = 8
// Non-dressing glued tails hold at most 16 Unicode code points (up to 32 UTF-16 code units).
const MAX_GLUED_TAIL_UTF16 = 32
const MAX_GLUED_TRAILING_PUNCT = 8
const INLINE_GLUE_CHARS = /^[\p{L}\p{N}_]*$/u
const GLUED_PREFIX_HAS_WORD = /[\p{L}\p{N}]/u
const GLUED_PREFIX_CODE = /[/:\\_$@<>{}]|\.[^.]/
const GLUED_PREFIX_CALL = /[\p{L}\p{N}][([]/u
const GLUED_PREFIX_OPENERS: Readonly<Record<string, string>> = {
  '"': '"',
  "'": "'",
  '\u201c': '\u201d',
  '\u2018': '\u2019',
  '(': ')',
  '[': ']'
}

export const BOT_SENTENCE_PUNCTUATION = /^[.!?\u3002\uFF01\uFF1F]+/u
const isDressingCode = (code: number): boolean => code === 96 || code === 42 || code === 95
const isTrailingMarkerCode = (code: number): boolean =>
  isDressingCode(code) || code === 46 || code === 33

function countRun(text: string, from: number, code: number): number {
  let run = 0
  while (from + run < text.length && text.charCodeAt(from + run) === code) {
    run += 1
  }
  return run
}

function endsWithRepeatedCode(text: string, code: number, run: number): boolean {
  if (run * 2 > text.length) {
    return false
  }
  for (let i = text.length - run; i < text.length; i += 1) {
    if (text.charCodeAt(i) !== code) {
      return false
    }
  }
  return true
}

function hasBalancedEdgeRun(text: string, code: number): boolean {
  if (text.charCodeAt(text.length - 1) !== code) {
    return false
  }
  const run = countRun(text, 0, code)
  return (
    text.length > run * 2 &&
    text.charCodeAt(text.length - run - 1) !== code &&
    endsWithRepeatedCode(text, code, run)
  )
}

function trimTrailing(text: string, allowBang: boolean): string {
  let end = text.length
  while (
    end > 0 &&
    (text.charCodeAt(end - 1) === 46 || (allowBang && text.charCodeAt(end - 1) === 33))
  ) {
    end -= 1
  }
  return end === text.length ? text : text.slice(0, end)
}

function indexLastBacktickRuns(line: string, from: number): Map<number, number> {
  const last = new Map<number, number>()
  let pos = line.indexOf('`', from)
  while (pos !== -1) {
    const run = countRun(line, pos, 96)
    last.set(run, pos)
    pos = line.indexOf('`', pos + run)
  }
  return last
}

function isEscaped(line: string, pos: number): boolean {
  let backslashes = 0
  while (pos - 1 - backslashes >= 0 && line.charCodeAt(pos - 1 - backslashes) === 92) {
    backslashes += 1
  }
  return (backslashes & 1) === 1
}

/** The end of the next backtick run of exactly this length, or -1. */
function closingBackticksEnd(line: string, from: number, run: number): number {
  let pos = line.indexOf('`', from)
  while (pos !== -1) {
    const closeRun = countRun(line, pos, 96)
    if (closeRun === run) {
      return pos + closeRun
    }
    pos = line.indexOf('`', pos + closeRun)
  }
  return -1
}

/** Whether `limit` sits inside a CommonMark inline code span on `line`. */
function insideInlineCode(
  line: string,
  limit: number,
  streamingLine: boolean,
  message?: string
): boolean {
  let pos = line.indexOf('`')
  if (pos === -1 || pos >= limit) {
    return false
  }
  // The first tick may close a previous line before a new literal opens.
  if (streamingLine && message) {
    const start = message.lastIndexOf('\n') + 1
    const prior = start ? message.lastIndexOf('`', start - 1) : -1
    if (prior !== -1 && prior > message.lastIndexOf('\n\n')) {
      const block = lastMarkdownInlineBlockStart(message)
      if (block <= prior) {
        return insideInlineCode(message.slice(block), start - block + limit, true)
      }
    }
  }
  let lastByRun: Map<number, number> | undefined
  while (pos !== -1 && pos < limit) {
    if (isEscaped(line, pos)) {
      pos = line.indexOf('`', pos + 1)
      continue
    }
    const run = countRun(line, pos, 96)
    const openEnd = pos + run
    if (openEnd > limit) {
      return false
    }
    if (lastByRun && (lastByRun.get(run) ?? -1) < openEnd) {
      pos = line.indexOf('`', openEnd)
      continue
    }
    const closeEnd = closingBackticksEnd(line, openEnd, run)
    if (closeEnd === -1) {
      // Unclosed run: hold conservatively while streaming; literal text per CommonMark when settled.
      if (streamingLine) {
        return true
      }
      lastByRun ??= indexLastBacktickRuns(line, openEnd)
      pos = line.indexOf('`', openEnd)
      continue
    }
    if (closeEnd > limit) {
      return true
    }
    pos = line.indexOf('`', closeEnd)
  }
  return false
}

/** Whether cutting the marker would take the closer of emphasis opened before it. */
function closesEarlierEmphasis(line: string, tokenStart: number, tail: string): boolean {
  const prefix = line.slice(0, tokenStart)
  return (
    /[*_~]/.test(tail) &&
    /[*_~]/.test(prefix) &&
    !stripInlineMarkdown(line).startsWith(stripInlineMarkdown(prefix))
  )
}

/** A marker can close a span opened before the last line of this paragraph. */
export function wrappedMarkerEnd(
  message: string,
  cut: number,
  end: number,
  marker: string
): number {
  if (!end || !message.includes('\n')) {
    return cut
  }
  const lastBlockStart = lastMarkdownInlineBlockStart(message.slice(0, end))
  const block = message.slice(lastBlockStart, end)
  if (lastBlockStart >= cut || !block.includes('\n')) {
    return cut
  }
  const first = block.replace(/^(?: {0,3}(?:>[ \t]?|(?:[-*+]|\d{1,9}[.)])[ \t]))+/, '')
  if (INDENTED_CODE.test(first)) {
    return cut
  }
  const close = lastBlockStart + inlineMarkdownSpanEnd(block, cut - lastBlockStart)
  if (
    close <= cut ||
    message.lastIndexOf(marker, close - 1) < Math.max(cut, message.lastIndexOf('\n', close - 1))
  ) {
    return cut
  }
  return close
}

/** Reject glued trailing markers that close an earlier delimiter or leave unbalanced dressing. */
export function isBalancedInlineMarker(
  token: string,
  marker: string,
  streamingLine: boolean
): boolean {
  const open = MARKER_DRESSING.exec(token)![0]
  if (open.length > MAX_GLUED_OPEN) {
    return false
  }
  const bare = token.slice(open.length)
  if (streamingLine && bare.length < marker.length) {
    return marker.startsWith(bare)
  }
  if (!bare.startsWith(marker)) {
    return false
  }
  const core = trimTrailing(bare.slice(marker.length), true)
  const close = open ? [...open].toReversed().join('') : ''
  let inner = core
  if (close) {
    if (core.endsWith(close)) {
      inner = core.slice(0, -close.length)
    } else if (streamingLine) {
      let matched = 0
      for (let len = Math.min(close.length - 1, core.length); len > 0; len -= 1) {
        if (core.endsWith(close.slice(0, len))) {
          matched = len
          break
        }
      }
      inner = core.slice(0, core.length - matched)
    } else {
      return false
    }
  }
  const glue = trimTrailing(inner, true)
  return INLINE_GLUE_CHARS.test(glue) && !glue.endsWith('_')
}

function isDressedMarkerWord(word: string, marker: string): boolean {
  if (word === marker) {
    return true
  }
  const opener = word[0]
  if (opener === '*' || opener === '_') {
    const code = opener.charCodeAt(0)
    if (word.charCodeAt(word.length - 1) !== code) {
      return false
    }
    const run = countRun(word, 0, code)
    return (
      word.length === marker.length + run * 2 &&
      endsWithRepeatedCode(word, code, run) &&
      word.slice(run, -run) === marker
    )
  }
  const closer = opener ? GLUED_PREFIX_OPENERS[opener] : undefined
  return (
    closer !== undefined &&
    word.length === marker.length + 2 &&
    word.endsWith(closer) &&
    word.slice(1, -1) === marker
  )
}

/** Whether a punctuation-glued marker (`now.NO_REPLY`) follows sentence text rather than a path,
 *  URL, dotted/code identifier, or unclosed quoted/bracketed token. */
function hasGluedSentencePrefix(
  line: string,
  tokenStart: number,
  punctIndex: number,
  marker: string
): boolean {
  const punct = line[punctIndex]!
  const before = line.slice(tokenStart, punctIndex)
  const word = trimTrailing(before, false)
  if (!word) {
    return false
  }
  const opener = word[0]!
  if (opener === '`') {
    return hasBalancedEdgeRun(word, 96) && GLUED_PREFIX_HAS_WORD.test(word)
  }
  const closer = GLUED_PREFIX_OPENERS[opener]
  if (
    (opener === '*' && !hasBalancedEdgeRun(word, 42)) ||
    (closer && !word.endsWith(closer)) ||
    (punct === '.' && (before.endsWith('?') || before.endsWith('!')))
  ) {
    return false
  }
  return (
    isDressedMarkerWord(word, marker) ||
    (GLUED_PREFIX_HAS_WORD.test(word) &&
      !GLUED_PREFIX_CODE.test(word) &&
      !(
        punct === '.' &&
        (word.includes('(') || word.includes('[')) &&
        GLUED_PREFIX_CALL.test(word)
      ))
  )
}

function lastHorizontalSpace(line: string): number {
  const space = line.lastIndexOf(' ')
  return space === -1
    ? line.lastIndexOf('\t')
    : line.includes('\t', space + 1)
      ? line.lastIndexOf('\t')
      : space
}

function hasLocalMarkerBoundary(line: string, lastNeedle: number, maxAfterNeedle: number): boolean {
  let local = Math.max(0, lastNeedle - maxAfterNeedle)
  while (local > 0 && isDressingCode(line.charCodeAt(local - 1))) {
    local -= 1
  }
  for (let i = lastNeedle - 1, floor = local > 0 ? local - 1 : 0; i >= floor; i -= 1) {
    const code = line.charCodeAt(i)
    if (code === 32 || code === 9 || BOT_SENTENCE_PUNCTUATION.test(line[i]!)) {
      return true
    }
  }
  return false
}

type InlineMarkerOptions = {
  message: string
  marker: string
  streamingLine: boolean
  matchesMarker: (text: string, punctuation: string) => boolean
  isCodeLine?: () => boolean
}

/** The cut for a last word like `Done. NO_REPLY`, or -1. */
function spacedMarkerCut(line: string, tokenStart: number, options: InlineMarkerOptions): number {
  const { marker, streamingLine, matchesMarker, isCodeLine } = options
  let wsStart = tokenStart - 1
  while (wsStart >= 0 && (line[wsStart] === ' ' || line[wsStart] === '\t')) {
    wsStart -= 1
  }
  if (wsStart < 0 || !BOT_SENTENCE_PUNCTUATION.test(line[wsStart]!)) {
    return -1
  }
  const token = line.slice(tokenStart)
  const lead = MARKER_DRESSING.exec(token)![0].length
  return token[lead] === marker[0] &&
    matchesMarker(token, line[wsStart]!) &&
    !closesEarlierEmphasis(line, tokenStart, token.slice(lead + marker.length)) &&
    !insideInlineCode(line, wsStart, streamingLine, options.message) &&
    !isCodeLine?.()
    ? wsStart + 1
    : -1
}

/** The cut inside a last word like `Done.NO_REPLY`, or -1. */
function gluedMarkerCut(
  line: string,
  tokenStart: number,
  lastNeedle: number,
  options: InlineMarkerOptions
): number {
  const { marker, streamingLine, matchesMarker, isCodeLine } = options
  const maxAfterNeedle = marker.length + MAX_GLUED_TAIL_UTF16
  if (line.length - lastNeedle > maxAfterNeedle + MAX_GLUED_OPEN + MAX_GLUED_TRAILING_PUNCT) {
    return -1
  }
  let scan = line.length - 1
  while (scan >= tokenStart && isTrailingMarkerCode(line.charCodeAt(scan))) {
    scan -= 1
  }
  const minPunct = Math.max(tokenStart + 1, scan - (MAX_GLUED_OPEN + maxAfterNeedle))
  if (lastNeedle < minPunct) {
    return -1
  }
  for (let punctIndex = scan; punctIndex >= minPunct; punctIndex -= 1) {
    if (!BOT_SENTENCE_PUNCTUATION.test(line[punctIndex]!)) {
      continue
    }
    const token = line.slice(punctIndex + 1)
    return matchesMarker(token, line[punctIndex]!) &&
      isBalancedInlineMarker(token, marker, streamingLine) &&
      hasGluedSentencePrefix(line, tokenStart, punctIndex, marker) &&
      !insideInlineCode(line, punctIndex, streamingLine, options.message) &&
      !isCodeLine?.()
      ? punctIndex + 1
      : -1
  }
  return -1
}

/** Where a trailing inline marker begins after sentence punctuation (spaced or punctuation-glued),
 *  returning the cut offset that preserves the punctuation, or -1 when none matches. */
export function trailingInlineMarkerCut(line: string, options: InlineMarkerOptions): number {
  const { marker, streamingLine } = options
  const lastNeedle = line.lastIndexOf(streamingLine ? marker[0]! : marker)
  const maxAfterNeedle = marker.length + MAX_GLUED_TAIL_UTF16
  if (
    lastNeedle === -1 ||
    (!isTrailingMarkerCode(line.charCodeAt(line.length - 1)) &&
      line.length - lastNeedle > maxAfterNeedle) ||
    !hasLocalMarkerBoundary(line, lastNeedle, maxAfterNeedle)
  ) {
    return -1
  }
  const tokenStart = lastHorizontalSpace(line) + 1
  if (lastNeedle < tokenStart) {
    return -1
  }
  const cut = spacedMarkerCut(line, tokenStart, options)
  return cut === -1 ? gluedMarkerCut(line, tokenStart, lastNeedle, options) : cut
}
