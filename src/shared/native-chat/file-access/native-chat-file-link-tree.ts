import {
  nativeChatLocationHref,
  routeNativeChatHref,
  routeNativeChatHrefWithAnchor
} from './native-chat-href-routing'
import { isHtmlFilePath } from '../../file-links/html-file-url'
import { isKnownExtensionlessFilename } from '../../file-links/extensionless-filenames'
import { parseFileLinkLocation, parseLineColumn } from '../../file-links/file-link-location'
import {
  extractTerminalFileLinkReadings,
  type ParsedTerminalFileLink
} from '../../terminal/links/terminal-links'
import { createTerminalLineSuffixReader } from '../../terminal/links/terminal-file-link-line-suffix'
import { ROOTED_PATH_START_PATTERN } from '../../terminal/links/terminal-file-link-detection-ranges'
import { preferLongestNonOverlappingMatches } from '../../text/longest-non-overlapping-matches'
import {
  endsInsideRawAnchor,
  INLINE_CONTAINERS,
  INLINE_PHRASING_WRAPPERS
} from '../../github/markdown/github-reference-links'
import { stripNativeChatRootName } from './native-chat-root-name'

/**
 * A chat link's mdast `data` says where it came from: Orca found the path in plain text, or the
 * author wrote the link and `nativeChatAuthoredUrl` is the destination they wrote before it was
 * re-encoded. `data` stays `unknown` here so any mdast tree (desktop or mobile) can be passed in.
 */
function linkData(node: { data?: unknown }): object | null {
  return typeof node.data === 'object' && node.data !== null ? node.data : null
}

/** Whether Orca, not the author, made this link from a plain-text path. */
export function isDetectedNativeChatPathLink(node: { data?: unknown }): boolean {
  const data = linkData(node)
  return data !== null && 'nativeChatDetectedPath' in data && data.nativeChatDetectedPath === true
}

/** The destination the author wrote, when Orca has since re-encoded the link. */
export function authoredNativeChatLinkUrl(node: { data?: unknown }): string | undefined {
  const data = linkData(node)
  return data && 'nativeChatAuthoredUrl' in data && typeof data.nativeChatAuthoredUrl === 'string'
    ? data.nativeChatAuthoredUrl
    : undefined
}

type MarkdownNode = {
  type: string
  value?: string
  url?: string
  data?: unknown
  children?: MarkdownNode[]
}

/** Whether a detected path names a file on the chat's host; the terminal's own check. */
export type FileLinkExists = (link: ParsedTerminalFileLink) => boolean

/** The link as written when it exists, else under the chat's folder when it starts with that folder's name. */
type FindFileLink = (link: ParsedTerminalFileLink) => ParsedTerminalFileLink | null

function looksLikeFilePath(link: ParsedTerminalFileLink, isProse: boolean): boolean {
  const hasRootedPrefix = ROOTED_PATH_START_PATTERN.test(link.pathText)
  const hasLineSuffix = link.line !== null || link.column !== null
  const hasAlphabeticExtension = /\.[\p{L}][\p{L}\p{N}\p{M}_+-]*$/u.test(link.pathText)
  const hasPathExtension = /\.[\p{L}\p{N}][\p{L}\p{N}\p{M}_+-]*$/u.test(link.pathText)
  return (
    hasRootedPrefix ||
    hasLineSuffix ||
    (isProse ? hasPathExtension : hasAlphabeticExtension) ||
    isKnownExtensionlessFilename(link.pathText.replace(/^.*[\\/]/s, ''))
  )
}

// Require separators in prose; exact bare inline-code tokens are checked separately.
function isLinkifiableFile(link: ParsedTerminalFileLink, isProse: boolean): boolean {
  return (
    /[\\/]/.test(link.pathText) &&
    looksLikeFilePath(link, isProse) &&
    routeNativeChatHref(link.displayText).kind === 'file'
  )
}

// Underline only host-confirmed paths; choose the longest existing candidate when spaced spans overlap tokens.
function selectExistingLinks(
  candidates: ParsedTerminalFileLink[],
  find: FindFileLink
): ParsedTerminalFileLink[] {
  return preferLongestNonOverlappingMatches(
    candidates.map(find).filter((link) => link !== null),
    {
      length: (link) => link.endIndex - link.startIndex,
      overlaps: (left, right) =>
        left.startIndex < right.endIndex && right.startIndex < left.endIndex,
      compareStart: (left, right) => left.startIndex - right.startIndex
    }
  )
}

// Why quotes on both sides: which one opens differs by language (`“a”`, `„a“`, `»a«`).
const SAFE_LEADING_BOUNDARY_PATTERN = /[\s\p{Ps}\p{Pi}\p{Pf}'",;=。！？，、；：｡､＂＇＜]/u
const SAFE_TRAILING_BOUNDARY_PATTERN =
  /[\s)\]}>'",;.:。！？，、；：｡､＂＇＞…]|(?![([{])[\p{Ps}\p{Pe}\p{Pi}\p{Pf}]/u
// `src/a.ts（旧）.md` and `v1.0（旧）/a.md` name another file, which the detector cuts at the bracket.
const LONGER_NAME_PATTERN =
  /(?:…|[\p{Ps}\p{Pi}][^\r\n]{0,64}?[\p{Pe}\p{Pf}])(?:[\\/]|\.[\p{L}\p{N}])/uy
const SENTENCE_PATH_PUNCTUATION_PATTERN =
  /\.[\p{L}\p{N}][\p{L}\p{N}\p{M}_+-]*([!?—。！？，、；：])/gu
const QUOTED_TEXT_PATTERN = /"([^"\r\n]+)"|'([^"'\r\n]+)'/gu
const MAX_DASHED_PROSE_WORD_LENGTH = 32

function hasBoundedProseAfterDash(value: string, startIndex: number): boolean {
  const endIndex = Math.min(value.length, startIndex + MAX_DASHED_PROSE_WORD_LENGTH)
  for (let index = startIndex; index < endIndex; index += 1) {
    const char = value[index]
    if (!char || SAFE_TRAILING_BOUNDARY_PATTERN.test(char)) {
      return true
    }
    if (char === '/' || char === '\\') {
      return false
    }
  }
  return endIndex === value.length
}

function isSafeTrailingBoundary(value: string, endIndex: number): boolean {
  const boundary = value[endIndex]
  LONGER_NAME_PATTERN.lastIndex = endIndex
  if (LONGER_NAME_PATTERN.test(value)) {
    return false
  }
  if (boundary === undefined || SAFE_TRAILING_BOUNDARY_PATTERN.test(boundary)) {
    return true
  }
  if (boundary === '!' || boundary === '?') {
    const next = value[endIndex + 1]
    return next === undefined || SAFE_TRAILING_BOUNDARY_PATTERN.test(next)
  }
  if (boundary === '—') {
    return hasBoundedProseAfterDash(value, endIndex + 1)
  }
  return false
}

// Why: tsc and MSBuild write `src/app.ts(12,5): error`. Same number forms as the terminal's reader.
const PAREN_LOCATION_PATTERN = /\((\d+)(?:-\d+)?(?:, ?(\d+)(?:-\d+|,\d+,\d+)?)?\)/y

/** Where the location stops: after the `(line,col)` it was read from, else at the path's end. */
function locationEnd(value: string, link: ParsedTerminalFileLink): number {
  PAREN_LOCATION_PATTERN.lastIndex = link.endIndex
  const match = PAREN_LOCATION_PATTERN.exec(value)
  if (!match) {
    return link.endIndex
  }
  const { line, column } = parseLineColumn(match[1], match[2])
  return line !== null && line === link.line && column === link.column
    ? PAREN_LOCATION_PATTERN.lastIndex
    : link.endIndex
}

function hasPartialPathBoundary(value: string, link: ParsedTerminalFileLink): boolean {
  const before = value[link.startIndex - 1]
  return (
    (before !== undefined && !SAFE_LEADING_BOUNDARY_PATTERN.test(before)) ||
    (locationEnd(value, link) === link.endIndex && !isSafeTrailingBoundary(value, link.endIndex))
  )
}

// Wrap parsed locations rather than raw file-URI display text so navigation receives the literal path.
function createFileLinkNode(link: ParsedTerminalFileLink, child: MarkdownNode): MarkdownNode {
  const route =
    link.displayText.includes('#') && /^file:/i.test(link.displayText)
      ? routeNativeChatHref(link.displayText)
      : null
  const anchor =
    route?.kind === 'file' && route.pathText === link.pathText ? route.anchor : undefined
  return {
    type: 'link',
    url: nativeChatLocationHref(anchor ? { ...link, anchor } : link),
    data: { nativeChatDetectedPath: true },
    children: [child]
  }
}

const CHAT_FILE_LINK_OPTIONS = { acceptsFileAnchor: isHtmlFilePath }
// Prose only links paths with a separator. Inline code can still name a bare file.
const PROSE_OPTIONS = { ...CHAT_FILE_LINK_OPTIONS, skipBareFilenames: true }

function appendTextSegment(
  value: string,
  find: FindFileLink,
  windowsHost: boolean,
  out: MarkdownNode[]
): void {
  const { links: textLinks, guesses } = extractTerminalFileLinkReadings(
    value,
    windowsHost,
    PROSE_OPTIONS
  )
  const links = selectExistingLinks(
    [...textLinks, ...guesses]
      .filter((link) => !hasPartialPathBoundary(value, link))
      .filter((link) => isLinkifiableFile(link, true)),
    find
  )
  if (links.length === 0) {
    out.push({ type: 'text', value })
    return
  }

  let cursor = 0
  for (const link of links) {
    if (link.startIndex > cursor) {
      out.push({ type: 'text', value: value.slice(cursor, link.startIndex) })
    }
    out.push(createFileLinkNode(link, { type: 'text', value: link.displayText }))
    cursor = link.endIndex
  }
  if (cursor < value.length) {
    out.push({ type: 'text', value: value.slice(cursor) })
  }
}

function appendUnquotedText(
  value: string,
  find: FindFileLink,
  windowsHost: boolean,
  out: MarkdownNode[]
): void {
  let cursor = 0
  for (const match of value.matchAll(SENTENCE_PATH_PUNCTUATION_PATTERN)) {
    const punctuationIndex = (match.index ?? 0) + match[0].length - 1
    if (!isSafeTrailingBoundary(value, punctuationIndex)) {
      continue
    }
    appendTextSegment(value.slice(cursor, punctuationIndex), find, windowsHost, out)
    out.push({ type: 'text', value: value[punctuationIndex] })
    cursor = punctuationIndex + 1
  }
  if (cursor === 0) {
    appendTextSegment(value, find, windowsHost, out)
    return
  }
  appendTextSegment(value.slice(cursor), find, windowsHost, out)
}

function exactFileLink(
  value: string,
  find: FindFileLink,
  windowsHost: boolean,
  readings = extractTerminalFileLinkReadings(value, windowsHost, CHAT_FILE_LINK_OPTIONS)
): ParsedTerminalFileLink | null {
  const { links, guesses } = readings
  // Literal paths with an unmatched `)` are returned as guesses so host verification decides.
  const exactLink = [...links, ...guesses].find(
    (link) => link.startIndex === 0 && link.endIndex === value.length
  )
  if (exactLink && isLinkifiableFile(exactLink, false)) {
    return find(exactLink)
  }
  if (!/\s/.test(value)) {
    return null
  }
  const parsed = parseFileLinkLocation(value)
  if (!parsed) {
    return null
  }
  const looksLikePath =
    ROOTED_PATH_START_PATTERN.test(parsed.pathText) ||
    /[\\/]/.test(parsed.pathText) ||
    /\.[\p{L}][\p{L}\p{N}\p{M}_+-]*$/u.test(parsed.pathText)
  if (!looksLikePath) {
    return null
  }
  const explicitLink = {
    ...parsed,
    startIndex: 0,
    endIndex: value.length,
    displayText: value
  }
  return isLinkifiableFile(explicitLink, false) ? find(explicitLink) : null
}

function appendTextNode(
  value: string,
  find: FindFileLink,
  windowsHost: boolean,
  out: MarkdownNode[]
): void {
  // Prose paths need a separator (isLinkifiableFile); skip the scans for text that has none.
  if (!/[\\/]/.test(value)) {
    out.push({ type: 'text', value })
    return
  }
  let cursor = 0
  let readLineSuffix: ReturnType<typeof createTerminalLineSuffixReader> | undefined
  for (const match of value.matchAll(QUOTED_TEXT_PATTERN)) {
    const content = match[1] ?? match[2]
    const link = content ? exactFileLink(content, find, windowsHost) : null
    if (!content || !link) {
      continue
    }
    const matchIndex = match.index ?? 0
    const quote = match[0][0]
    appendUnquotedText(value.slice(cursor, matchIndex), find, windowsHost, out)
    out.push({ type: 'text', value: quote })
    // Why: `File "a.py", line 12` names the line after the closing quote, as the terminal reads it.
    const startIndex = matchIndex + 1
    const endIndex = startIndex + content.length
    readLineSuffix ??= createTerminalLineSuffixReader(value)
    const { line, column } = readLineSuffix({ ...link, startIndex, endIndex })
    out.push(createFileLinkNode({ ...link, line, column }, { type: 'text', value: content }))
    out.push({ type: 'text', value: quote })
    cursor = matchIndex + match[0].length
  }
  if (cursor === 0) {
    appendUnquotedText(value, find, windowsHost, out)
    return
  }
  appendUnquotedText(value.slice(cursor), find, windowsHost, out)
}

function inlineCodeFileLink(
  node: MarkdownNode,
  find: FindFileLink,
  windowsHost: boolean
): MarkdownNode | null {
  const value = node.value?.trim()
  if (!value) {
    return null
  }
  const readings = extractTerminalFileLinkReadings(value, windowsHost, CHAT_FILE_LINK_OPTIONS)
  // Dotted bare words still need separators, keeping versions/model names plain.
  const bare = [...readings.links, ...readings.guesses].find(
    (candidate) =>
      candidate.startIndex === 0 &&
      candidate.endIndex === value.length &&
      !/[\\/]/.test(candidate.pathText) &&
      (!candidate.pathText.includes('.') || looksLikeFilePath(candidate, false))
  )
  const link = bare ? find(bare) : exactFileLink(value, find, windowsHost, readings)
  if (link) {
    return createFileLinkNode(link, node)
  }
  // Why last: a spaced name such as `my app.ts(12,5)` links as written above. A bare `log(1)`
  // is a call and stays code.
  const positioned = [...readings.links, ...readings.guesses].find(
    (candidate) =>
      candidate.startIndex === 0 &&
      candidate.endIndex < value.length &&
      locationEnd(value, candidate) === value.length &&
      isLinkifiableFile(candidate, false)
  )
  const found = positioned ? find(positioned) : null
  return found ? createFileLinkNode(found, node) : null
}

type GroupProse = (children: MarkdownNode[]) => MarkdownNode

function transformFileLinks(
  node: MarkdownNode,
  find: FindFileLink,
  windowsHost: boolean,
  groupProse?: GroupProse,
  keepHeadings = false,
  insideAnchor = false
): boolean {
  if (node.type === 'link') {
    if (isDetectedNativeChatPathLink(node) || authoredNativeChatLinkUrl(node) !== undefined) {
      return false
    }
    const route = keepHeadings
      ? routeNativeChatHrefWithAnchor(node.url)
      : routeNativeChatHref(node.url)
    if (route.kind === 'file' && route.pathKind !== 'literal') {
      // The location encoding is lossy (`a.png%3A3` reads back as line 3), so keep what was written.
      node.data = {
        ...linkData(node),
        nativeChatAuthoredUrl: authoredNativeChatLinkUrl(node) ?? node.url
      }
      // Resolve URL syntax once before wrapping literal location text.
      node.url = nativeChatLocationHref(route)
    }
    return false
  }
  if (node.type === 'linkReference' || node.type === 'footnoteReference') {
    return false
  }
  if (!node.children || node.type === 'image') {
    return insideAnchor
  }

  const children: MarkdownNode[] = []
  let runStart = 0
  let split = false
  for (let index = 0; index < node.children.length; index++) {
    const child = node.children[index]
    if (!insideAnchor && child.type === 'text' && child.value !== undefined) {
      const start = children.length
      appendTextNode(child.value, find, windowsHost, children)
      // Literal tags are separate text siblings, but the host joins them into the same Find run.
      split ||= children.length > start + 1 || children[start]?.type === 'link'
      if (groupProse && split && node.children[index + 1]?.type !== 'text') {
        if (children.length > runStart + 1) {
          children.push(groupProse(children.splice(runStart)))
        }
        split = false
      }
      continue
    }
    if (!insideAnchor && child.type === 'inlineCode') {
      children.push(inlineCodeFileLink(child, find, windowsHost) ?? child)
    } else {
      insideAnchor =
        child.type === 'html' && child.value && INLINE_CONTAINERS.has(node.type)
          ? endsInsideRawAnchor(child.value, insideAnchor)
          : transformFileLinks(child, find, windowsHost, groupProse, keepHeadings, insideAnchor)
      children.push(child)
    }
    runStart = children.length
  }
  node.children = children
  return insideAnchor && INLINE_PHRASING_WRAPPERS.has(node.type)
}

/** Explicit markdown links stay links; detected paths in an mdast tree link only once `exists` confirms them, in place. */
export function linkNativeChatFilePaths(
  tree: MarkdownNode,
  exists: FileLinkExists,
  windowsHost = false,
  rootName?: string,
  groupProse?: GroupProse,
  /** Off where the opener cannot go to a heading, as in mobile chat. */
  keepHeadings = false
): void {
  const find: FindFileLink = (link) => {
    if (exists(link)) {
      return link
    }
    const pathText = stripNativeChatRootName(link.pathText, rootName, windowsHost)
    const stripped = pathText === null ? null : { ...link, pathText }
    return stripped && exists(stripped) ? stripped : null
  }
  transformFileLinks(tree, find, windowsHost, groupProse, keepHeadings)
}
