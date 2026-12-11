import type { Root } from 'mdast'
import type { Processor, Transformer } from 'unified'
import { githubHostFromIdentityKey } from '../repositories/repository-identity-key'

export type GitHubRepoReference = {
  owner: string
  repo: string
}

type MarkdownNode = {
  type: string
  value?: string
  url?: string
  title?: string | null
  data?: unknown
  children?: MarkdownNode[]
}

// CommonMark replaces authored NUL (including character references) with U+FFFD before this pass.
const ESCAPED_HASH = '\0'

const GITHUB_REFERENCE_PATTERN = /(?:\b([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+))?#([1-9][0-9]*)\b/g
const LEADING_EMBEDDED_PATTERN = /[A-Za-z0-9_./#&-]/
const TRAILING_CONTINUATION_PATTERN = /[A-Za-z0-9_#]/
const DIGIT_PATTERN = /[0-9]/

function isSkippedNode(node: MarkdownNode): boolean {
  return node.type === 'link' || node.type === 'linkReference' || node.type === 'image'
}

/**
 * Literal content: a `#` inside it never links, and its value is authored text, so neither the
 * escape mark nor the marker cleanup may touch it.
 */
function isLiteralNode(node: MarkdownNode): boolean {
  return node.type === 'inlineCode' || node.type === 'code' || node.type === 'html'
}

/** Record real Markdown escapes during parsing, before later transforms rebuild text nodes. */
export function remarkMarkEscapedGitHubReferences(this: Processor): Transformer<Root> {
  const escaped = new WeakMap<MarkdownNode, number[]>()
  const data = this.data()
  ;(data.fromMarkdownExtensions ??= []).push({
    enter: {
      characterEscapeValue(token) {
        const text = this.stack.at(-1)
        if (text?.type === 'text' && this.sliceSerialize(token) === '#') {
          const offsets = escaped.get(text)
          if (offsets) {
            offsets.push(text.value.length)
          } else {
            escaped.set(text, [text.value.length])
          }
        }
      }
    }
  })

  function markText(node: MarkdownNode): void {
    if (isSkippedNode(node)) {
      return
    }
    const offsets = escaped.get(node)
    if (offsets && node.value !== undefined) {
      const parts: string[] = []
      let start = 0
      for (const offset of offsets) {
        parts.push(node.value.slice(start, offset), ESCAPED_HASH)
        start = offset
      }
      node.value = parts.join('') + node.value.slice(start)
    }
    for (const child of node.children ?? []) {
      markText(child)
    }
  }

  return markText
}

export function githubReferenceRepo(identityKey: string | null): GitHubRepoReference | null {
  if (!identityKey || githubHostFromIdentityKey(identityKey)) {
    return null
  }
  const [owner, name] = identityKey.split('/')
  return owner && name ? { owner, repo: name } : null
}

function createGitHubIssueUrl(owner: string, repo: string, number: string): string {
  return `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${number}`
}

// Reject `#N` attached to adjacent tokens (ranges like `#316..#320`/`#316...#320`, fractions `#1/2`, decimals `#1.5`, `##12`, `&#39;`), while keeping sentence punctuation (`#42.`, `#42...`) and `#42/#43` or `#42-related`.
function isEmbeddedGitHubReference(value: string, index: number, end: number): boolean {
  if (index > 0 && LEADING_EMBEDDED_PATTERN.test(value[index - 1] ?? '')) {
    return true
  }
  const next = value[end]
  if (!next) {
    return false
  }
  if (next === '#') {
    return true
  }
  if (next === '.') {
    let dotEnd = end + 1
    while (value[dotEnd] === '.') {
      dotEnd += 1
    }
    return TRAILING_CONTINUATION_PATTERN.test(value[dotEnd] ?? '')
  }
  if (next === '/' && DIGIT_PATTERN.test(value[end + 1] ?? '')) {
    return true
  }
  return false
}

const stripped = (value: string): string =>
  value.includes(ESCAPED_HASH) ? value.split(ESCAPED_HASH).join('') : value

function splitGitHubReferenceText(
  value: string,
  defaultRepo: GitHubRepoReference | null
): MarkdownNode[] {
  const parts: MarkdownNode[] = []
  let cursor = 0

  for (const match of value.matchAll(GITHUB_REFERENCE_PATTERN)) {
    const label = match[0]
    const index = match.index ?? 0
    if (
      isEmbeddedGitHubReference(value, index, index + label.length) ||
      value[index - 1] === ESCAPED_HASH
    ) {
      continue
    }

    const owner = match[1] ?? defaultRepo?.owner
    const repo = match[2] ?? defaultRepo?.repo
    const number = match[3]
    if (!owner || !repo || !number) {
      continue
    }

    if (index > cursor) {
      parts.push({ type: 'text', value: stripped(value.slice(cursor, index)) })
    }
    parts.push({
      type: 'link',
      url: createGitHubIssueUrl(owner, repo, number),
      title: null,
      children: [{ type: 'text', value: label }]
    })
    cursor = index + label.length
  }

  if (cursor === 0) {
    return [{ type: 'text', value: stripped(value) }]
  }
  if (cursor < value.length) {
    parts.push({ type: 'text', value: stripped(value.slice(cursor)) })
  }
  return parts
}

/** Drops every escape marker left under a node the link pass does not read. */
function stripMarkersDeep(node: MarkdownNode): void {
  if (isLiteralNode(node)) {
    // Authored value: the marker is never written here, so a matching character is the author's.
    return
  }
  if (node.value !== undefined && node.value.includes(ESCAPED_HASH)) {
    node.value = stripped(node.value)
  }
  for (const child of node.children ?? []) {
    stripMarkersDeep(child)
  }
}

/** Turns `#123` and `owner/repo#123` in an mdast tree's text into issue links, in place. */
export function linkGitHubReferences(
  node: MarkdownNode,
  defaultRepo: GitHubRepoReference | null
): void {
  if (!node.children || isSkippedNode(node)) {
    stripMarkersDeep(node)
    return
  }

  const nextChildren: MarkdownNode[] = []
  for (const child of node.children) {
    // Text an earlier pass drew as something else, such as a mention chip, stays as drawn.
    if (child.type === 'text' && child.value !== undefined && child.data === undefined) {
      // Agent replies can contain thousands of issue refs; append iteratively to avoid V8’s argument limit.
      for (const part of child.value.includes('#')
        ? splitGitHubReferenceText(child.value, defaultRepo)
        : [{ type: 'text', value: stripped(child.value) }]) {
        nextChildren.push(part)
      }
    } else {
      linkGitHubReferences(child, defaultRepo)
      nextChildren.push(child)
    }
  }

  node.children = nextChildren
}
