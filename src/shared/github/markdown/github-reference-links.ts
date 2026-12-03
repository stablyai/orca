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
    end: { offset?: number }
  }
  children?: MarkdownNode[]
}

/** The source text the tree was parsed from, so `\#123` can be told from a bare `#123`. */
export type ReferenceSourceText = string

const GITHUB_REFERENCE_PATTERN = /(?:\b([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+))?#([1-9][0-9]*)\b/g

/**
 * Maps each character of a parsed text node back to its index in the source, or null when the
 * node cannot be lined up. Entities and backslash escapes shrink the text, so offsets drift.
 */
function alignTextToSource(node: MarkdownNode, source: ReferenceSourceText): number[] | null {
  const { value, position } = node
  if (value === undefined || position?.start.offset === undefined) {
    return null
  }
  const map: number[] = []
  let at = position.start.offset
  for (let index = 0; index < value.length; index += 1) {
    const want = value[index]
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

function isEscapedReference(
  map: readonly number[] | null,
  valueIndex: number,
  source: ReferenceSourceText
): boolean {
  if (!map) {
    return false
  }
  const at = map[valueIndex]
  if (at === undefined) {
    return false
  }
  let backslashes = 0
  for (let index = at - 1; index >= 0 && source[index] === '\\'; index -= 1) {
    backslashes += 1
  }
  return backslashes % 2 === 1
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

function splitGitHubReferenceText(
  value: string,
  defaultRepo: GitHubRepoReference | null,
  source: ReferenceSourceText | undefined,
  map: readonly number[] | null
): MarkdownNode[] {
  const parts: MarkdownNode[] = []
  let cursor = 0

  for (const match of value.matchAll(GITHUB_REFERENCE_PATTERN)) {
    const label = match[0]
    const index = match.index ?? 0
    if (isEmbeddedGitHubReference(value, index)) {
      continue
    }
    if (source && isEscapedReference(map, index, source)) {
      continue
    }

    const owner = match[1] ?? defaultRepo?.owner
    const repo = match[2] ?? defaultRepo?.repo
    const number = match[3]
    if (!owner || !repo || !number) {
      continue
    }

    if (index > cursor) {
      parts.push({ type: 'text', value: value.slice(cursor, index) })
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
    return [{ type: 'text', value }]
  }
  if (cursor < value.length) {
    parts.push({ type: 'text', value: value.slice(cursor) })
  }
  return parts
}

/** Turns `#123` and `owner/repo#123` in an mdast tree's text into issue links, in place. */
export function linkGitHubReferences(
  node: MarkdownNode,
  defaultRepo: GitHubRepoReference | null,
  source?: ReferenceSourceText
): void {
  if (
    !node.children ||
    node.type === 'link' ||
    node.type === 'linkReference' ||
    node.type === 'image'
  ) {
    return
  }

  const nextChildren: MarkdownNode[] = []
  for (const child of node.children) {
    // Text an earlier pass drew as something else, such as a mention chip, stays as drawn.
    if (child.type === 'text' && child.value !== undefined && child.data === undefined) {
      const map = source ? alignTextToSource(child, source) : null
      // Agent replies can contain thousands of issue refs; append iteratively to avoid V8’s argument limit.
      for (const part of splitGitHubReferenceText(child.value, defaultRepo, source, map)) {
        nextChildren.push(part)
      }
    } else {
      linkGitHubReferences(child, defaultRepo, source)
      nextChildren.push(child)
    }
  }

  node.children = nextChildren
}
