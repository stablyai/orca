import type { Nodes } from 'mdast'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { parseGitHubIssueOrPRLink } from '../../../github/repositories/links'

export const GITHUB_REFERENCE_NODE = 'nativeChatGitHubReference'

const markdown = unified().use(remarkParse)
const referenceStart = /\[(?:Issue|PR) #/

type GitHubReference = { token: string; url: string }

export function githubReferenceLabel(url: string): string | null {
  const link = parseGitHubIssueOrPRLink(url)
  return link ? `${link.type === 'pr' ? 'PR' : 'Issue'} #${link.number}` : null
}

export function githubReferenceToken(url: string): string {
  const label = githubReferenceLabel(url)
  return label ? `[${label}](${url})` : url
}

/** Markdown decides which source ranges are links, including inside lists, quotes and code. */
export function githubReferencesByOffset(source: string): ReadonlyMap<number, GitHubReference> {
  const references = new Map<number, GitHubReference>()
  if (referenceStart.test(source)) {
    const bom = Number(source.startsWith('\uFEFF'))
    function collect(node: Nodes): void {
      if (
        node.type === 'link' &&
        node.position?.start.offset !== undefined &&
        node.position.end.offset !== undefined
      ) {
        const start = node.position.start.offset + bom
        const token = source.slice(start, node.position.end.offset + bom)
        if (referenceStart.test(token) && githubReferenceToken(node.url) === token) {
          references.set(start, { token, url: node.url })
        }
      } else if ('children' in node) {
        node.children.forEach(collect)
      }
    }
    collect(markdown.parse(source))
  }
  return references
}

export function splitGitHubReferenceTokens(
  text: string,
  references = githubReferencesByOffset(text),
  start = 0
): (string | GitHubReference)[] {
  const parts: (string | GitHubReference)[] = []
  let offset = 0
  for (const match of text.matchAll(/\[(?:Issue|PR) #/g)) {
    const reference = references.get(start + match.index)
    if (!reference || !text.startsWith(reference.token, match.index)) {
      continue
    }
    if (match.index > offset) {
      parts.push(text.slice(offset, match.index))
    }
    parts.push(reference)
    offset = match.index + reference.token.length
  }
  if (offset < text.length) {
    parts.push(text.slice(offset))
  }
  return parts
}

function outsideProse(node: Nodes, at: number, source: string): boolean {
  const start = node.position?.start.offset
  const end = node.position?.end.offset
  if (start === undefined || end === undefined || at < start || at >= end) {
    return false
  }
  if (node.type === 'text') {
    // During typing, a backtick without its closer is still plain text to the Markdown parser.
    return /(?<!\\)(?:\\\\)*`/.test(source.slice(start, at))
  }
  if (
    node.type === 'code' ||
    node.type === 'inlineCode' ||
    node.type === 'html' ||
    node.type === 'definition' ||
    node.type === 'image' ||
    node.type === 'imageReference' ||
    node.type === 'link' ||
    node.type === 'linkReference'
  ) {
    return true
  }
  return 'children' in node && node.children.some((child) => outsideProse(child, at, source))
}

export function githubReferenceQuery(
  text: string,
  caret: number
): { from: number; query: string } | null {
  const before = text.slice(0, caret)
  const match = /(?:^|\s)#([^#\n`]{0,160})$/.exec(before)
  if (!match || /^\s/.test(match[1])) {
    return null
  }
  const from = before.length - match[1].length - 1
  if (/[`~[<]|^(?: {4}| {0,3}\t| {0,3}>)/m.test(text)) {
    const source = text.replace(/^\uFEFF/, '')
    if (outsideProse(markdown.parse(source), from - (text.length - source.length), source)) {
      return null
    }
  }
  return { from, query: match[1] }
}
