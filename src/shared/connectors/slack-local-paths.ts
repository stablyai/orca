// Slack readers cannot open private host paths: fold home folders to `~` and reduce other recognized targets, without file I/O.

import { findCodeRanges, type CodeRange } from './markdown-code-ranges'
import {
  escapedAt,
  isMarkdownEscape,
  isPathContinuation,
  markdownReferenceEnd,
  remoteUrlEnd,
  targetOf,
  urlRunEnd,
  type MarkdownValidation
} from './markdown-reference-bounds'
import {
  escapeCodeBackticks,
  escapeDisplayLineBreaks,
  FILE_URL_PREFIX,
  formatLocalReference,
  mapFileUrlSuffix,
  splitFileUrlParts
} from './slack-file-link-format'
import {
  CJK_TEXT,
  DELIMITED_PATH_BEFORE_PROSE,
  NESTED_ACCOUNT,
  NEXT_GLUED_TARGET,
  PATH_BEFORE_PROSE,
  REFERENCE,
  REFERENCE_BEFORE_URL,
  SPACE_BEFORE_ROOT,
  SPACED_ACCOUNT,
  STARTS_LOCAL,
  STILL_PRIVATE,
  WHOLE_HOME_PREFIX
} from './slack-local-path-patterns'

const TRAILING_PUNCTUATION = /[.,;:!?]/
const MAX_SPLIT_CHARS = 1024
const WORDS = /[\p{sc=Latin}\p{N}]+|[^\P{L}\p{sc=Latin}]+/gu
const DELIMITER = /["'\x60]/

// `/home` on its own names nobody's folder, and is a page of many web apps. After its `/`, even `#x` can be a folder.
const HOME_PAGE =
  /^\/home(?:\/?|[?#][^\\/]*|[\uff0c\u3002\u3001\uff1b\uff1a\uff01\uff1f\uff09\u201d\u2019\u00bb\u300d\u300f\u3011\u300b][^\\/]*)$/

const keepSpacesBeforeRoot = (path: string): string =>
  path.replace(SPACE_BEFORE_ROOT, (spaces) => spaces.replace(/ /g, '%20').replace(/\t/g, '%09'))

/** A local path's file name; the home folder itself is `~`. Never empty. */
function nameOf(path: string, inCode: boolean): string {
  if (HOME_PAGE.test(path)) {
    return path
  }
  const isFileUrl = FILE_URL_PREFIX.test(path)
  const decoded = isFileUrl ? splitFileUrlParts(path).path : path
  const home = WHOLE_HOME_PREFIX.exec(decoded)?.[0]
  if (home !== undefined && /^[\\/]*$/.test(decoded.slice(home.length))) {
    return '~'
  }
  const name = decoded.split(/[\\/]+/).findLast(Boolean) ?? '~'
  if (!isFileUrl) {
    return name
  }
  const shown = escapeDisplayLineBreaks(name)
  return inCode ? escapeCodeBackticks(shown) : shown
}

/** A path with its home folder folded to `~`; null outside a home folder, or if the rest names another account. */
function foldHomePath(target: string, inCode: boolean): string | null {
  const isFileUrl = FILE_URL_PREFIX.test(target)
  const { path, suffix } = isFileUrl ? splitFileUrlParts(target) : { path: target, suffix: '' }
  const home = WHOLE_HOME_PREFIX.exec(path)?.[0]
  if (home === undefined || NESTED_ACCOUNT.test(path.slice(home.length))) {
    return null
  }
  const rest = path.slice(home.length)
  const folded = (/^[\\/]*$/.test(rest) ? '~' : `~${rest}`) + redactFileUrlSuffix(suffix, inCode)
  if (!isFileUrl) {
    return NEXT_GLUED_TARGET.test(path) ? null : folded
  }
  const shown = keepSpacesBeforeRoot(escapeDisplayLineBreaks(folded))
  return inCode ? escapeCodeBackticks(shown) : shown
}

function redactFileUrlSuffix(suffix: string, inCode: boolean): string {
  return mapFileUrlSuffix(suffix, (decoded, raw) => {
    const hasEncodedSpace = /%(?:20|09)/i.test(raw) && !/\s/.test(raw)
    return redactText((hasEncodedSpace ? foldHomePath(decoded, inCode) : null) ?? decoded, inCode)
  })
}

/** A `file://` target outside every private root, as a path Slack can show. */
function displayFileUrl(target: string): string {
  const { path, suffix } = splitFileUrlParts(target)
  return keepSpacesBeforeRoot(escapeDisplayLineBreaks(path + redactFileUrlSuffix(suffix, false)))
}

function isLocal(target: string): boolean {
  if (STARTS_LOCAL.test(target)) {
    return true
  }
  if (!FILE_URL_PREFIX.test(target)) {
    return false
  }
  // A path that still starts with `//` names another host's share.
  const { path } = splitFileUrlParts(target)
  return path.startsWith('//') || STARTS_LOCAL.test(path)
}

function hasReferenceBetween(text: string, start: number, end: number): boolean {
  const scan = new RegExp(REFERENCE)
  scan.lastIndex = start
  const next = scan.exec(text)
  return next !== null && next.index < end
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

function barePathText(path: string, inCode: boolean, canFold = true): string {
  const end = bareTargetEnd(path)
  const target = path.slice(0, end)
  return (
    ((canFold ? foldHomePath(target, inCode) : null) ?? nameOf(target, inCode)) + path.slice(end)
  )
}

/** A bare match without Chinese or Japanese text, which can hold several targets such as `/Users/ada/a:/Users/bob/b`. */
function bareTargetsText(whole: string, inCode: boolean): string {
  const targets = WHOLE_HOME_PREFIX.test(whole) ? whole.split(NEXT_GLUED_TARGET) : [whole]
  return targets
    .map((target, index) => {
      const glue = index < targets.length - 1 ? (/[,;:=&?#@+!]+$/.exec(target)?.[0] ?? '') : ''
      return barePathText(target.slice(0, target.length - glue.length), inCode) + glue
    })
    .join('')
}

/** Shortens a bare match, keeping prose that runs on after its path unless that would show an account name. */
function bareText(whole: string, delimited: boolean, inCode: boolean): string {
  if (!CJK_TEXT.test(whole)) {
    return bareTargetsText(whole, inCode)
  }
  const pattern = delimited ? DELIMITED_PATH_BEFORE_PROSE : PATH_BEFORE_PROSE
  const path = whole.length <= MAX_SPLIT_CHARS ? pattern.exec(whole)?.[0] : undefined
  if (path !== undefined) {
    const split =
      bareTargetsText(path, inCode) + redactText(whole.slice(path.length), inCode, delimited)
    const showsSpacedAccount = [...whole.matchAll(SPACED_ACCOUNT)].some(([, account = '']) =>
      account.match(WORDS)?.some((word) => split.includes(word))
    )
    // A folded `~/` is no longer private.
    if (!STILL_PRIVATE.test(split.replace(/~(?=[\\/])/g, 'x')) && !showsSpacedAccount) {
      return split
    }
  }
  return barePathText(whole, inCode, false)
}

// Read a label as it sits before its `]`, so a trailing escape of that bracket survives.
const redactLabel = (label: string, inCode: boolean): string =>
  redactText(`${label}]`, inCode).slice(0, -1)

/** The text for a link or image to a local or `file://` target; null when the target stays a link. */
function localTargetText(
  target: string,
  label: string | undefined,
  inCode: boolean
): string | null {
  const home = foldHomePath(target, inCode)
  if (home !== null) {
    const path = !FILE_URL_PREFIX.test(target) && /\s/.test(home) ? redactText(home, inCode) : home
    return formatLocalReference(path, label, { rawTarget: target, wrapCode: !inCode })
  }
  if (isLocal(target)) {
    return label?.trim() || nameOf(target, inCode)
  }
  return FILE_URL_PREFIX.test(target) && !inCode
    ? formatLocalReference(displayFileUrl(target), label, { rawTarget: target })
    : null
}

function localReferenceText(
  whole: string,
  groups: Record<string, string | undefined>,
  context: { inCode: boolean; escaped: boolean; delimited: boolean }
): string {
  const { inCode, escaped, delimited } = context
  const destination = groups.image ?? groups.link
  if (destination !== undefined) {
    const label = groups.alt ?? groups.label ?? ''
    const local = escaped
      ? null
      : localTargetText(targetOf(destination), redactText(label, inCode), inCode)
    const mark = groups.image === undefined ? '' : '!'
    return local ?? `${mark}[${redactLabel(label, inCode)}](${redactText(destination, inCode)})`
  }
  if (groups.slack !== undefined) {
    const label =
      groups.slackLabel === undefined ? undefined : redactText(groups.slackLabel, inCode)
    return (
      localTargetText(groups.slack.trim(), label, inCode) ??
      (label === undefined ? whole : `<${groups.slack}|${label}>`)
    )
  }
  return bareText(whole, delimited, inCode)
}

function createCodeRangeChecker(text: string, parentInCode: boolean): (index: number) => boolean {
  if (parentInCode) {
    return () => true
  }
  let codeRanges: CodeRange[] | undefined
  let codeCursor = 0
  return (index: number): boolean => {
    codeRanges ??= findCodeRanges(text)
    while (codeCursor < codeRanges.length && index >= codeRanges[codeCursor]![1]) {
      codeCursor++
    }
    return codeCursor < codeRanges.length && index >= codeRanges[codeCursor]![0]
  }
}

function trimTrailingMarkdownEscapes(text: string, end: number): number {
  if (text[end - 1] !== '\\' || !isMarkdownEscape(text, end - 1)) {
    return end
  }
  let trimmed = end
  while (text[trimmed - 1] === '\\') {
    trimmed--
  }
  return trimmed
}

function isDelimitedAt(
  text: string,
  start: number,
  end: number,
  insideDelimiters: boolean
): boolean {
  return (
    insideDelimiters || DELIMITER.test(text[start - 1] ?? '') || DELIMITER.test(text[end] ?? '')
  )
}

function redactText(text: string, parentInCode: boolean, insideDelimiters = false): string {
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
  const isInCode = createCodeRangeChecker(text, parentInCode)
  let reducedEnd = 0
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
      parts.push(
        text.slice(copied, match.index),
        redactText(text.slice(match.index, stop), isInCode(match.index))
      )
      copied = stop
      scan.lastIndex = runEnd
      continue
    }
    if (groups.markdown !== undefined) {
      const inCode = isInCode(match.index)
      const replacement = redactLabel(label, inCode)
      if (replacement !== label) {
        parts.push(text.slice(copied, labelStart), replacement)
        copied = labelStart + label.length
      }
      if (reference?.titleStart !== undefined) {
        const title = text.slice(reference.titleStart, reference.end)
        const redactedTitle = redactText(title, inCode)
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
    const isBare = groups.bare !== undefined || groups.bareFile !== undefined
    if (groups.bareFile !== undefined && !isLocal(match[0])) {
      // A path in its query can still be private.
      scan.lastIndex = match.index + 'file:'.length
      continue
    }
    const isHome = isBare && WHOLE_HOME_PREFIX.test(match[0])
    if (isBare && !isHome && isPathContinuation(text, match.index, reducedEnd)) {
      continue
    }
    const end = isBare ? trimTrailingMarkdownEscapes(text, scan.lastIndex) : scan.lastIndex
    const whole = text.slice(match.index, end)
    const delimited = isDelimitedAt(text, match.index, end, insideDelimiters)
    const replacement = localReferenceText(whole, groups, {
      inCode: isInCode(match.index),
      escaped: escapedAt(text, match.index),
      delimited
    })
    if (isBare && !isHome) {
      reducedEnd = end
    }
    if (replacement !== whole) {
      parts.push(text.slice(copied, match.index), replacement)
      copied = end
    }
  }
  return copied === 0 ? text : parts.join('') + text.slice(copied)
}

/** Home folders become `~` and other recognized local targets names or labels; excluded and relative targets stay as written. */
export const redactLocalPaths = (text: string): string => redactText(text, false)
