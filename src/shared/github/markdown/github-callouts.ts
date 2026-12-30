import type { Blockquote, Nodes } from 'mdast'

const GITHUB_CALLOUT_KINDS = ['note', 'tip', 'important', 'warning', 'caution'] as const
export type GitHubCalloutKind = (typeof GITHUB_CALLOUT_KINDS)[number]

// rehype-sanitize allowlist entry for <blockquote>; without it the attribute is stripped.
export const GITHUB_CALLOUT_SANITIZE_ATTRIBUTE: [string, ...string[]] = [
  'dataCallout',
  ...GITHUB_CALLOUT_KINDS
]

// GitHub only reads a marker that has its line to itself: `> [!NOTE] aside` stays a quote.
const GITHUB_CALLOUT_MARKER = /^\[!([a-z]+)\](?:[ \t]*\r?\n|$)/i
// GitHub reads the marker past leading comment-only HTML: `> <!-- c -->\n> [!NOTE]` is an alert.
export const HTML_COMMENTS_ONLY = /^\s*(?:<!--(?:(?!-->)[\s\S])*-->\s*)+$/

export function readGitHubCalloutKind(value: unknown): GitHubCalloutKind | null {
  return GITHUB_CALLOUT_KINDS.find((kind) => kind === value) ?? null
}

const QUOTED_WORDS = /^ {0,3}>[^\p{L}\p{N}]*[\p{L}\p{N}]/u
const QUOTED_TEXT = /^ {0,3}>[ \t]*\S/
const QUOTED_UNDERLINE = /^ {0,3}>[ \t]*(?:=+|-+)[ \t]*$/

/** Whether source line `index` is the marker of an alert: alone on the first line of an unindented
 *  quote that a blank line precedes. In a list item or later in a quote, GitHub shows the marker as
 *  text. The next line must hold a word: under `---` or `|---|` the marker is a heading or a table
 *  header, and an alert with no words would leave nothing to show. */
export function isGitHubCalloutMarker(lines: readonly string[], index: number): boolean {
  const kind = /^>(?:\t| {1,4})\[!([a-z]+)\][ \t]*$/i.exec(lines[index])?.[1].toLowerCase()
  if (
    readGitHubCalloutKind(kind) === null ||
    !/^[ \t]*$/.test(lines[index - 1] ?? '') ||
    !QUOTED_WORDS.test(lines[index + 1] ?? '')
  ) {
    return false
  }
  // A `---` or `===` line that ends the paragraph makes all of it a heading, marker included.
  let end = index + 2
  while (QUOTED_TEXT.test(lines[end] ?? '') && !QUOTED_UNDERLINE.test(lines[end])) {
    end += 1
  }
  return !QUOTED_UNDERLINE.test(lines[end] ?? '')
}

/** Strips a callout marker from a blockquote and returns its kind, or null when it has none. */
function takeGitHubCalloutMarker(node: Blockquote): GitHubCalloutKind | null {
  const markerIndex = node.children.findIndex(
    (child) => child.type !== 'html' || !HTML_COMMENTS_ONLY.test(child.value)
  )
  const paragraph = node.children[markerIndex]
  if (paragraph?.type !== 'paragraph') {
    return null
  }
  const text = paragraph.children[0]
  if (text?.type !== 'text') {
    return null
  }
  const match = GITHUB_CALLOUT_MARKER.exec(text.value)
  const kind = readGitHubCalloutKind(match?.[1]?.toLowerCase())
  if (!match || !kind) {
    return null
  }

  const remainder = text.value.slice(match[0].length)
  const markerEndsLine = match[0].endsWith('\n') || paragraph.children.length === 1
  if (remainder) {
    text.value = remainder
  } else if (markerEndsLine || paragraph.children[1]?.type === 'break') {
    paragraph.children.splice(0, markerEndsLine ? 1 : 2)
    if (paragraph.children.length === 0) {
      node.children.splice(markerIndex, 1)
    }
  } else {
    // `[!NOTE]*aside*`: an inline sibling shares the marker's line.
    return null
  }
  return kind
}

/** Mark alerts while keeping markers inside Markdown lists and quoted examples literal. */
export function forEachGitHubCallout(
  node: Nodes,
  mark: (quote: Blockquote, kind: GitHubCalloutKind) => void
): void {
  if (node.type === 'blockquote') {
    const kind = takeGitHubCalloutMarker(node)
    if (kind) {
      mark(node, kind)
    }
  } else if (node.type !== 'list' && 'children' in node) {
    node.children.forEach((child) => forEachGitHubCallout(child, mark))
  }
}
