import { githubHostFromIdentityKey } from '../repositories/repository-identity-key'

export type GitHubRepoReference = {
  owner: string
  repo: string
  /** GitHub Enterprise host; absent means github.com. */
  host?: string
}

type MarkdownNode = {
  type: string
  value?: string
  url?: string
  title?: string | null
  data?: unknown
  children?: MarkdownNode[]
}

const GITHUB_REFERENCE_PATTERN = /(?:\b([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+))?#([1-9][0-9]*)\b/g
const RAW_ANCHOR_TAG_PATTERN = /<(\/?)a(?=[\s>])[^>]*>/gi
const LEADING_EMBEDDED_PATTERN = /[A-Za-z0-9_./#&-]/
const TRAILING_CONTINUATION_PATTERN = /[A-Za-z0-9_#]/
const DIGIT_PATTERN = /[0-9]/

export function githubReferenceRepo(identityKey: string | null): GitHubRepoReference | null {
  if (!identityKey || githubHostFromIdentityKey(identityKey)) {
    return null
  }
  const [owner, name] = identityKey.split('/')
  return owner && name ? { owner, repo: name } : null
}

function createGitHubIssueUrl(
  owner: string,
  repo: string,
  number: string,
  host = 'github.com'
): string {
  return `https://${host}/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${number}`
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

function endsInsideRawAnchor(html: string, inside: boolean): boolean {
  const last = Array.from(html.matchAll(RAW_ANCHOR_TAG_PATTERN)).at(-1)
  return last ? last[1] === '' : inside
}

function splitGitHubReferenceText(
  value: string,
  defaultRepo: GitHubRepoReference | null,
  insideRawAnchor: boolean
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
      parts.push({ type: 'text', value: value.slice(cursor, index) })
    }
    parts.push({
      type: 'link',
      // A qualified ref names a repo on the project's own host, as on GitHub's own pages.
      url: createGitHubIssueUrl(owner, repo, number, defaultRepo?.host),
      title: null,
      // Lets chat tell a `#123` it linked from one the author linked.
      ...(match[1] === undefined && !insideRawAnchor
        ? { data: { hProperties: { dataGithubRef: 'bare' } } }
        : {}),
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

/** Turns `#123` and `owner/repo#123` in an mdast tree's text into issue links, in place; a null
 *  `defaultRepo` leaves bare `#123` as text. */
export function linkGitHubReferences(
  node: MarkdownNode,
  defaultRepo: GitHubRepoReference | null,
  insideRawAnchor = false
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
  let insideAnchor = insideRawAnchor
  for (const child of node.children) {
    // Text an earlier pass drew as something else, such as a mention chip, stays as drawn.
    if (child.type === 'text' && child.value !== undefined && child.data === undefined) {
      // Agent replies can contain thousands of issue refs; append iteratively to avoid V8’s argument limit.
      for (const part of splitGitHubReferenceText(child.value, defaultRepo, insideAnchor)) {
        nextChildren.push(part)
      }
    } else {
      if (child.type === 'html' && child.value !== undefined) {
        insideAnchor = endsInsideRawAnchor(child.value, insideAnchor)
      }
      linkGitHubReferences(child, defaultRepo, insideAnchor)
      nextChildren.push(child)
    }
  }

  node.children = nextChildren
}
