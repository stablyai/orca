import type { Nodes, Root } from 'mdast'
import remarkParse from 'remark-parse'
import { unified, type Plugin } from 'unified'
import { SKIP, visit } from 'unist-util-visit'
import { parseGitHubIssueOrPRLink } from '../../../github/repositories/links'
import { commentMarkdownParsePlugins } from '../../../comment-markdown-parse-plugins'
import { remarkChatMath } from '../../../markdown/chat-markdown-math'
import { doubleTildeStrikethrough } from '../../../markdown/comment-markdown-remark-plugins'

export const GITHUB_REFERENCE_NODE = 'nativeChatGitHubReference'

const markdown = unified()
  .use(remarkParse)
  .use(commentMarkdownParsePlugins)
  .use([doubleTildeStrikethrough, remarkChatMath])
const inlineMarkdown = markdown().use(remarkChatMath, { inlineOnly: true })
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

function startsInlineContext(node: Nodes): boolean {
  return node.type === 'paragraph' || node.type === 'heading' || node.type === 'tableCell'
}

function htmlCodeDepth(depth: number, tag: string): number {
  if (/^<code(?:\s|>)/i.test(tag) && !tag.endsWith('/>')) {
    return depth + 1
  }
  return /^<\/code\s*>$/i.test(tag) ? Math.max(0, depth - 1) : depth
}

type SpanVisitor = (start: number, end: number, node: Nodes, inLiteral: boolean) => void

function visitDraftSpans(tree: Root, source: string, visit: SpanVisitor): void {
  const bom = Number(source.startsWith('\uFEFF'))
  let pendingBacktick = false
  let codeTagDepth = 0
  function walk(node: Nodes): void {
    if (startsInlineContext(node)) {
      pendingBacktick = false
      codeTagDepth = 0
    }
    if ('children' in node && node.type !== 'link' && node.type !== 'linkReference') {
      node.children.forEach(walk)
      return
    }
    if (node.position?.start.offset === undefined || node.position.end.offset === undefined) {
      return
    }
    let start = node.position.start.offset + bom
    const end = node.position.end.offset + bom
    const inLiteral = pendingBacktick || codeTagDepth > 0
    if (node.type === 'text' && !inLiteral) {
      // An unfinished code span is still a text node until its closing delimiter is typed.
      const tick = node.value.includes('`') && /(?<!\\)(?:\\\\)*`/.exec(source.slice(start, end))
      if (!tick) {
        return
      }
      start += tick.index + tick[0].length - 1
      pendingBacktick = true
    } else if (node.type === 'html' && !pendingBacktick) {
      codeTagDepth = htmlCodeDepth(codeTagDepth, node.value)
    }
    visit(start, end, node, inLiteral)
  }
  walk(tree)
}

/** Skip these spans for picker triggers. Only links in prose can restore a chip. */
function visitNonProse(source: string, visit: SpanVisitor): void {
  const unfinished: { start: number; end: number }[] = []
  visitDraftSpans(markdown.parse(source), source, (start, end, node, inLiteral) => {
    if (node.type === 'inlineMath' && node.data?.mathComplete === false) {
      unfinished.push({ start, end })
    } else {
      visit(start, end, node, inLiteral)
    }
  })
  if (!unfinished.length) {
    return
  }
  // An escaped link can look like an unfinished display formula. Keep its surrounding Markdown context.
  let index = 0
  visitDraftSpans(inlineMarkdown.parse(source), source, (start, end, node, inLiteral) => {
    while (index < unfinished.length && start >= unfinished[index].end) {
      index++
    }
    const range = unfinished[index]
    if (range && range.start <= start && end <= range.end) {
      visit(start, end, node, inLiteral)
    }
  })
}

export function githubReferencesByOffset(source: string): ReadonlyMap<number, GitHubReference> {
  const references = new Map<number, GitHubReference>()
  if (referenceStart.test(source)) {
    visitNonProse(source, (start, end, node, inLiteral) => {
      if (node.type === 'link' && !inLiteral) {
        const { url } = node
        const token = source.slice(start, end)
        if (referenceStart.test(token) && githubReferenceToken(url) === token) {
          references.set(start, { token, url })
        }
      }
    })
  }
  return references
}

export const remarkLiteralGitHubReferences: Plugin<[], Root> = () => (tree, file) => {
  const source = String(file)
  if (!referenceStart.test(source) || !/<code\b/i.test(source)) {
    return
  }
  const bom = Number(source.startsWith('\uFEFF'))
  let depth = 0
  visit(tree, (node, index, parent) => {
    if (startsInlineContext(node)) {
      depth = 0
    } else if (node.type === 'html') {
      depth = htmlCodeDepth(depth, node.value)
    }
    if (node.type !== 'link') {
      return node.type === 'linkReference' ? SKIP : undefined
    }
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    if (depth > 0 && parent && index !== undefined && start !== undefined && end !== undefined) {
      const token = source.slice(start + bom, end + bom)
      if (referenceStart.test(token) && githubReferenceToken(node.url) === token) {
        // Mark the text as handled so bare #number linkification leaves the token intact.
        parent.children[index] = { type: 'text', value: token, position: node.position, data: {} }
      }
    }
    return SKIP
  })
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
  if (/[`~[<$\t]|\\\(| {4}/.test(text)) {
    let literal = false
    visitNonProse(text, (start, end, node) => {
      literal ||=
        (from >= start && from < end) || (node.type === 'inlineMath' && start < caret && from < end)
    })
    if (literal) {
      return null
    }
  }
  return { from, query: match[1] }
}
