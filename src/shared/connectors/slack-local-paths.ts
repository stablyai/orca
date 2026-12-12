// Fold user home prefixes to `~/` so Slack keeps copyable paths without exposing OS usernames,
// and reduce non-home private/temp paths to basenames or labels without file I/O.
import { findCodeRanges, type CodeRange } from './markdown-code-ranges'
import {
  escapedAt,
  isMarkdownEscape,
  isPathContinuation,
  markdownReferenceEnd,
  remoteUrlEnd,
  targetOf,
  type MarkdownValidation
} from './markdown-reference-bounds'
import {
  escapeCodeBackticks,
  escapeDisplayLineBreaks,
  FILE_URL_PREFIX,
  formatLocalReference,
  mapFileUrlSuffix,
  splitFileUrlParts,
  WSL_DECODED_PATH
} from './slack-file-link-format'

const SEGMENT = String.raw`[^\s\\/()<>\[\]{}\x60"'|*]+`
// A root ends at a separator, the end, a non-word character, or a sentence's full stop.
const END = String.raw`(?=[\\/]|$|[^\p{L}\p{N}_.-]|\.(?![\p{L}\p{N}_-]))`
const HOME = String.raw`(?:~|\$HOME|\/root|\/(?:Users|home)\/${SEGMENT}|\/mnt\/[A-Za-z]\/Users\/${SEGMENT}|[A-Za-z]:[\\/]Users[\\/]${SEGMENT})`
const FILE_SCHEME = String.raw`[fF][iI][lL][eE]:`
const FILE_AUTHORITY = String.raw`(?:[lL][oO][cC][aA][lL][hH][oO][sS][tT](?=\/))?`
const ROOT = String.raw`(?:${FILE_SCHEME}\/\/${FILE_AUTHORITY}(?:\/(?=[A-Za-z]:))?)?(?:${HOME}|\/(?:Users|home|tmp|private|var\/folders|var\/tmp)|\/mnt\/[A-Za-z]\/Users|[A-Za-z]:[\\/]Users)${END}`
const PATH_CHARS = String.raw`[^\s()<>\[\]{}\x60"'|*]{0,4096}`
// CommonMark-style: one level of balanced brackets in a label, parentheses in a destination.
const LABEL = String.raw`(?:[^[\]\n]|\[[^[\]\n]{0,1000}\]){0,1000}`
const DESTINATION = String.raw`(?:[^()\n]|\([^()\n]{0,4096}\)){0,4096}`
// Whole references first; remote URL targets are skipped before looking for another reference.
const REFERENCE = new RegExp(
  [
    String.raw`(?<markdown>!?\[(?<markdownLabel>${LABEL})\]\(\s{0,4096}(?<markdownScheme>(?!${FILE_SCHEME})[A-Za-z][A-Za-z0-9+.-]{0,31}:\/\/))`,
    String.raw`!\[(?<alt>${LABEL})\]\((?<image>${DESTINATION})(?<!\\)\)`,
    String.raw`\[(?<label>${LABEL})\]\((?<link>${DESTINATION})(?<!\\)\)`,
    String.raw`<(?<slack>[^<>|\n]{1,4096})(?:\|(?<slackLabel>[^<>\n]{0,1000}))?>`,
    String.raw`(?<remote>(?<![\w.+-])(?!${FILE_SCHEME})[A-Za-z][A-Za-z0-9+.-]{0,31}:\/\/)`,
    String.raw`(?<bareFile>(?<![\w.+-])${FILE_SCHEME}\/\/${PATH_CHARS})`,
    String.raw`(?<bare>(?<![\w./:~$%-])${ROOT}${PATH_CHARS})`
  ].join('|'),
  'gu'
)
const STARTS_LOCAL = new RegExp(String.raw`^${ROOT}`, 'u')
const HOME_PREFIX = new RegExp(String.raw`^${HOME}${END}`, 'u')
const DECODED_SEGMENT = String.raw`[^\\/]+`
const DECODED_HOME = String.raw`(?:~|\$HOME|\/root|\/(?:Users|home)\/${DECODED_SEGMENT}|\/mnt\/[A-Za-z]\/Users\/${DECODED_SEGMENT}|[A-Za-z]:[\\/]Users[\\/]${DECODED_SEGMENT})`
const DECODED_HOME_PREFIX = new RegExp(String.raw`^${DECODED_HOME}(?=[\\/]|$)`, 'u')
// Raw link targets allow internal spaces in profile names (e.g. "Ada Lovelace") without swallowing a trailing space before another path.
const LINK_SEGMENT = String.raw`[^\\/\s](?:[^\\/]*[^\\/\s])?`
const LINK_HOME = String.raw`(?:~|\$HOME|\/root|\/(?:Users|home)\/${LINK_SEGMENT}|\/mnt\/[A-Za-z]\/Users\/${LINK_SEGMENT}|[A-Za-z]:[\\/]Users[\\/]${LINK_SEGMENT})`
const LINK_HOME_PREFIX = new RegExp(String.raw`^${LINK_HOME}(?=[\\/]|$)`, 'u')
const WSL_HOME_PREFIX =
  /^\/\/wsl(?:\$|\.localhost)[\\/][^\\/]+[\\/](?:home[\\/][^\\/]+|root|mnt[\\/][A-Za-z][\\/]Users[\\/][^\\/]+)(?=[\\/]|$)/i
const ROOT_AFTER_SPACE = new RegExp(
  String.raw`([ \t]+)(?=(?:\([^()\r\n]{0,256}\))?(?:${ROOT}|${FILE_SCHEME}\/\/))`,
  'gu'
)
const TRAILING_PUNCTUATION = /[.,;:!?]+$/

function encodeWhitespaceBeforeRoot(path: string): string {
  return path.replace(ROOT_AFTER_SPACE, (spaces) =>
    spaces.replace(/ /g, '%20').replace(/\t/g, '%09')
  )
}

function homePrefixOf(decoded: string, mode: 'bare' | 'link' | 'fileUrl'): string | undefined {
  if (mode === 'fileUrl') {
    return DECODED_HOME_PREFIX.exec(decoded)?.[0] ?? WSL_HOME_PREFIX.exec(decoded)?.[0]
  }
  if (mode === 'link') {
    return (
      LINK_HOME_PREFIX.exec(decoded)?.[0] ??
      HOME_PREFIX.exec(decoded)?.[0] ??
      WSL_HOME_PREFIX.exec(decoded)?.[0]
    )
  }
  return HOME_PREFIX.exec(decoded)?.[0] ?? WSL_HOME_PREFIX.exec(decoded)?.[0]
}

function displayFileUrl(target: string): string {
  const { path, suffix } = splitFileUrlParts(target)
  return encodeWhitespaceBeforeRoot(
    escapeDisplayLineBreaks(path + redactFileUrlSuffix(suffix, false))
  )
}

function redactFileUrlSuffix(suffix: string, inCode: boolean): string {
  return mapFileUrlSuffix(suffix, (decoded, raw) => {
    const home =
      /%(?:20|09)/i.test(raw) && !/\s/.test(raw) ? homePrefixOf(decoded, 'fileUrl') : undefined
    const path =
      home && /[ \t]/.test(home) ? foldHomePath(decoded, { allowSpacedProfile: true }) : null
    return redactText(path ?? decoded, inCode)
  })
}

/** Folds a user home directory prefix to `~` (e.g. `/Users/ada/a.conf` -> `~/a.conf`); null if not under home. */
function foldHomePath(
  target: string,
  options?: { allowSpacedProfile?: boolean; inCode?: boolean }
): string | null {
  const isFileUrl = FILE_URL_PREFIX.test(target)
  const { path: decoded, suffix } = isFileUrl
    ? splitFileUrlParts(target)
    : { path: target, suffix: '' }
  const mode = isFileUrl ? 'fileUrl' : options?.allowSpacedProfile ? 'link' : 'bare'
  const home = homePrefixOf(decoded, mode)
  if (home === undefined) {
    return null
  }
  const rest = decoded.slice(home.length)
  const safeSuffix = redactFileUrlSuffix(suffix, options?.inCode ?? false)
  const folded = (/^[\\/]*$/.test(rest) ? '~' : `~${rest}`) + safeSuffix
  if (!isFileUrl) {
    return folded
  }
  const escaped = encodeWhitespaceBeforeRoot(escapeDisplayLineBreaks(folded))
  return options?.inCode ? escapeCodeBackticks(escaped) : escaped
}

/** A non-home local path's file name; a bare home folder is `~`. Never empty. */
function nameOf(
  path: string,
  options?: { allowSpacedProfile?: boolean; inCode?: boolean }
): string {
  const isFileUrl = FILE_URL_PREFIX.test(path)
  const decoded = isFileUrl ? splitFileUrlParts(path).path : path
  const local = isFileUrl ? escapeDisplayLineBreaks(decoded) : path
  const mode = isFileUrl ? 'fileUrl' : options?.allowSpacedProfile ? 'link' : 'bare'
  const home = homePrefixOf(decoded, mode)
  if (home !== undefined && /^[\\/]*$/.test(decoded.slice(home.length))) {
    return '~'
  }
  const name = local.split(/[\\/]+/).findLast(Boolean) ?? '~'
  return isFileUrl && options?.inCode ? escapeCodeBackticks(name) : name
}

function isLocal(target: string): boolean {
  if (STARTS_LOCAL.test(target)) {
    return true
  }
  if (!FILE_URL_PREFIX.test(target)) {
    return false
  }
  const decoded = splitFileUrlParts(target).path
  return STARTS_LOCAL.test(decoded) || WSL_DECODED_PATH.test(decoded)
}

// Read a label as it sits before its `]`, so a trailing escape of that bracket survives.
const redactLabel = (label: string, inCode = false): string =>
  redactText(`${label}]`, inCode).slice(0, -1)

function localReferenceText(
  whole: string,
  groups: Record<string, string | undefined>,
  options: { inCode: boolean; escaped: boolean; onReduced?: () => void }
): string {
  const { inCode, escaped } = options
  const mdTarget = groups.image ?? groups.link
  if (mdTarget !== undefined) {
    const isImage = groups.image !== undefined
    const target = targetOf(mdTarget)
    const text = (isImage ? groups.alt : groups.label) ?? ''
    if (escaped) {
      return `${isImage ? '!' : ''}[${redactLabel(text, inCode)}](${redactText(mdTarget, inCode)})`
    }
    const isFileUrl = FILE_URL_PREFIX.test(target)
    const home = foldHomePath(target, { allowSpacedProfile: true, inCode })
    if (home !== null) {
      const safePath = !isFileUrl && /\s/.test(home) ? redactText(home, inCode) : home
      return formatLocalReference(safePath, redactText(text, inCode), {
        rawTarget: target,
        wrapCode: !inCode
      })
    }
    if (isLocal(target)) {
      return redactText(text, inCode).trim() || nameOf(target, { allowSpacedProfile: true, inCode })
    }
    if (isFileUrl && !inCode) {
      return formatLocalReference(displayFileUrl(target), redactText(text, false), {
        rawTarget: target
      })
    }
    return `${isImage ? '!' : ''}[${redactLabel(text, inCode)}](${redactText(mdTarget, inCode)})`
  }
  if (groups.slack !== undefined) {
    const target = groups.slack.trim()
    const label =
      groups.slackLabel === undefined ? undefined : redactText(groups.slackLabel, inCode)
    const isFileUrl = FILE_URL_PREFIX.test(target)
    const home = foldHomePath(target, { allowSpacedProfile: true, inCode })
    if (home !== null) {
      const safePath = !isFileUrl && /\s/.test(home) ? redactText(home, inCode) : home
      return formatLocalReference(safePath, label, { rawTarget: target, wrapCode: !inCode })
    }
    if (isLocal(target)) {
      return label?.trim() || nameOf(target, { allowSpacedProfile: true, inCode })
    }
    if (isFileUrl && !inCode) {
      return formatLocalReference(displayFileUrl(target), label, { rawTarget: target })
    }
    return label === undefined ? whole : `<${groups.slack}|${label}>`
  }
  if (groups.bareFile !== undefined) {
    const trailing = TRAILING_PUNCTUATION.exec(whole)?.[0] ?? ''
    const url = whole.slice(0, whole.length - trailing.length)
    const home = foldHomePath(url, { inCode })
    if (home !== null) {
      return home + trailing
    }
    if (isLocal(url)) {
      options.onReduced?.()
      return nameOf(url, { inCode }) + trailing
    }
    return whole
  }
  if (groups.bare !== undefined) {
    const trailing = TRAILING_PUNCTUATION.exec(whole)?.[0] ?? ''
    const path = whole.slice(0, whole.length - trailing.length)
    const home = foldHomePath(path)
    if (home !== null) {
      return home + trailing
    }
    options.onReduced?.()
    return nameOf(path) + trailing
  }
  return whole
}

function redactText(text: string, parentInCode: boolean): string {
  if (!text) {
    return text
  }
  const scan = new RegExp(REFERENCE)
  const parts: string[] = []
  let copied = 0
  const validation: MarkdownValidation = {}
  let codeRanges: CodeRange[] | undefined
  let codeCursor = 0
  let lastReducedEnd = 0
  const isInCode = (pos: number): boolean => {
    codeRanges ??= findCodeRanges(text)
    while (codeCursor < codeRanges.length && pos >= codeRanges[codeCursor]![1]) {
      codeCursor++
    }
    return codeCursor < codeRanges.length && pos >= codeRanges[codeCursor]![0]
  }
  for (let match = scan.exec(text); match; match = scan.exec(text)) {
    const groups = match.groups ?? {}
    if (groups.markdown !== undefined) {
      const label = groups.markdownLabel ?? ''
      const labelStart = match.index + (match[0].startsWith('!') ? 2 : 1)
      const mdInCode = parentInCode || isInCode(match.index)
      const replacement = redactLabel(label, mdInCode)
      if (replacement !== label) {
        parts.push(text.slice(copied, labelStart), replacement)
        copied = labelStart + label.length
      }
      const reference =
        escapedAt(text, labelStart - 1) || escapedAt(label, label.length)
          ? undefined
          : markdownReferenceEnd(
              text,
              scan.lastIndex,
              scan.lastIndex - (groups.markdownScheme?.length ?? 0),
              validation
            )
      if (reference?.titleStart !== undefined) {
        const title = text.slice(reference.titleStart, reference.end)
        const redactedTitle = redactText(title, mdInCode)
        if (title !== redactedTitle) {
          parts.push(text.slice(copied, reference.titleStart), redactedTitle)
          copied = reference.end
        }
      }
      scan.lastIndex = reference?.end ?? remoteUrlEnd(text, scan.lastIndex)
      continue
    }
    if (groups.remote !== undefined) {
      scan.lastIndex = remoteUrlEnd(text, scan.lastIndex)
      continue
    }
    if (groups.bare !== undefined && isPathContinuation(text, match.index, lastReducedEnd)) {
      continue
    }
    let end = scan.lastIndex
    if (
      (groups.bare !== undefined || groups.bareFile !== undefined) &&
      text[end - 1] === '\\' &&
      isMarkdownEscape(text, end - 1)
    ) {
      while (text[end - 1] === '\\') {
        end--
      }
    }
    const whole = text.slice(match.index, end)
    const needsCodeCheck =
      groups.image !== undefined ||
      groups.link !== undefined ||
      groups.slack !== undefined ||
      groups.bareFile !== undefined
    const replacement = localReferenceText(whole, groups, {
      inCode: parentInCode || (needsCodeCheck ? isInCode(match.index) : false),
      escaped: escapedAt(text, match.index),
      onReduced: () => {
        lastReducedEnd = end
      }
    })
    if (replacement !== whole) {
      parts.push(text.slice(copied, match.index), replacement)
      copied = end
    }
  }
  return copied === 0 ? text : parts.join('') + text.slice(copied)
}

/** Folds home prefixes to `~/` (formatting `file://` links for Slack) and redacts non-home temp paths. */
export const redactLocalPaths = (text: string): string => redactText(text, false)
