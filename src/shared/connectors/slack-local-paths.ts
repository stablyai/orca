// Slack readers cannot open private host paths; reduce recognized targets without file I/O.

import { isProseUrlTerminator } from '../text/prose-url-boundary'
import {
  CJK_TEXT,
  DELIMITED_PATH_BEFORE_PROSE,
  HOME_PREFIX,
  PATH_BEFORE_PROSE,
  REFERENCE,
  REFERENCE_BEFORE_URL,
  SPACED_ACCOUNT,
  STARTS_LOCAL,
  STILL_PRIVATE
} from './slack-local-path-patterns'

const URL_STOP = /[\s<>"'\x60]/
const STARTS_CJK_WORD = /^[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/u
const MARKDOWN_URL_STOP = /\s/
const TRAILING_PUNCTUATION = /[.,;:!?]/
const MAX_MARKDOWN_TARGET_CHARS = 4096
const MAX_SPLIT_CHARS = 1024
const WORDS = /[\p{sc=Latin}\p{N}]+|[^\P{L}\p{sc=Latin}]+/gu
const DELIMITER = /["'\x60]/

type MarkdownDelimiters = { ends: Int32Array; uriStops: Int32Array }
type MarkdownValidation = { delimiters?: MarkdownDelimiters }
type MarkdownReference = { end: number; titleStart?: number }

function stripMarkdownTitle(target: string): string {
  const close = target.at(-1)
  const open = close === '"' ? '"' : close === "'" ? "'" : close === ')' ? '(' : null
  if (open === null || escapedAt(target, target.length - 1)) {
    return target
  }
  for (let index = target.length - 2; index >= 1; index--) {
    const char = target[index]
    if ((char === open || char === close) && !escapedAt(target, index)) {
      return char === open && MARKDOWN_URL_STOP.test(target[index - 1])
        ? target.slice(0, index).trimEnd()
        : target
    }
  }
  return target
}

function targetOf(raw: string): string {
  const trimmed = stripMarkdownTitle(raw.trim())
  return trimmed.startsWith('<') && trimmed.endsWith('>') ? trimmed.slice(1, -1) : trimmed
}

// `/home` on its own names nobody's folder, and is a page of many web apps. After its `/`, even `#x` can be a folder.
const HOME_PAGE =
  /^\/home(?:\/?|[?#][^\\/]*|[\uff0c\u3002\u3001\uff1b\uff1a\uff01\uff1f\uff09\u201d\u2019\u00bb\u300d\u300f\u3011\u300b][^\\/]*)$/

/** A local path's file name; the home folder itself is `~`. Never empty. */
function nameOf(path: string): string {
  if (HOME_PAGE.test(path)) {
    return path
  }
  const home = HOME_PREFIX.exec(path)?.[0]
  if (home !== undefined && /^[\\/]*$/.test(path.slice(home.length))) {
    return '~'
  }
  return path.split(/[\\/]+/).findLast(Boolean) ?? '~'
}

const isLocal = (target: string): boolean => STARTS_LOCAL.test(target)

function isMarkdownEscape(text: string, index: number): boolean {
  const code = text.charCodeAt(index + 1)
  return (
    (code >= 0x21 && code <= 0x2f) ||
    (code >= 0x3a && code <= 0x40) ||
    (code >= 0x5b && code <= 0x60) ||
    (code >= 0x7b && code <= 0x7e)
  )
}

function isInvalidMarkdownUriChar(char: string): boolean {
  const code = char.charCodeAt(0)
  return code < 0x20 || code === 0x7f || /[<>"\x60]/.test(char)
}

// Index delimiters once so rejected titles cannot repeatedly walk overlapping suffixes.
function indexMarkdownDelimiters(text: string): MarkdownDelimiters {
  const ends = new Int32Array(text.length)
  const uriStops = new Int32Array(text.length)
  const openings = new Int32Array(Math.min(text.length, MAX_MARKDOWN_TARGET_CHARS))
  let first = 0
  let count = 0
  let singleQuote = -1
  let doubleQuote = -1
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (char === '\\' && isMarkdownEscape(text, index)) {
      index++
      continue
    }
    if (MARKDOWN_URL_STOP.test(char)) {
      const start = index
      while (index < text.length && MARKDOWN_URL_STOP.test(text[index])) {
        uriStops[index++] = 1
      }
      for (let space = start; space < index; space++) {
        ends[space] = index + 1
      }
      index--
      continue
    }
    if (isInvalidMarkdownUriChar(char)) {
      uriStops[index] = 1
    }
    if (char === '(') {
      if (count === openings.length) {
        first = (first + 1) % openings.length
        count--
      }
      openings[(first + count) % openings.length] = index
      count++
    } else if (char === ')' && count > 0) {
      count--
      const opening = openings[(first + count) % openings.length]
      if (index - opening < MAX_MARKDOWN_TARGET_CHARS) {
        ends[opening] = index + 1
      }
    } else if (char === "'") {
      if (singleQuote >= 0) {
        ends[singleQuote] = index + 1
      }
      singleQuote = index
    } else if (char === '"') {
      if (doubleQuote >= 0) {
        ends[doubleQuote] = index + 1
      }
      doubleQuote = index
    }
  }
  let nextStop = text.length
  for (let index = text.length - 1; index >= 0; index--) {
    if (uriStops[index] === 1) {
      nextStop = index
    }
    uriStops[index] = nextStop
  }
  return { ends, uriStops }
}

function afterMarkdownSpace(text: string, index: number, delimiters: MarkdownDelimiters): number {
  return MARKDOWN_URL_STOP.test(text[index] ?? '') ? delimiters.ends[index] - 1 : index
}

function markdownTitleEnd(
  text: string,
  start: number,
  limit: number,
  delimiters: MarkdownDelimiters
): number | undefined {
  const index = afterMarkdownSpace(text, start, delimiters)
  if (index >= limit) {
    return undefined
  }
  if (text[index] === ')') {
    return index + 1
  }
  const opening = text[index]
  if (opening !== '"' && opening !== "'" && opening !== '(') {
    return undefined
  }
  const closing = delimiters.ends[index] - 1
  if (closing <= index || closing >= limit) {
    return undefined
  }
  const end = afterMarkdownSpace(text, closing + 1, delimiters)
  return end < limit && text[end] === ')' ? end + 1 : undefined
}

function markdownReferenceEnd(
  text: string,
  start: number,
  targetStart: number,
  validation: MarkdownValidation
): MarkdownReference | undefined {
  const limit = Math.min(text.length, targetStart + MAX_MARKDOWN_TARGET_CHARS)
  for (let index = start; index < limit; index++) {
    const char = text[index]
    if (char === '\\' && isMarkdownEscape(text, index)) {
      index++
      continue
    }
    if (MARKDOWN_URL_STOP.test(char)) {
      const delimiters = (validation.delimiters ??= indexMarkdownDelimiters(text))
      const end = markdownTitleEnd(text, index, limit, delimiters)
      return end === undefined ? undefined : { end, titleStart: index }
    }
    if (isInvalidMarkdownUriChar(char)) {
      return undefined
    }
    if (char === '(') {
      const delimiters = (validation.delimiters ??= indexMarkdownDelimiters(text))
      const stop = delimiters.uriStops[index] ?? text.length
      const closing = delimiters.ends[index] - 1
      if (closing <= index || closing >= limit || closing >= stop) {
        return undefined
      }
      index = closing
    } else if (char === ')') {
      return { end: index + 1 }
    }
  }
  return undefined
}

function urlRunEnd(text: string, start: number): number {
  for (let index = start; index < text.length; index++) {
    if (URL_STOP.test(text[index])) {
      return index
    }
  }
  return text.length
}

// Chinese and Japanese put no space after a URL. Curly quotes, dashes and ellipses occur in other languages' URLs, so they count only before such text.
function endsUrlInProse(text: string, index: number): boolean {
  const char = text[index]
  return (
    char > '\x7f' &&
    isProseUrlTerminator(char) &&
    (char >= '\u3000' || STARTS_CJK_WORD.test(text.slice(index + 1, index + 3)))
  )
}

// A link's destination stays whole, also when the link is glued to another URL.
function remoteUrlEnd(
  text: string,
  start: number,
  runEnd: number,
  validation: MarkdownValidation
): number {
  for (let index = start; index < runEnd; index++) {
    if (endsUrlInProse(text, index)) {
      return index
    }
    if (text.startsWith('](', index)) {
      const link = markdownReferenceEnd(text, index + 2, index + 2, validation)
      index = link ? link.end - 1 : index
    }
  }
  return runEnd
}

function hasReferenceBetween(text: string, start: number, end: number): boolean {
  const scan = new RegExp(REFERENCE)
  scan.lastIndex = start
  const next = scan.exec(text)
  return next !== null && next.index < end
}

// Read as one quoted path, two would show the last one's account name.
function holdsTwoReferences(text: string): boolean {
  const first = text.search(REFERENCE)
  return first >= 0 && hasReferenceBetween(text, first + 1, text.length)
}

function escapedAt(text: string, index: number): boolean {
  let backslashes = 0
  while (index > 0 && text[--index] === '\\') {
    backslashes++
  }
  return backslashes % 2 !== 0
}

// Sentence punctuation and closing parens the path never opened belong to the surrounding prose.
function bareTargetEnd(path: string): number {
  let unopened = 0
  for (const char of path) {
    unopened += char === ')' ? 1 : char === '(' ? -1 : 0
  }
  let end = path.length
  for (; end > 0; end--) {
    if (path[end - 1] === ')' && unopened > 0) {
      unopened--
    } else if (!TRAILING_PUNCTUATION.test(path[end - 1])) {
      break
    }
  }
  return end
}

function barePathName(path: string): string {
  const end = bareTargetEnd(path)
  return nameOf(path.slice(0, end)) + path.slice(end)
}

/** Shortens a bare match, keeping prose that runs on after its path unless that would show an account name. */
function bareText(whole: string, delimited: boolean): string {
  const pattern = delimited ? DELIMITED_PATH_BEFORE_PROSE : PATH_BEFORE_PROSE
  const path =
    whole.length <= MAX_SPLIT_CHARS && CJK_TEXT.test(whole) ? pattern.exec(whole)?.[0] : undefined
  if (path !== undefined) {
    const split = barePathName(path) + redactLocalPaths(whole.slice(path.length), delimited)
    const showsSpacedAccount = [...whole.matchAll(SPACED_ACCOUNT)].some(([, account = '']) =>
      account.match(WORDS)?.some((word) => split.includes(word))
    )
    if (!STILL_PRIVATE.test(split) && !showsSpacedAccount) {
      return split
    }
  }
  return barePathName(whole)
}

// Read a label as it sits before its `]`, so a trailing escape of that bracket survives.
const redactLabel = (label: string): string => redactLocalPaths(`${label}]`).slice(0, -1)

function localReferenceText(
  whole: string,
  groups: Record<string, string | undefined>,
  delimited: boolean
): string {
  if (groups.image !== undefined) {
    const target = targetOf(groups.image)
    const alt = groups.alt ?? ''
    return isLocal(target)
      ? redactLocalPaths(alt).trim() || nameOf(target)
      : `![${redactLabel(alt)}](${redactLocalPaths(groups.image)})`
  }
  if (groups.link !== undefined) {
    const target = targetOf(groups.link)
    const label = groups.label ?? ''
    return isLocal(target)
      ? redactLocalPaths(label).trim() || nameOf(target)
      : `[${redactLabel(label)}](${redactLocalPaths(groups.link)})`
  }
  if (groups.slack !== undefined) {
    const target = groups.slack.trim()
    const label = groups.slackLabel === undefined ? undefined : redactLocalPaths(groups.slackLabel)
    if (isLocal(target)) {
      return label?.trim() || nameOf(target)
    }
    return label === undefined ? whole : `<${groups.slack}|${label}>`
  }
  if (groups.bare !== undefined) {
    return bareText(whole, delimited)
  }
  return whole
}

/** Recognized local targets become names or labels; excluded and relative targets stay as written. */
export function redactLocalPaths(text: string, insideDelimiters = false): string {
  if (!text) {
    return text
  }
  const scan = new RegExp(REFERENCE)
  const parts: string[] = []
  let copied = 0
  const validation: MarkdownValidation = {}
  // Where the unbroken text around the last URL ends.
  let runEnd = 0
  const skipRemoteUrl = (urlStart: number): void => {
    const start = scan.lastIndex
    if (start > runEnd) {
      runEnd = urlRunEnd(text, start)
    }
    const link = text.slice(0, urlStart).trimEnd().endsWith('](')
      ? markdownReferenceEnd(text, start, urlStart, validation)
      : undefined
    scan.lastIndex = remoteUrlEnd(text, Math.min(link?.end ?? start, runEnd), runEnd, validation)
  }
  let gluedScan: RegExp | undefined
  // A path glued to a URL stops at the next URL, so that no text is read again for every URL.
  const nextMatch = (): RegExpExecArray | null => {
    if (scan.lastIndex < runEnd) {
      gluedScan ??= new RegExp(REFERENCE_BEFORE_URL)
      gluedScan.lastIndex = scan.lastIndex
      const glued = gluedScan.exec(text)
      if (!glued || glued.index < runEnd) {
        scan.lastIndex = gluedScan.lastIndex
        return glued
      }
      scan.lastIndex = glued.index
    }
    return scan.exec(text)
  }
  for (let match = nextMatch(); match; match = nextMatch()) {
    const groups = match.groups ?? {}
    const label = groups.markdownLabel ?? ''
    const labelStart = match.index + (match[0].startsWith('!') ? 2 : 1)
    const reference =
      groups.markdown === undefined ||
      escapedAt(text, labelStart - 1) ||
      escapedAt(label, label.length)
        ? undefined
        : markdownReferenceEnd(
            text,
            scan.lastIndex,
            scan.lastIndex - (groups.markdownScheme?.length ?? 0),
            validation
          )
    const matchEnd = reference?.end ?? scan.lastIndex
    // A match glued to a URL may not run on over a path that is redacted on its own: that can show its account name.
    if (
      match.index < runEnd &&
      matchEnd > runEnd &&
      ((groups.markdown !== undefined && scan.lastIndex > runEnd) ||
        hasReferenceBetween(text, runEnd, matchEnd))
    ) {
      const stop = reference ? Math.min(runEnd, labelStart + label.length) : runEnd
      const glued = text.slice(match.index, stop)
      const delimited =
        (insideDelimiters || DELIMITER.test(text[stop] ?? '')) && !holdsTwoReferences(glued)
      parts.push(text.slice(copied, match.index), redactLocalPaths(glued, delimited))
      copied = stop
      scan.lastIndex = runEnd
      continue
    }
    if (groups.markdown !== undefined) {
      const replacement = redactLabel(label)
      if (replacement !== label) {
        parts.push(text.slice(copied, labelStart), replacement)
        copied = labelStart + label.length
      }
      if (reference?.titleStart !== undefined) {
        const title = text.slice(reference.titleStart, reference.end)
        const redactedTitle = redactLocalPaths(title)
        if (title !== redactedTitle) {
          parts.push(text.slice(copied, reference.titleStart), redactedTitle)
          copied = reference.end
        }
      }
      if (reference) {
        scan.lastIndex = reference.end
      } else {
        skipRemoteUrl(match.index)
      }
      continue
    }
    if (groups.remote !== undefined) {
      skipRemoteUrl(match.index)
      continue
    }
    let end = scan.lastIndex
    if (groups.bare !== undefined && text[end - 1] === '\\' && isMarkdownEscape(text, end - 1)) {
      while (text[end - 1] === '\\') {
        end--
      }
    }
    const whole = text.slice(match.index, end)
    const delimited =
      insideDelimiters ||
      DELIMITER.test(text[match.index - 1] ?? '') ||
      DELIMITER.test(text[end] ?? '')
    const replacement = localReferenceText(whole, groups, delimited)
    if (replacement !== whole) {
      parts.push(text.slice(copied, match.index), replacement)
      copied = end
    }
  }
  return copied === 0 ? text : parts.join('') + text.slice(copied)
}
