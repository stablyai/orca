// Slack readers cannot open private host paths; reduce recognized targets without file I/O.
import { findCodeRanges, type CodeRange } from './markdown-code-ranges'
import {
  escapedAt,
  isMarkdownEscape,
  markdownReferenceEnd,
  remoteUrlEnd,
  type MarkdownValidation
} from './markdown-reference-bounds'
import {
  decodedPathOf,
  displayPathOf,
  FILE_URL_PREFIX,
  formatLocalReference,
  WSL_FILE_URL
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
const HOME_PREFIX = new RegExp(String.raw`^${HOME}(?=[\\/]|$)`)
const TRAILING_PUNCTUATION = /[.,;:!?]+$/

function targetOf(raw: string): string {
  const trimmed = raw.trim().replace(/\s+(?:"[^"]*"|'[^']*'|\([^)]*\))$/, '')
  return trimmed.startsWith('<') && trimmed.endsWith('>') ? trimmed.slice(1, -1) : trimmed
}

/** A local path's file name; the home folder itself is `~`. Never empty. */
function nameOf(path: string): string {
  const local = FILE_URL_PREFIX.test(path) ? displayPathOf(path) : path
  const decoded = FILE_URL_PREFIX.test(path) ? decodedPathOf(path) : path
  const home = HOME_PREFIX.exec(decoded)?.[0]
  if (home !== undefined && /^[\\/]*$/.test(decoded.slice(home.length))) {
    return '~'
  }
  return local.split(/[\\/]+/).findLast(Boolean) ?? '~'
}

const isLocal = (target: string): boolean =>
  STARTS_LOCAL.test(target) ||
  WSL_FILE_URL.test(target) ||
  (FILE_URL_PREFIX.test(target) && STARTS_LOCAL.test(decodedPathOf(target)))

// Read a label as it sits before its `]`, so a trailing escape of that bracket survives.
const redactLabel = (label: string): string => redactLocalPaths(`${label}]`).slice(0, -1)

function localReferenceText(
  whole: string,
  groups: Record<string, string | undefined>,
  options: { preserveLocalPaths: boolean; inCode: boolean; escaped: boolean }
): string {
  const { preserveLocalPaths, inCode, escaped } = options
  const mdTarget = groups.image ?? groups.link
  if (mdTarget !== undefined) {
    const isImage = groups.image !== undefined
    const target = targetOf(mdTarget)
    const text = (isImage ? groups.alt : groups.label) ?? ''
    const local = isLocal(target)
    const fileUrl = FILE_URL_PREFIX.test(target)
    if (preserveLocalPaths) {
      return (local || fileUrl) && !inCode && !escaped ? formatLocalReference(target, text) : whole
    }
    if (local) {
      return redactLocalPaths(text).trim() || nameOf(target)
    }
    if (fileUrl && !inCode && !escaped) {
      return formatLocalReference(target, redactLocalPaths(text), redactLocalPaths)
    }
    return `${isImage ? '!' : ''}[${redactLabel(text)}](${redactLocalPaths(mdTarget)})`
  }
  if (groups.slack !== undefined) {
    const target = groups.slack.trim()
    const local = isLocal(target)
    const fileUrl = FILE_URL_PREFIX.test(target)
    if (preserveLocalPaths) {
      return (local || fileUrl) && !inCode ? formatLocalReference(target, groups.slackLabel) : whole
    }
    const label = groups.slackLabel === undefined ? undefined : redactLocalPaths(groups.slackLabel)
    if (local) {
      return label?.trim() || nameOf(target)
    }
    if (fileUrl && !inCode) {
      return formatLocalReference(target, label, redactLocalPaths)
    }
    return label === undefined ? whole : `<${groups.slack}|${label}>`
  }
  if (groups.bareFile !== undefined) {
    const trailing = TRAILING_PUNCTUATION.exec(whole)?.[0] ?? ''
    const url = whole.slice(0, whole.length - trailing.length)
    if (preserveLocalPaths) {
      return inCode ? whole : displayPathOf(url) + trailing
    }
    return isLocal(url) ? nameOf(url) + trailing : whole
  }
  if (groups.bare !== undefined) {
    if (preserveLocalPaths) {
      return whole
    }
    const trailing = TRAILING_PUNCTUATION.exec(whole)?.[0] ?? ''
    return nameOf(whole.slice(0, whole.length - trailing.length)) + trailing
  }
  return whole
}

function transformSlackLocalPaths(text: string, preserveLocalPaths: boolean): string {
  if (!text) {
    return text
  }
  const scan = new RegExp(REFERENCE)
  const parts: string[] = []
  let copied = 0
  const validation: MarkdownValidation = {}
  let codeRanges: CodeRange[] | undefined
  let codeCursor = 0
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
      if (!preserveLocalPaths) {
        const replacement = redactLabel(label)
        if (replacement !== label) {
          parts.push(text.slice(copied, labelStart), replacement)
          copied = labelStart + label.length
        }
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
      if (!preserveLocalPaths && reference?.titleStart !== undefined) {
        const title = text.slice(reference.titleStart, reference.end)
        const redactedTitle = redactLocalPaths(title)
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
    let end = scan.lastIndex
    if (
      !preserveLocalPaths &&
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
      preserveLocalPaths ||
      groups.image !== undefined ||
      groups.link !== undefined ||
      groups.slack !== undefined ||
      groups.bareFile !== undefined
    const replacement = localReferenceText(whole, groups, {
      preserveLocalPaths,
      inCode: needsCodeCheck ? isInCode(match.index) : false,
      escaped: escapedAt(text, match.index)
    })
    if (replacement !== whole) {
      parts.push(text.slice(copied, match.index), replacement)
      copied = end
    }
  }
  return copied === 0 ? text : parts.join('') + text.slice(copied)
}

/** Recognized local targets become names or labels; non-private `file://` links render as readable paths. */
export function redactLocalPaths(text: string): string {
  return transformSlackLocalPaths(text, false)
}

/** For the host owner's own Slack DM: keeps local paths whole and renders `file://` and local links as readable paths. */
export function formatOwnerSlackLocalPaths(text: string): string {
  return transformSlackLocalPaths(text, true)
}
