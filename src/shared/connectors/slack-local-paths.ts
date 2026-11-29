// Slack readers cannot open private host paths; reduce recognized targets without file I/O.
import {
  escapedAt,
  isMarkdownEscape,
  markdownReferenceEnd,
  opensDestination,
  type MarkdownValidation
} from './slack-markdown-references'

const SEGMENT = String.raw`[^\s\\/()<>\[\]{}\x60"'|*]+`
// A root ends at a separator, the end, a non-word character, or a sentence's full stop.
const END = String.raw`(?=[\\/]|$|[^\w.-]|\.(?![\w-]))`
// Windows profile folders may hold spaces; only words that lead on to a separator join the name.
const PROFILE_WORD = String.raw`[^\s\\/()<>\[\]{}\x60"'|*:~]+`
const profile = (end: string): string =>
  String.raw`(?:${SEGMENT}(?: ${PROFILE_WORD}){1,3}${end}|${SEGMENT})`
const home = (end: string): string =>
  String.raw`(?:~|\$HOME|\/root|\/(?:Users|home)\/${SEGMENT}|\/mnt\/[A-Za-z]\/Users\/${profile(end)}|[A-Za-z]:[\\/]Users[\\/]${profile(end)})`
const HOME = home(String.raw`(?=[\\/])`)
const FILE_SCHEME = String.raw`[fF][iI][lL][eE]:`
const ROOT = String.raw`(?:${FILE_SCHEME}\/\/(?:\/(?=[A-Za-z]:))?)?(?:${HOME}|\/(?:Users|home|tmp|private|var\/folders|var\/tmp)|\/mnt\/[A-Za-z]\/Users|[A-Za-z]:[\\/]Users)${END}`
const PATH_CHARS = String.raw`[^\s()<>\[\]{}\x60"'|*]{0,4096}`
// CommonMark-style: one level of balanced brackets in a label, parentheses in a destination.
const LABEL = String.raw`(?:[^[\]\n]|\[[^[\]\n]{0,1000}\]){0,1000}`
// A backslash and the character after it are one unit, so an escaped `)` never closes a target.
const DESTINATION_CHAR = String.raw`(?:\\[^\n]|[^()\n\\])`
const DESTINATION = String.raw`(?:${DESTINATION_CHAR}|\(${DESTINATION_CHAR}{0,4096}\)){0,4096}`
// Whole references first; remote URL targets are skipped before looking for another reference.
const REFERENCE = new RegExp(
  [
    String.raw`(?<markdown>!?\[(?<markdownLabel>${LABEL})\]\(\s{0,4096}(?<markdownScheme>(?!${FILE_SCHEME})[A-Za-z][A-Za-z0-9+.-]{0,31}:\/\/))`,
    String.raw`!\[(?<alt>${LABEL})\]\((?<image>${DESTINATION})\)`,
    String.raw`\[(?<label>${LABEL})\]\((?<link>${DESTINATION})\)`,
    String.raw`<(?<slack>[^<>|\n]{1,4096})(?:\|(?<slackLabel>[^<>\n]{0,1000}))?>`,
    String.raw`(?<remote>(?<![\w.+-])(?!${FILE_SCHEME})[A-Za-z][A-Za-z0-9+.-]{0,31}:\/\/)`,
    String.raw`(?<bare>(?<![\w./:~$%-])${ROOT}${PATH_CHARS})`
  ].join('|'),
  'g'
)
const STARTS_LOCAL = new RegExp(String.raw`^${ROOT}`)
const HOME_PREFIX = new RegExp(String.raw`^${home(String.raw`(?=[\\/]|$)`)}(?=[\\/]|$)`)
const URL_STOP = /[\s<>"'\x60]/
const TRAILING_PUNCTUATION = /[.,;:!?]+$/
// HTML tag markup is not a Slack link; pages keep it byte for byte, so it is not scanned.
const HTML_TAG =
  /^\/?[A-Za-z][\w-]*(?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>\x60]+))?)*\s*\/?$/

function targetOf(raw: string): string {
  const trimmed = raw
    .trim()
    .replace(/\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\))$/, '')
  return trimmed.startsWith('<') && trimmed.endsWith('>') ? trimmed.slice(1, -1) : trimmed
}

/** A local path's file name; the home folder itself is `~`. Never empty. */
function nameOf(path: string): string {
  const local = path.replace(/^file:\/\/(?:\/(?=[A-Za-z]:))?/i, '')
  const home = HOME_PREFIX.exec(local)?.[0]
  if (home !== undefined && /^[\\/]*$/.test(local.slice(home.length))) {
    return '~'
  }
  return local.split(/[\\/]+/).findLast(Boolean) ?? '~'
}

const isLocal = (target: string): boolean => STARTS_LOCAL.test(target)

// Prose URLs stop before `](` so a Markdown destination inside one is still read.
function remoteUrlEnd(text: string, start: number): number {
  for (let index = start; index < text.length; index++) {
    if (URL_STOP.test(text[index]) || (text[index] === ']' && text[index + 1] === '(')) {
      return index
    }
  }
  return text.length
}

// Read a label as it sits before its `]`, so a trailing escape of that bracket survives.
const redactLabel = (label: string): string => redactLocalPaths(`${label}]`).slice(0, -1)

function localReferenceText(whole: string, groups: Record<string, string | undefined>): string {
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
    const kept = HTML_TAG.test(groups.slack) ? groups.slack : redactLocalPaths(groups.slack)
    return label === undefined ? `<${kept}>` : `<${kept}|${label}>`
  }
  if (groups.bare !== undefined) {
    const trailing = TRAILING_PUNCTUATION.exec(whole)?.[0] ?? ''
    return nameOf(whole.slice(0, whole.length - trailing.length)) + trailing
  }
  return whole
}

/** Recognized local targets become names or labels; excluded and relative targets stay as written. */
export function redactLocalPaths(text: string): string {
  if (!text) {
    return text
  }
  const scan = new RegExp(REFERENCE)
  const parts: string[] = []
  let copied = 0
  const validation: MarkdownValidation = {}
  for (let match = scan.exec(text); match; match = scan.exec(text)) {
    const groups = match.groups ?? {}
    const destination =
      groups.remote !== undefined && opensDestination(text, match.index, validation)
        ? match.index
        : undefined
    if (groups.markdown !== undefined || destination !== undefined) {
      let escaped = false
      if (groups.markdown !== undefined) {
        const label = groups.markdownLabel ?? ''
        const labelStart = match.index + (match[0].startsWith('!') ? 2 : 1)
        const replacement = redactLabel(label)
        if (replacement !== label) {
          parts.push(text.slice(copied, labelStart), replacement)
          copied = labelStart + label.length
        }
        escaped = escapedAt(text, labelStart - 1) || escapedAt(label, label.length)
      }
      const reference = escaped
        ? undefined
        : markdownReferenceEnd(
            text,
            scan.lastIndex,
            destination ?? scan.lastIndex - (groups.markdownScheme?.length ?? 0),
            validation
          )
      if (reference?.titleStart !== undefined) {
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
    if (groups.bare !== undefined && text[end - 1] === '\\' && isMarkdownEscape(text, end - 1)) {
      while (text[end - 1] === '\\') {
        end--
      }
    }
    const whole = text.slice(match.index, end)
    const replacement = localReferenceText(whole, groups)
    if (replacement !== whole) {
      parts.push(text.slice(copied, match.index), replacement)
      copied = end
    }
  }
  return copied === 0 ? text : parts.join('') + text.slice(copied)
}
