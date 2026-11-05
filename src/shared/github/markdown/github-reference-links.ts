import { buildGitLabIssueUrl, type ProjectSlug } from '../../new-workspace/gitlab-links'
import { githubHostFromIdentityKey } from '../repositories/repository-identity-key'

export type GitHubRepoReference = {
  owner: string
  repo: string
  /** GitHub Enterprise host; absent means github.com. */
  host?: string
}

/** Where a bare `#123` resolves. GitHub repos are two segments; GitLab project paths nest. */
export type IssueReferenceTarget = GitHubRepoReference | ProjectSlug

type MarkdownNode = {
  type: string
  value?: string
  url?: string
  title?: string | null
  data?: unknown
  children?: MarkdownNode[]
}

const GITHUB_REFERENCE_PATTERN = /(?:\b([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+))?#([1-9][0-9]*)\b/g
const HTML_SPACE_PATTERN = /[\t\n\f\r ]/
const HTML_ATTR_SKIP_PATTERN = /[\t\n\f\r /]/
const HTML_TAG_NAME_STOP_PATTERN = /[\t\n\f\r />]/
const HTML_ATTR_NAME_STOP_PATTERN = /[\t\n\f\r =/>]/
const HTML_UNQUOTED_VALUE_STOP_PATTERN = /[\t\n\f\r >]/
const RAW_TAG_START_PATTERN = /[a-z/!?]/i
const ANCHOR_TAG_NAME_PATTERN = /^a[\t\n\f\r />]/i
const LEADING_EMBEDDED_PATTERN = /[A-Za-z0-9_./#&-]/
const TRAILING_CONTINUATION_PATTERN = /[A-Za-z0-9_#]/
const DIGIT_PATTERN = /[0-9]/
const INLINE_PHRASING_WRAPPERS = new Set(['emphasis', 'strong', 'delete'])
const INLINE_CONTAINERS = new Set([
  'paragraph',
  'heading',
  'tableCell',
  'emphasis',
  'strong',
  'delete'
])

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

/** Index of the `>` ending a tag (skipping quoted attribute values) and whether it declares `href`. */
function scanRawTag(
  html: string,
  nameStart: number,
  checkHref: boolean
): { end: number; hasHref: boolean } {
  let index = nameStart
  while (index < html.length && !HTML_TAG_NAME_STOP_PATTERN.test(html[index] ?? '')) {
    index += 1
  }
  let hasHref = false
  while (index < html.length) {
    while (index < html.length && HTML_ATTR_SKIP_PATTERN.test(html[index] ?? '')) {
      index += 1
    }
    if (html[index] === '>') {
      return { end: index, hasHref }
    }
    const attrStart = index
    while (index < html.length && !HTML_ATTR_NAME_STOP_PATTERN.test(html[index] ?? '')) {
      index += 1
    }
    if (index === attrStart) {
      index += 1
      continue
    }
    if (checkHref && html.slice(attrStart, index).toLowerCase() === 'href') {
      hasHref = true
    }
    while (index < html.length && HTML_SPACE_PATTERN.test(html[index] ?? '')) {
      index += 1
    }
    if (html[index] !== '=') {
      continue
    }
    index += 1
    while (index < html.length && HTML_SPACE_PATTERN.test(html[index] ?? '')) {
      index += 1
    }
    const quote = html[index]
    if (quote === '"' || quote === "'") {
      const close = html.indexOf(quote, index + 1)
      if (close === -1) {
        return { end: -1, hasHref: false }
      }
      index = close + 1
    } else {
      while (index < html.length && !HTML_UNQUOTED_VALUE_STOP_PATTERN.test(html[index] ?? '')) {
        index += 1
      }
    }
  }
  return { end: -1, hasHref: false }
}

// One pass: an unclosed comment or tag runs to the end, so nothing after it is scanned again.
function endsInsideRawAnchor(html: string, inside: boolean): boolean {
  let insideAnchor = inside
  let start = html.indexOf('<')
  while (start !== -1) {
    let end = start
    if (html.startsWith('<!--', start)) {
      // From the opening dashes, because `<!-->` is a whole comment.
      const close = html.indexOf('-->', start + 2)
      end = close === -1 ? -1 : close + 2
    } else if (RAW_TAG_START_PATTERN.test(html[start + 1] ?? '')) {
      const closing = html[start + 1] === '/'
      const nameStart = start + (closing ? 2 : 1)
      const isAnchor = ANCHOR_TAG_NAME_PATTERN.test(html.slice(nameStart, nameStart + 2))
      const tag = scanRawTag(html, nameStart, !closing && isAnchor)
      end = tag.end
      // HTML ignores the slash in `<a/>`, so `<a href=.../>` opens an anchor while `<a name=...>` does not.
      if (end !== -1 && isAnchor) {
        insideAnchor = !closing && tag.hasHref
      }
    }
    if (end === -1) {
      break
    }
    start = html.indexOf('<', end + 1)
  }
  return insideAnchor
}

function createGitLabReferenceLink(
  project: ProjectSlug,
  label: string,
  qualified: boolean,
  number: string
): MarkdownNode | null {
  // GitLab paths nest arbitrarily deep, so a two-segment `owner/repo#N` cannot name a project.
  const issueNumber = Number(number)
  const url =
    qualified || !Number.isSafeInteger(issueNumber)
      ? null
      : buildGitLabIssueUrl(project, issueNumber)
  return url === null
    ? null
    : { type: 'link', url, title: null, children: [{ type: 'text', value: label }] }
}

function createGitHubReferenceLink(
  defaultRepo: GitHubRepoReference | null,
  label: string,
  match: RegExpMatchArray,
  number: string
): MarkdownNode | null {
  const owner = match[1] ?? defaultRepo?.owner
  const repo = match[2] ?? defaultRepo?.repo
  if (!owner || !repo) {
    return null
  }
  return {
    type: 'link',
    // A qualified ref names a repo on the project's own host, as on GitHub's own pages.
    url: createGitHubIssueUrl(owner, repo, number, defaultRepo?.host),
    title: null,
    // Lets chat tell a `#123` it linked from one the author linked.
    ...(match[1] === undefined ? { data: { hProperties: { dataGithubRef: 'bare' } } } : {}),
    children: [{ type: 'text', value: label }]
  }
}

function splitGitHubReferenceText(
  value: string,
  target: IssueReferenceTarget | null
): MarkdownNode[] {
  const parts: MarkdownNode[] = []
  let cursor = 0

  for (const match of value.matchAll(GITHUB_REFERENCE_PATTERN)) {
    const label = match[0]
    const index = match.index ?? 0
    if (isEmbeddedGitHubReference(value, index, index + label.length)) {
      continue
    }

    const number = match[3]
    if (!number) {
      continue
    }
    const link =
      target && 'path' in target
        ? createGitLabReferenceLink(target, label, match[1] !== undefined, number)
        : createGitHubReferenceLink(target, label, match, number)
    if (!link) {
      continue
    }

    if (index > cursor) {
      parts.push({ type: 'text', value: value.slice(cursor, index) })
    }
    parts.push(link)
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

function walkGitHubReferences(
  node: MarkdownNode,
  target: IssueReferenceTarget | null,
  insideRawAnchor: boolean
): boolean {
  if (
    !node.children ||
    node.type === 'link' ||
    node.type === 'linkReference' ||
    node.type === 'image'
  ) {
    return insideRawAnchor
  }

  const trackRawAnchors = INLINE_CONTAINERS.has(node.type)
  const nextChildren: MarkdownNode[] = []
  let insideAnchor = trackRawAnchors ? insideRawAnchor : false
  for (const child of node.children) {
    // Text an earlier pass drew as something else, such as a mention chip, stays as drawn.
    if (!insideAnchor && child.type === 'text' && child.value && child.data === undefined) {
      // Agent replies can contain thousands of issue refs; append iteratively to avoid V8’s argument limit.
      for (const part of splitGitHubReferenceText(child.value, target)) {
        nextChildren.push(part)
      }
    } else {
      if (trackRawAnchors && child.type === 'html' && child.value !== undefined) {
        insideAnchor = endsInsideRawAnchor(child.value, insideAnchor)
      } else if (INLINE_PHRASING_WRAPPERS.has(child.type)) {
        insideAnchor = walkGitHubReferences(child, target, insideAnchor)
      } else if (
        trackRawAnchors &&
        (child.type === 'link' ||
          child.type === 'linkReference' ||
          child.type === 'footnoteReference')
      ) {
        // HTML5 forbids nested <a>, so any emitted Markdown link closes an open raw anchor.
        insideAnchor = false
      } else {
        // Raw HTML anchors only track within inline phrasing; block containers never inherit across boundaries.
        walkGitHubReferences(child, target, false)
      }
      nextChildren.push(child)
    }
  }

  node.children = nextChildren
  return insideAnchor
}

/** Turns `#123` and `owner/repo#123` in an mdast tree's text into issue links, in place; a null
 *  `target` leaves bare `#123` as text. */
export function linkGitHubReferences(
  node: MarkdownNode,
  target: IssueReferenceTarget | null
): void {
  walkGitHubReferences(node, target, false)
}
