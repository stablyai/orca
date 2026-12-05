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
  position?: {
    start: { offset?: number }
    end?: { offset?: number }
  }
  children?: MarkdownNode[]
}

/** The source text the tree was parsed from, so `\#123` can be told from a bare `#123`. */
export type ReferenceSourceText = string

/**
 * Written into a text value right before the `#` of an escaped reference. Later passes split and
 * rebuild text nodes without positions, so the escape has to travel inside the text itself.
 * Built from its code point: a literal private-use character is too easy to lose in transit.
 */
const ESCAPED_HASH = String.fromCharCode(0xe000)

const GITHUB_REFERENCE_PATTERN = /(?:\b([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+))?#([1-9][0-9]*)\b/g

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

/** The blockquote markers at the start of a source line, which the parse drops from the text it yields. */
const BLOCKQUOTE_PREFIX_PATTERN = /^\s*(?:>\s?)+/

/**
 * When `at` sits at the start of a source line, the index where that line's text begins, past its
 * blockquote markers and the continuation indentation the parse drops. A line with no marker, or
 * one that holds no text, is returned unchanged.
 */
function textStartOfLine(source: ReferenceSourceText, at: number): number {
  if (at !== 0 && source[at - 1] !== '\n') {
    return at
  }
  const lineEnd = source.indexOf('\n', at)
  const line = source.slice(at, lineEnd === -1 ? undefined : lineEnd)
  const prefix = BLOCKQUOTE_PREFIX_PATTERN.exec(line)
  if (prefix) {
    return at + prefix[0].length
  }
  // Why: up to three leading spaces continue the paragraph and are not part of its text; four
  // spaces start an indented code block, which is a literal node of its own.
  const indent = /^ {1,3}(?=\S)/.exec(line)
  return indent ? at + indent[0].length : at
}

/**
 * Maps each character of a parsed text node up to `stopAt` back to its index in the source, or null
 * when the node cannot be lined up. Backslash escapes and entities shrink the text, so offsets drift.
 */
function alignTextToSource(
  node: MarkdownNode,
  source: ReferenceSourceText,
  stopAt: number
): number[] | null {
  const { value, position } = node
  if (value === undefined || position?.start.offset === undefined) {
    return null
  }
  const map: number[] = []
  let at = position.start.offset
  for (let index = 0; index <= stopAt && index < value.length; index += 1) {
    const want = value[index]
    if (index > 0) {
      at = textStartOfLine(source, at)
    }
    if (source[at] === '\\' && source[at + 1] === want) {
      at += 2
    } else if (source[at] === '&') {
      const terminator = source.indexOf(';', at)
      if (terminator === -1 || terminator - at > 32) {
        return null
      }
      at = terminator + 1
    } else if (source[at] === want) {
      at += 1
    } else {
      return null
    }
    map.push(at - 1)
  }
  return map
}

/** Backslashes written directly before the source offset of the `#`. */
function backslashesBefore(source: ReferenceSourceText, at: number): number {
  let backslashes = 0
  for (let index = at - 1; index >= 0 && source[index] === '\\'; index -= 1) {
    backslashes += 1
  }
  return backslashes
}

/**
 * Marks escaped references before a later pass rebuilds text nodes. Runs on the parse, while text
 * nodes still carry positions into the source; escape parity is decided at the `#` itself, so
 * `acme/widgets\#1` is escaped while `\acme/widgets#1` still links.
 */
export function markEscapedGitHubReferences(node: MarkdownNode, source: ReferenceSourceText): void {
  if (!node.children || isSkippedNode(node)) {
    return
  }
  for (const child of node.children) {
    if (child.type !== 'text' || child.value === undefined) {
      if (!isLiteralNode(child)) {
        markEscapedGitHubReferences(child, source)
      }
      continue
    }
    const value = child.value
    const lastHash = value.lastIndexOf('#')
    if (lastHash === -1) {
      continue
    }
    // Node rebuilding passes keep the text as they split it, so marked text is already done.
    if (value.includes(ESCAPED_HASH)) {
      continue
    }
    const map = alignTextToSource(child, source, lastHash)
    if (!map) {
      continue
    }
    let marked = ''
    let cursor = 0
    let found = false
    for (let hashIndex = value.indexOf('#'); hashIndex !== -1;) {
      const at = map[hashIndex]
      if (at !== undefined && backslashesBefore(source, at) % 2 === 1) {
        // The escape resolves to the `#` itself, so the marker goes right in front of it.
        marked += value.slice(cursor, hashIndex) + ESCAPED_HASH
        cursor = hashIndex
        found = true
      }
      hashIndex = value.indexOf('#', hashIndex + 1)
    }
    if (found) {
      child.value = marked + value.slice(cursor)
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

function isEmbeddedGitHubReference(value: string, index: number): boolean {
  if (index === 0) {
    return false
  }
  return /[A-Za-z0-9_./-]/.test(value[index - 1] ?? '')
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
    if (isEmbeddedGitHubReference(value, index) || value[index - 1] === ESCAPED_HASH) {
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
