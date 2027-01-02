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
// `Image #1`, `[Pasted text #1 +9 lines]`, `[Paste #1 - 9 lines]` and `[Pasted Content 900 chars] #2` count attachments, not issues.
const ATTACHMENT_LABEL_PATTERN = /(?:\bimages?|\[paste(?:d text)?|\[pasted content \d+ chars\]) $/i
const MAX_ATTACHMENT_LABEL_LENGTH = 40
export const INLINE_PHRASING_WRAPPERS: ReadonlySet<string> = new Set([
  'emphasis',
  'strong',
  'delete'
])
export const INLINE_CONTAINERS: ReadonlySet<string> = new Set([
  'paragraph',
  'heading',
  'tableCell',
  ...INLINE_PHRASING_WRAPPERS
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
function isEmbeddedGitHubReference(
  value: string,
  index: number,
  end: number,
  afterReferenceSlash: boolean
): boolean {
  if (!afterReferenceSlash && index > 0 && LEADING_EMBEDDED_PATTERN.test(value[index - 1] ?? '')) {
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

type InlineHtml = { anchor: boolean; codeDepth: number }

export function endsInsideRawAnchor(html: string, inside: boolean): boolean {
  const state = { anchor: inside, codeDepth: 0 }
  scanInlineHtml(html, state)
  return state.anchor
}

// One pass: an unclosed comment or tag runs to the end, so nothing after it is scanned again.
function scanInlineHtml(html: string, state: InlineHtml): void {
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
        state.anchor = !closing && tag.hasHref
      } else if (end !== -1 && /^code[\t\n\f\r />]/i.test(html.slice(nameStart, nameStart + 5))) {
        state.codeDepth = closing ? Math.max(0, state.codeDepth - 1) : state.codeDepth + 1
      }
    }
    if (end === -1) {
      break
    }
    start = html.indexOf('<', end + 1)
  }
}

function isAttachmentNumber(value: string, index: number): boolean {
  return (
    value[index - 1] === ' ' &&
    ATTACHMENT_LABEL_PATTERN.test(
      value.slice(Math.max(0, index - MAX_ATTACHMENT_LABEL_LENGTH), index)
    )
  )
}

export type GitHubProjectReferences = {
  repos: readonly GitHubRepoReference[]
  complete: boolean
  owner?: string | null
}

type ReferenceOptions = {
  projectRepos?: GitHubProjectReferences
  linkQualified?: boolean
}

const REPO_NAME_CHAR = /[A-Za-z0-9_.-]/

function repoNamed(
  name: string,
  defaultRepo: GitHubRepoReference | null,
  projects: GitHubProjectReferences
): GitHubRepoReference | null {
  const key = name.toLowerCase()
  const owner = (projects.owner === undefined ? defaultRepo?.owner : projects.owner)?.toLowerCase()
  let match: GitHubRepoReference | null = null
  let ambiguous = false
  for (const project of projects.repos) {
    if (project.repo.toLowerCase() !== key) {
      continue
    }
    // Enterprise hosts count towards ambiguity but aren't targets of short links.
    if (project.host) {
      ambiguous = true
      continue
    }
    const candidate = project.owner.toLowerCase()
    if (candidate === owner) {
      return project
    }
    if (match && candidate !== match.owner.toLowerCase()) {
      ambiguous = true
    }
    match = project
  }
  return projects.complete && !ambiguous ? match : null
}

function splitGitHubReferenceText(
  value: string,
  defaultRepo: GitHubRepoReference | null,
  options: ReferenceOptions
): MarkdownNode[] {
  const parts: MarkdownNode[] = []
  let cursor = 0
  let previousWasBare = false

  for (const match of value.matchAll(GITHUB_REFERENCE_PATTERN)) {
    const end = match.index + match[0].length
    let index = match.index
    let target = defaultRepo
    if (match[1] && options.linkQualified === false) {
      continue
    }
    if (!match[1] && options.projectRepos) {
      while (index > cursor && REPO_NAME_CHAR.test(value[index - 1] ?? '')) {
        index--
      }
      if (index < match.index) {
        target = repoNamed(value.slice(index, match.index), defaultRepo, options.projectRepos)
      }
    }
    const isBare = match[1] === undefined && index === match.index
    const afterReferenceSlash =
      previousWasBare && isBare && index === cursor + 1 && value[cursor] === '/'
    if (
      isEmbeddedGitHubReference(value, index, end, afterReferenceSlash) ||
      (isBare && isAttachmentNumber(value, index))
    ) {
      continue
    }

    const owner = match[1] ?? target?.owner
    const repo = match[2] ?? target?.repo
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
      url: createGitHubIssueUrl(owner, repo, number, target?.host),
      title: null,
      // Lets chat tell a `#123` it linked from one the author linked.
      ...(isBare ? { data: { hProperties: { dataGithubRef: 'bare' } } } : {}),
      children: [{ type: 'text', value: value.slice(index, end) }]
    })
    cursor = end
    previousWasBare = isBare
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
  defaultRepo: GitHubRepoReference | null,
  options: ReferenceOptions,
  inherited?: InlineHtml
): void {
  if (
    !node.children ||
    node.type === 'link' ||
    node.type === 'linkReference' ||
    node.type === 'image'
  ) {
    return
  }

  // Inline formatting can split a code span or an anchor across several text nodes.
  const inline = INLINE_CONTAINERS.has(node.type)
    ? (inherited ?? { anchor: false, codeDepth: 0 })
    : undefined
  const nextChildren: MarkdownNode[] = []
  for (const child of node.children) {
    // Text an earlier pass drew as something else, such as a mention chip, stays as drawn.
    if (
      !inline?.anchor &&
      !inline?.codeDepth &&
      child.type === 'text' &&
      child.value &&
      child.data === undefined
    ) {
      // Agent replies can contain thousands of issue refs; append iteratively to avoid V8’s argument limit.
      for (const part of splitGitHubReferenceText(child.value, defaultRepo, options)) {
        nextChildren.push(part)
      }
    } else {
      if (inline && child.type === 'html' && child.value !== undefined) {
        scanInlineHtml(child.value, inline)
      } else if (INLINE_PHRASING_WRAPPERS.has(child.type)) {
        walkGitHubReferences(child, defaultRepo, options, inline)
      } else if (
        inline &&
        (child.type === 'link' ||
          child.type === 'linkReference' ||
          child.type === 'footnoteReference')
      ) {
        for (const part of child.children ?? []) {
          if (part.type === 'html' && part.value !== undefined) {
            scanInlineHtml(part.value, inline)
          }
        }
        // HTML5 forbids nested <a>, so any emitted Markdown link closes an open raw anchor.
        inline.anchor = false
      } else {
        walkGitHubReferences(child, defaultRepo, options)
      }
      nextChildren.push(child)
    }
  }

  node.children = nextChildren
}

/** Turns `#123`, `owner/repo#123` and known `repo#123` in an mdast tree's text into issue links, in place; a null
 *  `defaultRepo` leaves bare `#123` as text. */
export function linkGitHubReferences(
  node: MarkdownNode,
  defaultRepo: GitHubRepoReference | null,
  options: ReferenceOptions = {}
): void {
  walkGitHubReferences(node, defaultRepo, options)
}
