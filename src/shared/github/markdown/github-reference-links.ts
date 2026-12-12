import type { Nodes, Text } from 'mdast'
import type { Processor } from 'unified'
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

// A retained Markdown block is cloned between parse and run. Finish marking in the
// parser so the clone gets the marks without needing the original node identities.
export function remarkMarkEscapedGitHubReferences(this: Processor): void {
  const escaped = new WeakMap<Text, { start: number; offsets: number[] }>()
  const data = this.data()
  ;(data.fromMarkdownExtensions ??= []).push({
    enter: {
      characterEscapeValue(token) {
        const text = this.stack.at(-1)
        if (text?.type === 'text' && this.sliceSerialize(token) === '#') {
          const entry = escaped.get(text)
          if (entry) {
            entry.offsets.push(text.value.length)
          } else {
            escaped.set(text, {
              start: text.position?.start.offset ?? 0,
              offsets: [text.value.length]
            })
          }
        }
      }
    },
    transforms: [markText]
  })

  function markText(node: Nodes): void {
    if (isSkippedNode(node)) {
      return
    }
    if (node.type === 'text') {
      const entry = escaped.get(node)
      if (!entry) {
        return
      }
      // GFM trims the checkbox gap and advances the first text node's start.
      const trimmed = (node.position?.start.offset ?? entry.start) - entry.start
      const parts: string[] = []
      let start = 0
      for (const offset of entry.offsets) {
        const hash = offset - trimmed
        parts.push(node.value.slice(start, hash), ESCAPED_HASH)
        start = hash + 1
      }
      node.value = parts.join('') + node.value.slice(start)
    } else if ('children' in node) {
      for (const child of node.children) {
        markText(child)
      }
    }
  }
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
  value.includes(ESCAPED_HASH) ? value.split(ESCAPED_HASH).join('#') : value

function splitGitHubReferenceText(
  value: string,
  defaultRepo: GitHubRepoReference | null
): MarkdownNode[] {
  const parts: MarkdownNode[] = []
  let cursor = 0

  for (const match of value.matchAll(GITHUB_REFERENCE_PATTERN)) {
    const label = match[0]
    const index = match.index ?? 0
    if (isEmbeddedGitHubReference(value, index, index + label.length)) {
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
